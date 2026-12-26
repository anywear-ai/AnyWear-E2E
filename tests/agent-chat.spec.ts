import { expect, login, test } from './support/fixtures.js';
import { fileURLToPath } from 'node:url';
import { createHash, randomUUID } from 'node:crypto';
import type { APIResponse, Locator, Page, Request, Route } from '@playwright/test';
import { requireEnvironment } from './support/account.js';
import { CLIENT_VERSION_HEADER, CLIENT_VERSION_HEADERS } from './support/client-version.js';
import {
  DirectTeardown,
  quarantinesScope,
  type ProductResult,
  type ResourceRef,
} from './support/cleanup-operation.js';
import {
  readServiceJson,
  serviceOriginOf,
  serviceResponseMatcher,
} from './support/service-json-response.mjs';
import { openFittingRoomDetail } from './support/fitting-room.js';
import { wardrobeItemLabel } from './support/wardrobe-item-name.js';
import {
  AGENT_CARD_WAIT_MS,
  AGENT_CLEANUP_WAIT_MS,
  AGENT_READ_TIMEOUT_MS,
  AGENT_REPLY_WAIT_MS,
  AGENT_WORKER_WAIT_MS,
  CHAT_CLIENT_FLOOR,
  DURABLE_CHAT_PROTOCOL,
  actionPartsOf,
  actionStateOf,
  agentOriginOf,
  agentResponseMatcher,
  agentURLOf,
  allowVtoCard,
  allowWardrobeCard,
  assertAgentHealthy,
  cancelVtoGeneration,
  cancelWardrobeAdd,
  chatActionConfirmationKey,
  chatActionConfirmationKeyOf,
  currentOpenAction,
  deleteThread,
  deleteVtoGeneration,
  getThread,
  getVtoGeneration,
  getWardrobeAdd,
  listChatThreads,
  listDeletions,
  messageTextOf,
  openActionEntries,
  openLiveReplyStream,
  parseAdmissionReceipt,
  parseDeleteThreadAnswer,
  parseMessageView,
  parseVtoAccepted,
  parseWardrobeAddView,
  postActionState,
  postEditMessage,
  postReloadMessage,
  postUserMessage,
  readAgentCapabilities,
  readThreadMessages,
  resolveAndAdoptAgentClientVersionFloor,
  retryDeletion,
  stopReply,
  streamReply,
  waitForActionPart,
  waitForReplyTerminal,
  withAgentClientVersion,
  type ActionPart,
  type AdmissionReceipt,
  type MessageView,
  type ThreadSummary,
  type UserMessagePart,
  type VtoGenerationStatus,
  type WardrobeAddView,
} from './support/agent-chat.js';

/**
 * The Stylist chat inside the Beta release gate after the revised no-Service-DDL
 * cutover (ADR-0058, Agent-Owned Action Cards Contract).
 *
 * The Agent owns the only visible history: `chat.messages` rows linked by
 * `parent_id` and the bounded reply controls on the assistant row itself. A reply
 * may commit one immutable version-1 `action` part with its frozen request,
 * selection, credit cost and `action_id`; there is no `approval_id`, no expiry and
 * no Service `service_actions` row, route or gate. The chat-local `action_state`
 * part on the same message is the only decision state: Deny writes `declined`
 * through the Agent's action-state route and never calls Service; Allow calls the
 * existing `POST /vto/generations` or the `source_image_id` branch of
 * `POST /wardrobe/upload` with the deterministic `chat-action:v1:<64 hex>` key,
 * then records `submitted` with the returned effect ID. The newest open part by
 * conversation order is current; older open cards stay visible and usable.
 *
 * These scenes read history over REST and follow reply SSE as bare `MessageView`
 * snapshots (`snapshot`/`update`/`done`, no event ids and no replay):
 *
 *  1. durable sends, duplicate-before-guard admission, append-only Edit/Reload
 *     branches, Stop and Retry with no duplicate reply identity;
 *  2. an Agent card Allow confirming the existing VTO endpoint with its stable
 *     key, local `submitted`, the real worker, a duplicate Allow within the
 *     recyclable idempotency window, a lost local state retry and effects that
 *     survive a chat delete;
 *  3. Deny persisted only in chat, a new card beside an older still-usable open
 *     card, the per-card Allow/Deny serialization, local conflict and a selection
 *     that became invalid with no charge and the card still open;
 *  4. the wardrobe source add: execution-only task/outbox, add view, item/task
 *     success, no credits, pending cancel with no item and success-wins cancel;
 *  5. VTO pending-effect cancel: at most one refund, token fence, success wins.
 *  6. Agent-only conversation delete with truthful cleanup receipts/footer and a
 *     list label derived only from `latest_reply` (no Waiting-for-approval gate).
 *
 * The Client and the Service/Agent APIs stay black boxes: nothing here imports
 * Client, Service or Agent implementation code. Every wait is a bounded
 * convergence ceiling, never a latency measurement.
 */

test.describe.configure({ mode: 'serial' });

const uploadFixture = fileURLToPath(new URL('./fixtures/dummy.png', import.meta.url));
const MESSAGE_INPUT_LABEL = 'Message input';
const SEND_MESSAGE_LABEL = 'Send message';
const SCENE_APPROVAL_TIMEOUT_MS = 1_800_000;
const SCENE_BRANCH_TIMEOUT_MS = 900_000;

interface WardrobeItem {
  id: string;
  name: string | null;
  category: string;
  taggingStatus: string;
  taggingStateVersion: number;
  archivedAt: string | null;
}

interface WardrobeItemDetail extends WardrobeItem {
  images: Array<{ imageId: string }>;
}

interface OutfitMember {
  id: string;
  name: string | null;
  category: string;
  archivedAt: string | null;
  images: unknown[];
}

interface Outfit {
  id: string;
  name: string | null;
  wearableItems: OutfitMember[];
  latestGeneration: { id: string; status: string } | null;
  look: { generationId: string; url: string | null } | null;
  generationCount: number;
}

interface Generation {
  id: string;
  status: string;
  imageId: string | null;
}

interface GenerationList {
  generations: Generation[];
  total: number;
}

interface FittingRoom {
  id: string;
  name: string;
  isDefault: boolean;
  itemCount: number;
}

/** A Service response predicate scoped to one origin, for one method and path. */
type ServiceJson = (criteria: { method: string; path?: string }) => ReturnType<typeof serviceResponseMatcher>;

function serviceJsonFor(serviceUrl: string): ServiceJson {
  const serviceOrigin = serviceOriginOf(serviceUrl);
  return (criteria) => serviceResponseMatcher(serviceOrigin, criteria);
}

/** The attempt's bearer header plus the committed Client floor, for one direct Service read. */
function serviceHeaders(authorization: string | undefined): Record<string, string> {
  if (!authorization) throw new Error('The attempt has no bearer token for its direct Service reads');
  return { ...CLIENT_VERSION_HEADERS, Authorization: authorization };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function errorCodeOf(body: unknown): string | undefined {
  return isRecord(body) && typeof body.error === 'string' ? body.error : undefined;
}

function tryOnOutfitSentence(outfit: Outfit): string {
  const name = outfit.name === null || outfit.name.trim() === '' ? 'Untitled Outfit' : outfit.name.trim();
  return `Please try on my saved Outfit "${name}".`;
}

async function dailyCredits(page: Page, serviceUrl: string, headers: Record<string, string>): Promise<number> {
  const response = await page.request.get(`${serviceUrl}/users/me`, { headers });
  expect(response.status()).toBe(200);
  return Number((await readServiceJson<{ dailyCredits: number }>(response)).dailyCredits);
}

async function listGenerations(
  page: Page,
  serviceUrl: string,
  headers: Record<string, string>,
): Promise<GenerationList> {
  const response = await page.request.get(`${serviceUrl}/vto/generations`, { headers });
  expect(response.status()).toBe(200);
  const body = await readServiceJson<GenerationList>(response);
  return { generations: body.generations, total: body.total };
}

async function listOutfits(
  page: Page,
  serviceUrl: string,
  headers: Record<string, string>,
): Promise<Outfit[]> {
  const response = await page.request.get(`${serviceUrl}/outfits`, { headers });
  expect(response.status(), 'GET /outfits answers the owner-scoped saved Outfit list').toBe(200);
  const body = await readServiceJson<{ outfits: Outfit[] }>(response);
  return body.outfits;
}

interface TaggedGarment {
  readonly id: string;
  readonly label: string;
  readonly name: string | null;
  readonly category: string | null;
}

async function uploadTaggedGarment(
  page: Page,
  serviceUrl: string,
  serviceJson: ServiceJson,
  headers: Record<string, string>,
): Promise<TaggedGarment> {
  const initialWardrobe = page.waitForResponse(serviceJson({ method: 'GET', path: '/wardrobe' }));
  await page.goto('/wardrobe');
  await expect(page.getByRole('heading', { name: 'Wardrobe' })).toBeVisible();
  expect((await initialWardrobe).status()).toBe(200);
  await page.getByRole('button', { name: 'Add Item' }).click();
  await expect(page.getByRole('heading', { name: 'Add Wardrobe Item' })).toBeVisible();
  await page.locator('input[type="file"][multiple]').setInputFiles(uploadFixture);
  const confirmed = page.waitForResponse(serviceJson({ method: 'POST', path: '/wardrobe/upload' }));
  await page.getByRole('button', { name: 'Upload & Auto-Tag' }).click();
  const confirmedResponse = await confirmed;
  expect(confirmedResponse.status()).toBe(202);
  const accepted = await readServiceJson<{ itemId: string; taggingStatus: string }>(confirmedResponse);
  expect(accepted.taggingStatus).toBe('processing');
  expect(accepted.itemId).toBeTruthy();

  let latestItem: WardrobeItem | undefined;
  let lastTaggingVersion = 0;
  await expect.poll(async () => {
    const response = await page.request.get(`${serviceUrl}/wardrobe/items/${accepted.itemId}`, { headers });
    expect(response.status()).toBe(200);
    latestItem = await readServiceJson<WardrobeItem>(response);
    expect(latestItem.id).toBe(accepted.itemId);
    expect(latestItem.taggingStateVersion).toBeGreaterThanOrEqual(lastTaggingVersion);
    lastTaggingVersion = latestItem.taggingStateVersion;
    return latestItem.taggingStatus;
  }, { timeout: 600_000, intervals: [1_000, 2_000, 5_000] }).toBe('ready');
  return {
    id: accepted.itemId,
    label: wardrobeItemLabel(latestItem?.name, latestItem?.category),
    name: latestItem?.name ?? null,
    category: latestItem?.category ?? null,
  };
}

/**
 * The source image of an uploaded wardrobe item. The Agent's wardrobe proposal
 * freezes one owner-supplied `source_image_id`; the Service `source_image_id`
 * branch of `POST /wardrobe/upload` accepts that same image.
 */
async function wardrobeItemImageId(
  page: Page,
  serviceUrl: string,
  headers: Record<string, string>,
  itemId: string,
): Promise<string> {
  const response = await page.request.get(`${serviceUrl}/wardrobe/items/${itemId}`, { headers });
  expect(response.status(), 'GET /wardrobe/items/{id} answers the owner item with its images').toBe(200);
  const item = await readServiceJson<WardrobeItemDetail>(response);
  expect(Array.isArray(item.images)).toBe(true);
  const imageId = item.images[0]?.imageId;
  if (typeof imageId !== 'string' || imageId === '') {
    throw new Error(`The uploaded wardrobe item ${itemId} exposes no image id to use as a source image`);
  }
  return imageId;
}

async function openFittingRoom(page: Page, serviceJson: ServiceJson): Promise<FittingRoom> {
  const opened = await openFittingRoomDetail(page, serviceJson);
  expect(opened.isDefault).toBe(true);
  return opened;
}

function toTryOnArea(page: Page) {
  return page.getByRole('region', { name: 'To try on' });
}

async function stageAndSelect(page: Page, label: string): Promise<void> {
  const wardrobeArea = page.getByRole('region', { name: 'Wardrobe' });
  const stageTile = wardrobeArea.getByRole('button', { name: `Add ${label} to try on`, exact: true });
  await expect(stageTile).toHaveCount(1, { timeout: 15_000 });
  await stageTile.click();
  await expect(wardrobeArea.getByRole('button', { name: `Remove ${label} from try on`, exact: true }))
    .toHaveAttribute('aria-pressed', 'true');
  const selectTile = toTryOnArea(page).getByRole('button', { name: `Select ${label}`, exact: true });
  await expect(selectTile).toHaveCount(1, { timeout: 15_000 });
  await selectTile.click();
  // Selecting changes the accessible name from `Select <label>` to `Selected <label>`
  // (ToTryOnList's aria-label is driven by the same isSelected flag as aria-pressed).
  // Re-locate the selected tile rather than reusing the pre-click locator.
  const selectedTile = toTryOnArea(page).getByRole('button', { name: `Selected ${label}`, exact: true });
  await expect(selectedTile).toHaveCount(1, { timeout: 15_000 });
  await expect(selectedTile).toHaveAttribute('aria-pressed', 'true');
}

async function saveOneOutfit(page: Page, serviceJson: ServiceJson, garment: TaggedGarment): Promise<Outfit> {
  await openFittingRoom(page, serviceJson);
  await stageAndSelect(page, garment.label);
  const tryItOnNow = page.getByRole('switch', { name: 'Try it on now (1 credit)' });
  await expect(tryItOnNow).toHaveAttribute('aria-checked', 'true');
  await tryItOnNow.click();
  await expect(tryItOnNow).toHaveAttribute('aria-checked', 'false');
  const saved = page.waitForResponse(serviceJson({ method: 'POST', path: '/outfits' }));
  await page.getByRole('button', { name: 'Save outfit', exact: true }).click();
  const response = await saved;
  expect(response.status(), 'saving the ticked set must create its outfit').toBe(201);
  const outfit = await readServiceJson<Outfit>(response);
  expect(outfit.id).toBeTruthy();
  expect(outfit.wearableItems.map((item) => item.id), 'the outfit holds exactly the attempt\'s one member')
    .toEqual([garment.id]);
  expect(outfit.generationCount, 'the saved outfit has no generation yet').toBe(0);
  return outfit;
}

function messageInput(page: Page): Locator {
  return page.getByRole('textbox', { name: MESSAGE_INPUT_LABEL, exact: true });
}

function sendMessage(page: Page): Locator {
  return page.getByRole('button', { name: SEND_MESSAGE_LABEL, exact: true });
}

function stylistLayer(page: Page): Locator {
  return page.getByRole('region', { name: 'Stylist', exact: true });
}

/**
 * Open the #517 summoned Stylist layer from the floating launcher on a signed-in
 * Workbench route; the route, history length and document stay unchanged.
 */
async function openStylist(page: Page, timeout = AGENT_CARD_WAIT_MS): Promise<void> {
  const before = await page.evaluate(() => {
    const holder = window as unknown as { __anywearE2EStylistSummonMarker?: string };
    const href = location.href;
    holder.__anywearE2EStylistSummonMarker = href;
    return { href, historyLength: history.length };
  });
  const beforeUrl = new URL(before.href);
  expect(beforeUrl.pathname, 'the entry scenario starts on a Workbench route, never the removed /stylist route')
    .not.toBe('/stylist');
  const launcher = page.getByRole('button', { name: 'Ask Stylist', exact: true });
  await expect(launcher, 'the floating Ask Stylist launcher is rendered on the signed-in Workbench route')
    .toBeVisible({ timeout });
  await launcher.click();
  const layer = stylistLayer(page);
  await expect(layer, 'summoning opens the named Stylist layer over the Workbench').toBeVisible({ timeout });
  await expect(layer.getByRole('heading', { name: 'Stylist', level: 2 }), 'the summoned layer names itself Stylist')
    .toBeVisible({ timeout });
  await expect(messageInput(page), 'the summoned layer shows the official Thread composer').toBeVisible({ timeout });
  await expect(page, 'summoning never changes the Workbench route').toHaveURL((url) => url.pathname === beforeUrl.pathname);
  await expect.poll(async () => await page.evaluate(() => {
    const holder = window as unknown as { __anywearE2EStylistSummonMarker?: string };
    return { href: location.href, historyLength: history.length, marker: holder.__anywearE2EStylistSummonMarker };
  }), { timeout, intervals: [100, 250, 500] }).toEqual({
    href: before.href,
    historyLength: before.historyLength,
    marker: before.href,
  });
}

/** Reload the Workbench document and re-summon the layer; the Client restores its conversation. */
async function reloadAndOpenStylist(page: Page, timeout = AGENT_CARD_WAIT_MS): Promise<void> {
  const before = page.url();
  await page.reload();
  await expect(page, 'a reload stays on the same Workbench route').toHaveURL(before);
  await expect(stylistLayer(page), 'a reload starts with the Stylist layer closed').toBeHidden({ timeout });
  await openStylist(page, timeout);
}

interface SentTurn {
  readonly receipt: AdmissionReceipt;
  readonly idempotencyKey: string;
  readonly parentId: string | null;
  readonly parts: readonly UserMessagePart[];
}

/**
 * Send one message through the real Client composer and read the admission it
 * received. The request body is the official explicit `parent_id` plus `parts`
 * where `parts` are text/image/selection data; no prior transcript is sent.
 */
async function sendBrowserMessage(
  page: Page,
  agentOrigin: string,
  prompt: string,
  description: string,
): Promise<SentTurn> {
  await messageInput(page).fill(prompt);
  const responseWait = page.waitForResponse((response) => {
    if (response.request().method() !== 'POST') return false;
    const url = new URL(response.url());
    if (url.origin !== agentOrigin) return false;
    return /^\/chat\/threads\/[^/]+\/messages$/.test(url.pathname);
  }, { timeout: AGENT_CARD_WAIT_MS });
  await sendMessage(page).click();
  const response = await responseWait;
  if (response.status() !== 201) {
    throw new Error(`${description}: the composer admission answered HTTP ${response.status()}, expected 201`);
  }
  const receipt = parseAdmissionReceipt(await response.json(), description);
  const request = response.request();
  const body = request.postDataJSON() as { parent_id?: unknown; parts?: unknown };
  if (body.parent_id !== null && typeof body.parent_id !== 'string') {
    throw new Error(`${description}: the admission body carries no explicit parent_id`);
  }
  if (!Array.isArray(body.parts)) throw new Error(`${description}: the admission body carries no parts array`);
  const idempotencyKey = request.headers()['idempotency-key'];
  if (idempotencyKey === undefined || idempotencyKey === '') {
    throw new Error(`${description}: the admission request carries no Idempotency-Key header`);
  }
  return {
    receipt,
    idempotencyKey,
    parentId: body.parent_id as string | null,
    parts: body.parts as readonly UserMessagePart[],
  };
}

async function expectFlatNotFound(response: APIResponse, description: string): Promise<void> {
  expect(response.status(), `${description}: must be the flat 404`).toBe(404);
  expect(await response.json(), `${description}: flat not_found`).toEqual({ error: 'not_found' });
}

/** The rendered Agent action card for one exact action, never another card in the same conversation. */
function serviceActionCard(page: Page, actionId: string): Locator {
  return page.locator(`[data-slot="stylist-service-action"][data-action-id="${actionId}"]`);
}

/** Wait for the new admission's assistant message to commit its Agent-owned v1 action part. */
async function proposedActionFor(
  page: Page,
  serviceUrl: string,
  headers: Record<string, string>,
  threadId: string,
  assistantMessageId: string,
  description: string,
): Promise<{ readonly part: ActionPart; readonly message: MessageView }> {
  const found = await waitForActionPart(page.request, serviceUrl, headers, threadId, assistantMessageId, {
    timeout: AGENT_REPLY_WAIT_MS,
    description: `${description}: the reply must commit an Agent-owned v1 action part`,
  });
  expect(found.message.message_id, `${description}: the action part is on the new admission's assistant message`)
    .toBe(assistantMessageId);
  expect(found.message.role, `${description}: the action part belongs to an assistant message`).toBe('assistant');
  expect(found.message.status, `${description}: the v1 action part is committed on the final assistant message`)
    .toBe('complete');
  expect(actionStateOf(found.message.parts, found.part.action_id),
    `${description}: a freshly committed card is open until the owner decides it`).toBeUndefined();
  expect(actionPartsOf(found.message.parts)).toHaveLength(1);
  return found;
}

/**
 * A Deferred gate for one browser request: the route handler holds that one
 * matching request until the test releases it, without mocking its response.
 */
interface HeldRequest {
  readonly arrived: Promise<void>;
  release(): void;
  readonly count: () => number;
}

function holdFirstRequest(page: Page, path: string): HeldRequest {
  let releaseRoute: (() => void) | undefined;
  const gate = new Promise<void>((resolve) => { releaseRoute = resolve; });
  let arrivedResolve: (() => void) | undefined;
  const arrived = new Promise<void>((resolve) => { arrivedResolve = resolve; });
  let held = 0;
  const handler = async (route: Route): Promise<void> => {
    const request = route.request();
    const matches = request.method() === 'POST' && new URL(request.url()).pathname === path;
    if (matches) held += 1;
    if (matches && held === 1) {
      arrivedResolve?.();
      await gate;
    }
    await route.continue().catch(() => undefined);
  };
  void page.route(`**${path}`, handler);
  return {
    arrived,
    release: () => releaseRoute?.(),
    count: () => held,
  };
}

function waitActionStateResponse(page: Page, agentOrigin: string) {
  return page.waitForResponse((response) => {
    if (response.request().method() !== 'POST') return false;
    const url = new URL(response.url());
    if (url.origin !== agentOrigin) return false;
    return /^\/chat\/threads\/[^/]+\/messages\/[^/]+\/action-state$/.test(url.pathname);
  }, { timeout: AGENT_CARD_WAIT_MS });
}

interface DenyClick {
  readonly status: number;
  readonly requestBody: unknown;
  readonly message: MessageView | undefined;
}

/** Press one exact card's Deny and read the Agent action-state request/response it drove. */
async function denyThroughCard(
  page: Page,
  agentOrigin: string,
  actionId: string,
  description: string,
): Promise<DenyClick> {
  const button = serviceActionCard(page, actionId).getByRole('button', { name: 'Deny', exact: true });
  await expect(button, `${description}: the open card exposes Deny`).toBeVisible({ timeout: AGENT_CARD_WAIT_MS });
  const responseWait = waitActionStateResponse(page, agentOrigin);
  await button.click();
  const response = await responseWait;
  const status = response.status();
  const requestBody = response.request().postDataJSON();
  let message: MessageView | undefined;
  if (status === 200) message = parseMessageView(await response.json(), `${description}: Deny action_state`);
  return { status, requestBody, message };
}

interface AllowClick {
  readonly serviceStatus: number;
  readonly serviceBody: unknown;
  readonly serviceRequestBody: unknown;
  readonly idempotencyKey: string | undefined;
  readonly stateStatus: number | undefined;
  readonly stateRequestBody: unknown;
  readonly message: MessageView | undefined;
}

/**
 * Press one exact card's Allow and read both requests it drives in order: the
 * existing Service execution endpoint with the deterministic key, then the Agent
 * action-state POST with the returned effect ID. Nothing here mocks a response.
 */
async function allowThroughCard(
  page: Page,
  agentOrigin: string,
  serviceOrigin: string,
  actionId: string,
  kind: ActionPart['kind'],
  description: string,
): Promise<AllowClick> {
  const button = serviceActionCard(page, actionId).getByRole('button', { name: 'Allow', exact: true });
  await expect(button, `${description}: the open card exposes Allow`).toBeVisible({ timeout: AGENT_CARD_WAIT_MS });
  const servicePath = kind === 'vto.start' ? '/vto/generations' : '/wardrobe/upload';
  const serviceWait = page.waitForResponse((response) => {
    if (response.request().method() !== 'POST') return false;
    const url = new URL(response.url());
    return url.origin === serviceOrigin && url.pathname === servicePath;
  }, { timeout: AGENT_CARD_WAIT_MS });
  const stateWait = waitActionStateResponse(page, agentOrigin).catch(() => undefined);
  await button.click();
  const serviceResponse = await serviceWait;
  const serviceStatus = serviceResponse.status();
  const serviceRequest = serviceResponse.request();
  const serviceRequestBody = serviceRequest.postDataJSON();
  const idempotencyKey = serviceRequest.headers()['idempotency-key'];
  if (serviceStatus !== 202) {
    throw new Error(`${description}: Allow's Service call answered HTTP ${serviceStatus}, expected 202`);
  }
  const stateResponse = await stateWait;
  if (stateResponse === undefined) {
    throw new Error(`${description}: Allow's accepted Service call did not persist chat-local action_state`);
  }
  const stateStatus = stateResponse.status();
  const stateRequestBody = stateResponse.request().postDataJSON();
  let message: MessageView | undefined;
  if (stateStatus === 200) message = parseMessageView(await stateResponse.json(), `${description}: Allow action_state`);
  return { serviceStatus, serviceBody: await serviceResponse.json(), serviceRequestBody, idempotencyKey, stateStatus, stateRequestBody, message };
}

interface PageRequestLog {
  readonly urls: readonly string[];
  stop(): void;
}

/** Record every browser request URL while a block runs, to prove no removed Service route was called. */
function recordPageRequests(page: Page): PageRequestLog {
  const urls: string[] = [];
  const handler = (request: Request): void => { urls.push(request.url()); };
  page.on('request', handler);
  return { urls, stop: () => page.off('request', handler) };
}

/** The configured stable key of one committed card, recomputed from durable IDs. */
function confirmationKeyOf(threadId: string, message: MessageView, part: ActionPart): string {
  return chatActionConfirmationKeyOf(threadId, message, part);
}

async function waitForVtoStatus(
  page: Page,
  serviceUrl: string,
  headers: Record<string, string>,
  generationId: string,
  predicate: (status: VtoGenerationStatus) => boolean,
  description: string,
): Promise<VtoGenerationStatus> {
  let last: VtoGenerationStatus | undefined;
  let lastError: string | undefined;
  await expect.poll(async () => {
    try {
      last = await getVtoGeneration(page.request, serviceUrl, headers, generationId);
      lastError = undefined;
      return predicate(last);
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
      return false;
    }
  }, { timeout: AGENT_WORKER_WAIT_MS, intervals: [1_000, 2_000, 5_000] }).toBe(true);
  if (last === undefined) {
    throw new Error(`${description}: generation ${generationId} was never read (${lastError ?? 'no read'})`);
  }
  return last;
}

async function waitForWardrobeAddState(
  page: Page,
  serviceUrl: string,
  headers: Record<string, string>,
  addId: string,
  predicate: (view: WardrobeAddView) => boolean,
  description: string,
): Promise<WardrobeAddView> {
  let last: WardrobeAddView | undefined;
  let lastError: string | undefined;
  await expect.poll(async () => {
    try {
      last = await getWardrobeAdd(page.request, serviceUrl, headers, addId);
      lastError = undefined;
      return predicate(last);
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
      return false;
    }
  }, { timeout: AGENT_WORKER_WAIT_MS, intervals: [1_000, 2_000, 5_000] }).toBe(true);
  if (last === undefined) {
    throw new Error(`${description}: wardrobe add ${addId} was never read (${lastError ?? 'no read'})`);
  }
  return last;
}

async function waitForActionState(
  page: Page,
  serviceUrl: string,
  headers: Record<string, string>,
  threadId: string,
  assistantMessageId: string,
  actionId: string,
  expected: { readonly state: 'declined' | 'submitted'; readonly effectId: string | null },
  description: string,
): Promise<MessageView> {
  let found: MessageView | undefined;
  await expect.poll(async () => {
    const history = await readThreadMessages(page.request, serviceUrl, headers, threadId);
    found = history.messages.find((message) => message.message_id === assistantMessageId);
    const state = found === undefined ? undefined : actionStateOf(found.parts, actionId);
    return state?.state === expected.state && state.effect_id === expected.effectId;
  }, { timeout: AGENT_CARD_WAIT_MS, intervals: [250, 500, 1_000, 2_000] }).toBe(true);
  if (found === undefined) throw new Error(`${description}: assistant message ${assistantMessageId} was never read`);
  return found;
}

/** A syntactically valid stable key for a Service-only flow (no Agent card is involved in these tests). */
function serviceStableKey(kind: 'vto.start' | 'wardrobe.add_item'): string {
  return chatActionConfirmationKey({
    conversationId: randomUUID(),
    assistantMessageId: randomUUID(),
    actionId: randomUUID(),
    kind,
  });
}

function cleanupLabelFor(state: string, nextRetryAt: string | null): string {
  if (state === 'failed') return 'Cleanup failed';
  if (state === 'complete') return 'Cleanup complete';
  if (nextRetryAt !== null && Date.parse(nextRetryAt) > Date.now()) return 'Cleanup scheduled';
  return 'Cleanup pending';
}

/**
 * Best-effort capture of every Service effect this account now holds, so a red
 * assertion after a dispatch still lets teardown delete its generation/outfit.
 */
async function captureAllServiceEffectsBestEffort(
  page: Page,
  serviceUrl: string,
  headers: Record<string, string>,
): Promise<void> {
  try {
    for (const generation of (await listGenerations(page, serviceUrl, headers)).generations) {
      if (!captured.some((ref) => ref.kind === 'outfit_generation' && ref.id === generation.id)) {
        captured.push({ kind: 'outfit_generation', id: generation.id });
      }
    }
  } catch {
    // Best-effort cleanup registration only; the scenario's own result stands.
  }
  try {
    for (const outfit of await listOutfits(page, serviceUrl, headers)) {
      if (!captured.some((ref) => ref.kind === 'outfit' && ref.id === outfit.id)) {
        captured.push({ kind: 'outfit', id: outfit.id });
      }
    }
  } catch {
    // Best-effort cleanup registration only; the scenario's own result stands.
  }
}

/**
 * One attempt's setup and teardown. Setup registers the attempt-scoped cleanup
 * operation, proves the deployed Agent health protocol, signs in and binds the
 * owner subject, then resolves the durable-message floor from the capability at
 * the live Client's own compiled version.
 */
function useAgentChatAttempt(): void {
  test.beforeEach(async ({ page, workerAccount }, testInfo) => {
    requireEnvironment('USER_POOL_ID');
    requireEnvironment('VITE_COGNITO_CLIENT_ID');
    const serviceUrl = requireEnvironment('E2E_SERVICE_URL');
    teardown = undefined;
    authorization = undefined;
    captured = [];
    productResult = 'skipped';
    const testScope = ATTEMPT_SCOPES.get(testInfo.title);
    if (!testScope) {
      throw new Error(`No cleanup test scope is declared for the agent chat scenario ${JSON.stringify(testInfo.title)}`);
    }
    teardown = new DirectTeardown({
      runScope: requireEnvironment('E2E_CLEANUP_RUN_SCOPE'),
      testScope,
      retryIndex: testInfo.retry,
      leaseId: randomUUID(),
      leaseGeneration: leaseGenerationFor(`${workerAccount.email}:${testInfo.retry}:${randomUUID()}`),
      expectedUsername: workerAccount.email,
      expectedEmail: workerAccount.email,
      serviceUrl,
      request: page.request,
      testInfo,
    });
    await teardown.register();
    const health = await assertAgentHealthy(page.request, serviceUrl);
    expect(health.chatProtocol).toBe(DURABLE_CHAT_PROTOCOL);
    expect(health.minimumClientVersion, 'the Agent chat floor is the reviewed 27').toBe(CHAT_CLIENT_FLOOR);
    const authorized = page.waitForRequest((request) => new URL(request.url()).pathname === '/users/me'
      && request.headers().authorization !== undefined);
    await login(page, workerAccount);
    authorization = (await authorized).headers().authorization;
    if (!authorization) throw new Error('Sign-in did not capture the bearer session the agent reads require');
    if (!workerAccount.subject) throw new Error('Login did not capture the confirmed Cognito subject');
    await teardown.bindOwner(workerAccount.subject);
    await resolveAndAdoptAgentClientVersionFloor(
      page.request,
      serviceUrl,
      authorization,
      requireEnvironment('E2E_CLIENT_URL'),
    );
  });

  test.afterEach(async ({ page }, testInfo) => {
    if (!teardown) return;
    if (productResult === 'skipped') {
      productResult = testInfo.status === testInfo.expectedStatus ? 'skipped' : 'failed';
    }
    for (const { kind, id } of captured) teardown.capture(kind, id);
    const generationIds = captured.filter((ref) => ref.kind === 'outfit_generation').map((ref) => ref.id);
    if (generationIds.length > 0 && authorization) {
      const headers = serviceHeaders(authorization);
      const serviceUrl = requireEnvironment('E2E_SERVICE_URL');
      try {
        await expect.poll(async () => {
          const listed = await listGenerations(page, serviceUrl, headers);
          return generationIds.every((id) => {
            const generation = listed.generations.find((candidate) => candidate.id === id);
            return generation === undefined
              || (generation.status !== 'Pending' && generation.status !== 'Processing');
          });
        }, { timeout: AGENT_CARD_WAIT_MS, intervals: [2_000, 5_000, 10_000] }).toBe(true);
      } catch {
        // A generation that never settles is left to the honest teardown record:
        // its delete is refused and the teardown gate fails separately.
      }
    }
    const result = await teardown.finalize(productResult, authorization);
    if (quarantinesScope(result.teardown_result)) {
      expect(result.scope_state, result.quarantine_reason ?? 'teardown quarantined its scope').toBe('quarantined');
      throw new Error(`Teardown gate failed (${result.teardown_result}): ${result.quarantine_reason ?? 'unknown'}`);
    }
  });
}

const ATTEMPT_SCOPES = new Map([
  ['admits idempotent sends before an active guard, retains edit and reload branches, stops and retries a new reply',
    'agent-chat.spec.ts::v8-durable-messages-branch-stop-retry'],
  ['allows one Agent action card, submits locally and runs the real worker once for its stable key',
    'agent-chat.spec.ts::agent-owned-vto-allow-worker-replay'],
  ['denies a card locally, keeps the newest open card and an older open card usable, and rejects invalid selection',
    'agent-chat.spec.ts::agent-owned-card-deny-current-older-usable'],
  ['creates a wardrobe add for the stable key, completes its item once, cancels a pending add and refuses cancel after success',
    'agent-chat.spec.ts::wardrobe-source-add-cancel-no-credit'],
  ['cancels a pending VTO generation with one refund or records the worker success, then refuses cancel after completion',
    'agent-chat.spec.ts::vto-cancel-refund-once-fenced-worker'],
  ['deletes a conversation without a Service retire, keeps list labels free of Waiting and preserves cleanup receipts and footer',
    'agent-chat.spec.ts::agent-only-conversation-delete-latest-reply-cleanup'],
]);

let teardown: DirectTeardown | undefined;
let authorization: string | undefined;
let captured: ResourceRef[] = [];
let productResult: ProductResult = 'skipped';
const leaseGenerationFor = (seed: string) => (parseInt(createHash('sha256').update(seed).digest('hex').slice(0, 6), 16) % 2_000_000) + 1;

// ---------------------------------------------------------------------------------------------
// 1. Durable messages v8: duplicate-before-guard, branches, Stop and Retry.
// ---------------------------------------------------------------------------------------------

test.describe('Durable messages v8 branch, admission, stop and retry over REST and SSE @regression @full-stack', () => {
  test.describe.configure({ retries: 0 });
  useAgentChatAttempt();

  test('admits idempotent sends before an active guard, retains edit and reload branches, stops and retries a new reply', async ({ page }) => {
    test.setTimeout(SCENE_BRANCH_TIMEOUT_MS);
    const serviceUrl = requireEnvironment('E2E_SERVICE_URL');
    const agentOrigin = agentOriginOf(serviceUrl);
    const headers = serviceHeaders(authorization);

    const capabilities = await readAgentCapabilities(page.request, serviceUrl, headers);
    expect(capabilities.chatProtocol).toBe(DURABLE_CHAT_PROTOCOL);
    expect(capabilities.minClientVersion).toBe(CHAT_CLIENT_FLOOR);
    expect(capabilities.conversations).toEqual({ version: 2, enabled: true });
    expect(capabilities.durableMessages).toEqual({ version: 2, minClientVersion: 27 });
    expect(capabilities.tryOnSelection).toEqual({ version: 2, minClientVersion: 27 });
    expect(capabilities.imageInput.maxImagesPerMessage).toBeGreaterThan(0);
    expect(capabilities.imageOutput.maxImagesPerMessage).toBeGreaterThan(0);

    // The Agent authenticates before its chat handlers, so the floor refusal is proved with
    // this valid owner bearer: old Client 26 is refused with the flat typed 400 before any
    // stateful read/write, naming the floor 27 and the received 26.
    const agentGatedRoutes: readonly [string, string][] = [
      ['GET', '/chat/threads'],
      ['GET', `/chat/threads/${randomUUID()}`],
      ['GET', `/chat/threads/${randomUUID()}/messages`],
      ['POST', `/chat/threads/${randomUUID()}/messages`],
      ['POST', `/chat/threads/${randomUUID()}/messages/${randomUUID()}/edit`],
      ['POST', `/chat/threads/${randomUUID()}/messages/${randomUUID()}/reload`],
      ['POST', `/chat/threads/${randomUUID()}/messages/${randomUUID()}/action-state`],
      ['GET', `/chat/replies/${randomUUID()}`],
      ['GET', `/chat/replies/${randomUUID()}/stream`],
      ['POST', `/chat/replies/${randomUUID()}/stop`],
      ['GET', '/chat/capabilities'],
    ];
    for (const [method, path] of agentGatedRoutes) {
      const response = await page.request.fetch(`${agentOrigin}${path}`, {
        method,
        headers: {
          ...headers,
          [CLIENT_VERSION_HEADER]: String(CHAT_CLIENT_FLOOR - 1),
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        data: method === 'POST' ? '{}' : undefined,
      });
      expect(response.status(), `Agent ${method} ${path} refuses Client 26`).toBe(400);
      const refusal = await response.json() as Record<string, unknown>;
      expect(refusal.error, `Agent ${method} ${path} names CLIENT_VERSION_UNSUPPORTED`).toBe('CLIENT_VERSION_UNSUPPORTED');
      expect(refusal.minimum_client_version).toBe(CHAT_CLIENT_FLOOR);
      expect(refusal.received_client_version).toBe(CHAT_CLIENT_FLOOR - 1);
    }

    // The removed AG-UI/run/tree/approval surfaces and the removed Service action paths
    // are not routes of the Agent: a floor-valid owner bearer gets the flat 404.
    const retiredRoutes: readonly [string, string][] = [
      ['POST', '/chat'],
      ['GET', '/chat/approvals'],
      ['GET', `/chat/runs/${randomUUID()}/events`],
      ['POST', `/chat/runs/${randomUUID()}/cancel`],
      ['POST', `/chat/runs/${randomUUID()}/approvals/${randomUUID()}/selection`],
      ['GET', `/chat/threads/${randomUUID()}/tree`],
      ['POST', '/chat/actions'],
      ['GET', `/chat/actions/${randomUUID()}`],
      ['POST', '/chat/actions/open-summaries'],
    ];
    for (const [method, path] of retiredRoutes) {
      const response = await page.request.fetch(`${agentOrigin}${path}`, {
        method,
        headers: { ...withAgentClientVersion(headers), 'Content-Type': 'application/json' },
        data: method === 'GET' ? undefined : '{}',
        timeout: AGENT_READ_TIMEOUT_MS,
      });
      await expectFlatNotFound(response, `${method} ${path} is retired after the v8 cutover`);
    }

    await openStylist(page);
    const sent = await sendBrowserMessage(
      page, agentOrigin, 'Reply with one short sentence about caring for a linen shirt.', 'The first durable turn',
    );
    const threadId = sent.receipt.conversation_id;
    expect(sent.receipt.user_message_id).not.toBeNull();
    expect(sent.receipt.duplicate).toBe(false);
    expect('reply_id' in sent.receipt, 'the v8 AdmissionReceipt has no duplicate reply_id').toBe(false);
    expect(sent.parentId).toBeNull();
    expect(sent.parts.some((part) => part.type === 'text' && part.text.includes('linen shirt'))).toBe(true);

    // Duplicate lookup by (owner, request_key) precedes the single-active-reply guard:
    // replaying the same admission immediately returns the original receipt with the
    // original IDs, never 409 reply_active and never a new row.
    const earlyDuplicate = await postUserMessage(page.request, serviceUrl, headers, threadId, {
      idempotencyKey: sent.idempotencyKey,
      parentId: sent.parentId,
      parts: sent.parts,
    });
    expect(earlyDuplicate.status, 'the duplicate is admitted even while the reply may still be active').toBe(200);
    expect(earlyDuplicate.receipt.duplicate).toBe(true);
    expect(earlyDuplicate.receipt.assistant_message_id).toBe(sent.receipt.assistant_message_id);
    expect(earlyDuplicate.receipt.user_message_id).toBe(sent.receipt.user_message_id);
    expect((await readThreadMessages(page.request, serviceUrl, headers, threadId)).messages).toHaveLength(2);

    const firstReply = await waitForReplyTerminal(
      page.request, serviceUrl, headers, sent.receipt.assistant_message_id,
      { timeout: AGENT_REPLY_WAIT_MS, description: 'The first durable reply must settle' },
    );
    expect(firstReply.message.message_id).toBe(sent.receipt.assistant_message_id);
    expect('reply_id' in firstReply, 'ReplyView is exactly {conversation_id,message}').toBe(false);

    // A terminal reply's SSE stream is one full bare MessageView `done` snapshot: no
    // event id, no ReplyView wrapper and no replay.
    const terminalStream = await streamReply(page.request, serviceUrl, headers, sent.receipt.assistant_message_id);
    expect(terminalStream.events).toHaveLength(1);
    expect(terminalStream.events[0].event).toBe('done');
    expect(terminalStream.events[0].view.message_id).toBe(sent.receipt.assistant_message_id);
    expect('reply_id' in terminalStream.events[0].view).toBe(false);

    let history = await readThreadMessages(page.request, serviceUrl, headers, threadId);
    expect(history.messages.map((message) => message.message_id))
      .toEqual([sent.receipt.user_message_id, sent.receipt.assistant_message_id]);
    const firstUser = history.messages[0];
    expect(firstUser.parent_id).toBeNull();
    expect(history.messages[1].parent_id).toBe(firstUser.message_id);
    expect(history.defaultHeadId).toBe(sent.receipt.assistant_message_id);
    expect(messageTextOf(firstUser)).toContain('linen shirt');

    // The same key and body returns the original receipt after terminal and inserts nothing.
    const duplicate = await postUserMessage(page.request, serviceUrl, headers, threadId, {
      idempotencyKey: sent.idempotencyKey,
      parentId: sent.parentId,
      parts: sent.parts,
    });
    expect(duplicate.status).toBe(200);
    expect(duplicate.receipt.duplicate).toBe(true);
    expect(duplicate.receipt.assistant_message_id).toBe(sent.receipt.assistant_message_id);
    history = await readThreadMessages(page.request, serviceUrl, headers, threadId);
    expect(history.messages).toHaveLength(2);
    expect(history.defaultHeadId).toBe(sent.receipt.assistant_message_id);

    // Same key, different body: 409 idempotency_conflict and still no new row.
    const conflict = await page.request.post(agentURLOf(serviceUrl, `/threads/${threadId}/messages`), {
      headers: {
        ...withAgentClientVersion(headers),
        'Content-Type': 'application/json',
        'Idempotency-Key': sent.idempotencyKey,
      },
      data: JSON.stringify({
        parent_id: sent.parentId,
        parts: [{ type: 'text', text: 'A different body under the same key.' }],
      }),
    });
    expect(conflict.status()).toBe(409);
    expect(errorCodeOf(await conflict.json())).toBe('idempotency_conflict');
    expect((await readThreadMessages(page.request, serviceUrl, headers, threadId)).messages).toHaveLength(2);

    // Edit: a new user sibling under the edited user's parent, plus its new assistant placeholder.
    const edited = await postEditMessage(
      page.request, serviceUrl, headers, threadId, sent.receipt.user_message_id as string,
      {
        idempotencyKey: randomUUID(),
        parts: [{ type: 'text', text: 'Edited durable prompt: reply with one short sentence about wool care.' }],
      },
    );
    expect(edited.status).toBe(201);
    expect(edited.receipt.user_message_id).not.toBeNull();
    expect(edited.receipt.assistant_message_id).not.toBe(sent.receipt.assistant_message_id);
    const editReply = await waitForReplyTerminal(
      page.request, serviceUrl, headers, edited.receipt.assistant_message_id,
      { timeout: AGENT_REPLY_WAIT_MS, description: 'The edited reply must settle' },
    );
    expect(editReply.message.message_id).toBe(edited.receipt.assistant_message_id);

    history = await readThreadMessages(page.request, serviceUrl, headers, threadId);
    const editedUser = history.messages.find((message) => message.message_id === edited.receipt.user_message_id);
    const oldUser = history.messages.find((message) => message.message_id === sent.receipt.user_message_id);
    if (editedUser === undefined || oldUser === undefined) throw new Error('The edit branches are not all stored');
    expect(editedUser.parent_id, 'the edited user is a sibling under the old user\'s parent').toBe(firstUser.parent_id);
    expect(oldUser.version, 'the old user row is never updated by an edit').toBe(firstUser.version);
    expect(history.messages.some((message) => message.message_id === sent.receipt.assistant_message_id),
      'the old reply branch remains readable after the edit').toBe(true);
    expect(history.defaultHeadId).toBe(edited.receipt.assistant_message_id);

    // Reload/Retry: a new assistant sibling under the same user parent; old rows stay.
    const reloaded = await postReloadMessage(
      page.request, serviceUrl, headers, threadId, edited.receipt.assistant_message_id, randomUUID(),
    );
    expect(reloaded.status).toBe(201);
    expect(reloaded.receipt.user_message_id).toBeNull();
    expect(reloaded.receipt.assistant_message_id).not.toBe(editReply.message.message_id);
    expect(reloaded.receipt.assistant_message_id).not.toBe(edited.receipt.assistant_message_id);
    const reloadReply = await waitForReplyTerminal(
      page.request, serviceUrl, headers, reloaded.receipt.assistant_message_id,
      { timeout: AGENT_REPLY_WAIT_MS, description: 'The reloaded reply must settle' },
    );
    expect(reloadReply.message.message_id).toBe(reloaded.receipt.assistant_message_id);

    history = await readThreadMessages(page.request, serviceUrl, headers, threadId);
    expect(history.messages.find((message) => message.message_id === reloaded.receipt.assistant_message_id)?.parent_id)
      .toBe(edited.receipt.user_message_id);
    expect(history.messages.find((message) => message.message_id === edited.receipt.assistant_message_id)?.parent_id)
      .toBe(edited.receipt.user_message_id);
    expect(new Set(history.messages.map((message) => message.message_id)).size).toBe(history.messages.length);
    expect(history.defaultHeadId).toBe(reloaded.receipt.assistant_message_id);

    // Reloading the real Client document reads the whole tree and restores the server
    // default head: the edited prompt on the newest reload branch, not the edited-out one.
    const treeRefresh = page.waitForResponse(agentResponseMatcher(agentOrigin, {
      method: 'GET',
      path: `/chat/threads/${threadId}/messages`,
    }), { timeout: AGENT_CARD_WAIT_MS });
    await reloadAndOpenStylist(page);
    expect((await treeRefresh).status()).toBe(200);
    await expect(stylistLayer(page), 'the reloaded Client paints the server default branch')
      .toContainText('Edited durable prompt', { timeout: AGENT_CARD_WAIT_MS });

    // Stop: the composer admission is followed by the explicit Stop POST. A cancelled
    // reply keeps its partial text and error code; a reply that already finished stays
    // terminal. A second Stop is an idempotent 200 returning the current view.
    const stopping = await sendBrowserMessage(
      page, agentOrigin, 'Write a long paragraph about cotton care.', 'The stop candidate turn',
    );
    expect(stopping.receipt.conversation_id).toBe(threadId);
    // Observe the reply's SSE stream while the attempt is live: each event is a full
    // bare MessageView; a live attempt first sends a nonterminal snapshot, Stop's
    // version bump arrives as an update, and the stream ends with a terminal done.
    const live = await openLiveReplyStream(
      headers, serviceUrl, stopping.receipt.assistant_message_id, 'The stop candidate reply stream',
    );
    try {
      await live.waitFor(
        (events) => events.length > 0,
        30_000,
        'The live reply stream must send its first committed view',
      );
      const firstEvent = live.events[0];
      expect(['snapshot', 'done']).toContain(firstEvent.event);
      const sawLiveSnapshot = firstEvent.event === 'snapshot';
      if (sawLiveSnapshot) {
        expect(['pending', 'running'], 'a snapshot taken while the reply is live is nonterminal')
          .toContain(firstEvent.view.status);
      }
      const stopped = await stopReply(page.request, serviceUrl, headers, stopping.receipt.assistant_message_id);
      expect(stopped.status).toBe(200);
      await live.waitFor(
        (events) => events.some((entry) => entry.event === 'done'),
        60_000,
        'The reply stream must end with done after Stop',
      );
      const names = live.events.map((entry) => entry.event);
      expect(names[names.length - 1]).toBe('done');
      if (sawLiveSnapshot) {
        expect(names, 'Stop writes a newer terminal snapshot before done').toContain('update');
      }
      for (const [index, entry] of live.events.entries()) {
        expect(entry.view.message_id).toBe(stopping.receipt.assistant_message_id);
        expect('reply_id' in entry.view).toBe(false);
        if (index > 0) {
          expect(entry.view.version, 'full snapshots never go backwards')
            .toBeGreaterThanOrEqual(live.events[index - 1].view.version);
        }
      }
      expect(['complete', 'failed', 'cancelled', 'expired'])
        .toContain(live.events[live.events.length - 1].view.status);
    } finally {
      await live.close();
    }
    const settledStop = await waitForReplyTerminal(
      page.request, serviceUrl, headers, stopping.receipt.assistant_message_id,
      { timeout: AGENT_REPLY_WAIT_MS, description: 'The stopped reply must settle' },
    );
    if (settledStop.message.status === 'cancelled') {
      expect(settledStop.message.error_code).toBe('stopped');
      expect(settledStop.message.terminal_at).not.toBeNull();
    }
    const stopAgain = await stopReply(page.request, serviceUrl, headers, stopping.receipt.assistant_message_id);
    expect(stopAgain.status).toBe(200);
    expect(stopAgain.view?.message.status).toBe(settledStop.message.status);

    // Retry is Reload on the assistant target: a new assistant sibling and a new
    // assistant message_id, never a resumed loop or a rewritten old row.
    const retried = await postReloadMessage(
      page.request, serviceUrl, headers, threadId, stopping.receipt.assistant_message_id, randomUUID(),
    );
    expect(retried.status).toBe(201);
    expect(retried.receipt.user_message_id).toBeNull();
    expect(retried.receipt.assistant_message_id).not.toBe(stopping.receipt.assistant_message_id);
    await waitForReplyTerminal(
      page.request, serviceUrl, headers, retried.receipt.assistant_message_id,
      { timeout: AGENT_REPLY_WAIT_MS, description: 'The retried reply must settle' },
    );
    history = await readThreadMessages(page.request, serviceUrl, headers, threadId);
    expect(history.messages.find((message) => message.message_id === retried.receipt.assistant_message_id)?.parent_id)
      .toBe(stopping.receipt.user_message_id);
    expect(history.messages.find((message) => message.message_id === stopping.receipt.assistant_message_id)?.status)
      .toBe(settledStop.message.status);
    expect(history.defaultHeadId).toBe(retried.receipt.assistant_message_id);

    productResult = 'passed';
  });
});

// ---------------------------------------------------------------------------------------------
// 2. Agent-owned VTO Allow: direct existing endpoint, local submitted, worker, replay.
// ---------------------------------------------------------------------------------------------

test.describe('Agent-owned VTO action Allow executes one try-on effect through the existing Service endpoint @regression @full-stack', () => {
  test.describe.configure({ retries: 0 });
  useAgentChatAttempt();

  test('allows one Agent action card, submits locally and runs the real worker once for its stable key', async ({ page }) => {
    test.setTimeout(SCENE_APPROVAL_TIMEOUT_MS);
    const serviceUrl = requireEnvironment('E2E_SERVICE_URL');
    const serviceJson = serviceJsonFor(serviceUrl);
    const agentOrigin = agentOriginOf(serviceUrl);
    const serviceOrigin = serviceOriginOf(serviceUrl);
    const headers = serviceHeaders(authorization);
    try {
      const baselineCredits = await dailyCredits(page, serviceUrl, headers);
      expect(baselineCredits).toBeGreaterThan(0);
      const baselineGenerations = (await listGenerations(page, serviceUrl, headers)).total;

      const garment = await uploadTaggedGarment(page, serviceUrl, serviceJson, headers);
      captured.push({ kind: 'wardrobe_item', id: garment.id });
      const outfit = await saveOneOutfit(page, serviceJson, garment);
      captured.push({ kind: 'outfit', id: outfit.id });

      await openStylist(page);
      const sent = await sendBrowserMessage(page, agentOrigin, tryOnOutfitSentence(outfit), 'The Allow turn');
      const threadId = sent.receipt.conversation_id;
      const committed = await proposedActionFor(
        page, serviceUrl, headers, threadId, sent.receipt.assistant_message_id, 'The Allow action',
      );
      const firstPart = committed.part;
      expect(firstPart.kind).toBe('vto.start');
      expect(firstPart.version).toBe(1);
      expect(firstPart.credit_cost).toBe(1);
      expect(firstPart.created_at).toEqual(expect.any(String));
      expect(Object.keys(firstPart).sort()).toEqual(
        ['action_id', 'created_at', 'credit_cost', 'kind', 'request', 'selection', 'type', 'version'],
      );
      if ('outfit_id' in firstPart.request) {
        expect(firstPart.request.outfit_id).toBe(outfit.id);
        expect(firstPart.selection).toMatchObject({ mode: 'outfit', outfit_id: outfit.id });
      } else if ('wearable_item_ids' in firstPart.request) {
        expect(firstPart.request.wearable_item_ids).toEqual([garment.id]);
        expect(firstPart.selection).toMatchObject({ mode: 'items', count: 1 });
      } else {
        throw new Error('A vto.start card carries neither outfit_id nor wearable_item_ids');
      }
      const firstKey = chatActionConfirmationKey({
        conversationId: threadId,
        assistantMessageId: committed.message.message_id,
        actionId: firstPart.action_id,
        kind: firstPart.kind,
      });
      expect(firstKey).toHaveLength(79);
      await expect(serviceActionCard(page, firstPart.action_id).getByRole('button', { name: 'Allow', exact: true }))
        .toBeVisible({ timeout: AGENT_CARD_WAIT_MS });

      const allowed = await allowThroughCard(
        page, agentOrigin, serviceOrigin, firstPart.action_id, firstPart.kind, 'The VTO Allow card',
      );
      expect(allowed.serviceStatus).toBe(202);
      expect(allowed.serviceRequestBody).toEqual(firstPart.request);
      expect(allowed.idempotencyKey, 'Allow sends the deterministic stable key, not a random retry key').toBe(firstKey);
      const accepted = parseVtoAccepted(allowed.serviceBody, 'The VTO Allow answer');
      expect(allowed.stateStatus).toBe(200);
      expect(allowed.stateRequestBody).toEqual({
        action_id: firstPart.action_id,
        state: 'submitted',
        effect_id: accepted.generation_id,
      });
      expect(actionStateOf(allowed.message?.parts ?? [], firstPart.action_id)).toMatchObject({
        state: 'submitted',
        effect_id: accepted.generation_id,
      });
      const submitted = await waitForActionState(
        page, serviceUrl, headers, threadId, committed.message.message_id, firstPart.action_id,
        { state: 'submitted', effectId: accepted.generation_id }, 'The VTO Allow local state',
      );
      expect(actionPartsOf(submitted.parts)).toHaveLength(1);

      const settled = await waitForVtoStatus(
        page, serviceUrl, headers, accepted.generation_id,
        (candidate) => candidate.status === 'Complete' || candidate.status === 'Failed',
        'The real VTO worker must settle the allowed generation',
      );
      expect(settled.status, 'the real provider-backed VTO generation completes').toBe('Complete');
      expect(typeof settled.imageId, 'the completed generation carries its image id').toBe('string');
      captured.push({ kind: 'outfit_generation', id: accepted.generation_id });

      let generations = await listGenerations(page, serviceUrl, headers);
      expect(generations.total, 'exactly one generation exists after one Allow').toBe(baselineGenerations + 1);
      expect(generations.generations.find((generation) => generation.id === accepted.generation_id)?.status)
        .toBe('Complete');
      expect(await dailyCredits(page, serviceUrl, headers), 'exactly one daily credit is charged').toBe(baselineCredits - 1);

      // A duplicate Allow with the same stable key and body is the stored 202 replay:
      // the same effect, no second charge, no second generation or task.
      const duplicate = await allowVtoCard(page.request, serviceUrl, headers, {
        body: firstPart.request,
        idempotencyKey: firstKey,
      });
      expect(duplicate.status).toBe(202);
      expect(parseVtoAccepted(duplicate.body, 'The duplicate Allow')).toEqual(accepted);
      generations = await listGenerations(page, serviceUrl, headers);
      expect(generations.total).toBe(baselineGenerations + 1);
      expect(await dailyCredits(page, serviceUrl, headers)).toBe(baselineCredits - 1);

      // A second turn creates a second card. Allow it directly at the existing Service
      // endpoint with its stable key and do NOT write the local action_state: the card
      // stays open. A reload still offers Allow; pressing it repeats the same key and
      // recovers the same effect, then persists `submitted`.
      const lostTurn = await sendBrowserMessage(page, agentOrigin, tryOnOutfitSentence(outfit), 'The lost-local-state turn');
      const lostCommitted = await proposedActionFor(
        page, serviceUrl, headers, threadId, lostTurn.receipt.assistant_message_id, 'The lost-local-state action',
      );
      const lostKey = confirmationKeyOf(threadId, lostCommitted.message, lostCommitted.part);
      const lostAllow = await allowVtoCard(page.request, serviceUrl, headers, {
        body: lostCommitted.part.request,
        idempotencyKey: lostKey,
      });
      expect(lostAllow.status).toBe(202);
      const lostAccepted = parseVtoAccepted(lostAllow.body, 'The lost-local-state Allow');
      expect(actionStateOf(lostCommitted.message.parts, lostCommitted.part.action_id)).toBeUndefined();
      expect(await dailyCredits(page, serviceUrl, headers)).toBe(baselineCredits - 2);
      await reloadAndOpenStylist(page);
      const reopened = await readThreadMessages(page.request, serviceUrl, headers, threadId);
      const lostMessage = reopened.messages.find((message) => message.message_id === lostCommitted.message.message_id);
      if (lostMessage === undefined) throw new Error('The lost-local-state assistant message disappeared after reload');
      expect(actionStateOf(lostMessage.parts, lostCommitted.part.action_id)).toBeUndefined();
      const retried = await allowThroughCard(
        page, agentOrigin, serviceOrigin, lostCommitted.part.action_id, lostCommitted.part.kind,
        'The lost-local-state retry card',
      );
      expect(retried.idempotencyKey).toBe(lostKey);
      expect(retried.serviceRequestBody).toEqual(lostCommitted.part.request);
      expect(parseVtoAccepted(retried.serviceBody, 'The lost-local-state retry answer')).toEqual(lostAccepted);
      expect(retried.stateStatus).toBe(200);
      expect(actionStateOf(retried.message?.parts ?? [], lostCommitted.part.action_id)).toMatchObject({
        state: 'submitted',
        effect_id: lostAccepted.generation_id,
      });
      expect(await dailyCredits(page, serviceUrl, headers), 'the retry recovers the effect without a second charge')
        .toBe(baselineCredits - 2);
      expect((await listGenerations(page, serviceUrl, headers)).total, 'the retry recovers the effect without a second generation')
        .toBe(baselineGenerations + 2);
      captured.push({ kind: 'outfit_generation', id: lostAccepted.generation_id });
      await waitForVtoStatus(
        page, serviceUrl, headers, lostAccepted.generation_id,
        (candidate) => candidate.status === 'Complete' || candidate.status === 'Failed',
        'The recovered VTO generation must settle',
      );

      // Chat delete is Agent-only: it must not call any removed Service action route.
      // Deleting the conversation leaves both completed effects and their charges intact.
      const duringDelete = recordPageRequests(page);
      const deleted = await deleteThread(page.request, serviceUrl, headers, threadId);
      duringDelete.stop();
      expect(deleted.status).toBe(200);
      expect(duringDelete.urls.some((url) => new URL(url).pathname.startsWith('/chat/actions')),
        'conversation delete calls no removed Service action route').toBe(false);
      const deleteAnswer = parseDeleteThreadAnswer(deleted.body, 'DELETE after the allowed cards');
      expect(deleteAnswer.outcome).toBe('deleted');
      expect(deleteAnswer.thread_id).toBe(threadId);
      await expectFlatNotFound(
        await page.request.get(agentURLOf(serviceUrl, `/threads/${threadId}/messages`), {
          headers: { ...withAgentClientVersion(headers), Accept: 'application/json' },
        }),
        'the deleted conversation is no longer readable',
      );
      for (const generationId of [accepted.generation_id, lostAccepted.generation_id]) {
        const status = await getVtoGeneration(page.request, serviceUrl, headers, generationId);
        expect(status.status, 'a chat delete never undoes an existing outcome').toBe('Complete');
      }
      expect((await listGenerations(page, serviceUrl, headers)).total).toBe(baselineGenerations + 2);
      expect(await dailyCredits(page, serviceUrl, headers)).toBe(baselineCredits - 2);

      // Duplicate Allow still replays inside the recyclable idempotency window after the
      // outfit and the generation rows are gone: the stored 202 names the same effect and
      // charges nothing. (The after-recycle generation/task fallback is Service real-PG
      // coverage; see docs/scenario-inventory.md.)
      const outfitDeleted = await page.request.delete(`${serviceUrl}/outfits/${outfit.id}`, { headers });
      expect(outfitDeleted.status(), 'deleting the terminal-effect outfit is admitted').toBeLessThan(300);
      const afterOutfitDelete = await allowVtoCard(page.request, serviceUrl, headers, {
        body: firstPart.request,
        idempotencyKey: firstKey,
      });
      expect(afterOutfitDelete.status, 'the live idempotency replay still answers 202 after the outfit is deleted').toBe(202);
      expect(parseVtoAccepted(afterOutfitDelete.body, 'The replay after outfit delete')).toEqual(accepted);
      expect(await dailyCredits(page, serviceUrl, headers)).toBe(baselineCredits - 2);

      const generationDeleted = await deleteVtoGeneration(page.request, serviceUrl, headers, accepted.generation_id);
      expect(generationDeleted.status, 'DELETE /vto/generations is terminal-only and succeeds on Complete').toBe(204);
      const afterGenerationDelete = await allowVtoCard(page.request, serviceUrl, headers, {
        body: firstPart.request,
        idempotencyKey: firstKey,
      });
      expect(afterGenerationDelete.status, 'the live idempotency replay still answers 202 after the generation is deleted').toBe(202);
      expect(parseVtoAccepted(afterGenerationDelete.body, 'The replay after generation delete')).toEqual(accepted);
      expect((await listGenerations(page, serviceUrl, headers)).total, 'no new generation is created by any replay')
        .toBe(baselineGenerations + 1);
      expect(await dailyCredits(page, serviceUrl, headers), 'no replay charges a credit').toBe(baselineCredits - 2);
      productResult = 'passed';
    } finally {
      await captureAllServiceEffectsBestEffort(page, serviceUrl, headers);
    }
  });
});

// ---------------------------------------------------------------------------------------------
// 3. Deny is chat-local; newest open and older open cards stay usable.
// ---------------------------------------------------------------------------------------------

test.describe('Agent-owned card Deny local state and newest open action with older cards usable @regression @full-stack', () => {
  test.describe.configure({ retries: 0 });
  useAgentChatAttempt();

  test('denies a card locally, keeps the newest open card and an older open card usable, and rejects invalid selection', async ({ page }) => {
    test.setTimeout(SCENE_APPROVAL_TIMEOUT_MS);
    const serviceUrl = requireEnvironment('E2E_SERVICE_URL');
    const serviceJson = serviceJsonFor(serviceUrl);
    const agentOrigin = agentOriginOf(serviceUrl);
    const serviceOrigin = serviceOriginOf(serviceUrl);
    const headers = serviceHeaders(authorization);
    try {
      const baselineCredits = await dailyCredits(page, serviceUrl, headers);
      const baselineGenerations = (await listGenerations(page, serviceUrl, headers)).total;

      const garment = await uploadTaggedGarment(page, serviceUrl, serviceJson, headers);
      captured.push({ kind: 'wardrobe_item', id: garment.id });
      const outfit = await saveOneOutfit(page, serviceJson, garment);
      captured.push({ kind: 'outfit', id: outfit.id });

      await openStylist(page);
      const first = await sendBrowserMessage(page, agentOrigin, tryOnOutfitSentence(outfit), 'The Deny turn');
      const threadId = first.receipt.conversation_id;
      const firstCard = await proposedActionFor(
        page, serviceUrl, headers, threadId, first.receipt.assistant_message_id, 'The Deny action',
      );

      // Deny is persisted by the Agent action-state route only: no Service request.
      const duringDeny = recordPageRequests(page);
      const denied = await denyThroughCard(page, agentOrigin, firstCard.part.action_id, 'The Deny card');
      duringDeny.stop();
      expect(denied.status).toBe(200);
      expect(denied.requestBody).toEqual({
        action_id: firstCard.part.action_id,
        state: 'declined',
        effect_id: null,
      });
      expect(denied.message?.parts.some((part) => part.type === 'action_state')).toBe(true);
      expect(duringDeny.urls.some((url) => {
        const path = new URL(url).pathname;
        return path === '/vto/generations' || path === '/wardrobe/upload' || path.startsWith('/chat/actions');
      }), 'Deny never calls a Service execution or removed action endpoint').toBe(false);
      expect(actionStateOf(denied.message?.parts ?? [], firstCard.part.action_id)).toMatchObject({
        state: 'declined',
        effect_id: null,
      });
      expect((await listGenerations(page, serviceUrl, headers)).total).toBe(baselineGenerations);
      expect(await dailyCredits(page, serviceUrl, headers)).toBe(baselineCredits);

      // Reload reads the decided card back from chat-local JSONB: it offers no Allow/Deny.
      await reloadAndOpenStylist(page);
      const cardAfterReload = serviceActionCard(page, firstCard.part.action_id);
      await expect(cardAfterReload).toBeVisible({ timeout: AGENT_CARD_WAIT_MS });
      await expect(cardAfterReload.getByRole('button', { name: 'Allow', exact: true })).toHaveCount(0);
      await expect(cardAfterReload.getByRole('button', { name: 'Deny', exact: true })).toHaveCount(0);
      const afterReload = await readThreadMessages(page.request, serviceUrl, headers, threadId);
      const firstMessageAfterReload = afterReload.messages.find(
        (message) => message.message_id === firstCard.message.message_id,
      );
      if (firstMessageAfterReload === undefined) throw new Error('The denied assistant message disappeared after reload');
      expect(actionStateOf(firstMessageAfterReload.parts, firstCard.part.action_id)).toMatchObject({
        state: 'declined',
        effect_id: null,
      });

      // Repeating the same state is idempotent; any conflicting transition is 409.
      const repeatDecline = await postActionState(
        page.request, serviceUrl, headers, threadId, firstCard.message.message_id,
        { action_id: firstCard.part.action_id, state: 'declined', effect_id: null },
      );
      expect(repeatDecline.status).toBe(200);
      const conflict = await postActionState(
        page.request, serviceUrl, headers, threadId, firstCard.message.message_id,
        { action_id: firstCard.part.action_id, state: 'submitted', effect_id: randomUUID() },
      );
      expect(conflict.status).toBe(409);
      expect(errorCodeOf(conflict.body)).toBe('action_state_conflict');

      // Two new turns leave two open cards. Both are visible; the newest is current by
      // conversation order and the older open one is still usable.
      const second = await sendBrowserMessage(page, agentOrigin, tryOnOutfitSentence(outfit), 'The older open card turn');
      const secondCard = await proposedActionFor(
        page, serviceUrl, headers, threadId, second.receipt.assistant_message_id, 'The older open card action',
      );
      const third = await sendBrowserMessage(page, agentOrigin, tryOnOutfitSentence(outfit), 'The newest open card turn');
      const thirdCard = await proposedActionFor(
        page, serviceUrl, headers, threadId, third.receipt.assistant_message_id, 'The newest open card action',
      );
      const allOpen = await readThreadMessages(page.request, serviceUrl, headers, threadId);
      expect(openActionEntries(allOpen.messages).map((entry) => entry.part.action_id))
        .toEqual([secondCard.part.action_id, thirdCard.part.action_id]);
      expect(currentOpenAction(allOpen.messages)?.part.action_id, 'the newest open action part is current')
        .toBe(thirdCard.part.action_id);
      await expect(serviceActionCard(page, secondCard.part.action_id).getByRole('button', { name: 'Allow', exact: true }))
        .toBeVisible({ timeout: AGENT_CARD_WAIT_MS });
      await expect(serviceActionCard(page, thirdCard.part.action_id).getByRole('button', { name: 'Allow', exact: true }))
        .toBeVisible({ timeout: AGENT_CARD_WAIT_MS });

      // The older open card can still be allowed even though a newer card is current.
      const olderAllowed = await allowThroughCard(
        page, agentOrigin, serviceOrigin, secondCard.part.action_id, secondCard.part.kind,
        'The older open card',
      );
      expect(olderAllowed.idempotencyKey).toBe(confirmationKeyOf(threadId, secondCard.message, secondCard.part));
      expect(olderAllowed.serviceRequestBody).toEqual(secondCard.part.request);
      const olderAccepted = parseVtoAccepted(olderAllowed.serviceBody, 'The older open card Allow');
      expect(olderAllowed.stateStatus).toBe(200);
      expect(actionStateOf(olderAllowed.message?.parts ?? [], secondCard.part.action_id)).toMatchObject({
        state: 'submitted',
        effect_id: olderAccepted.generation_id,
      });
      captured.push({ kind: 'outfit_generation', id: olderAccepted.generation_id });
      await waitForVtoStatus(
        page, serviceUrl, headers, olderAccepted.generation_id,
        (candidate) => candidate.status === 'Complete' || candidate.status === 'Failed',
        'The older open card generation must settle',
      );
      expect(await dailyCredits(page, serviceUrl, headers), 'the older open card Allow charges once')
        .toBe(baselineCredits - 1);

      // Per-card serialization: while the newest card's Service Allow is in flight both
      // controls are disabled, so Deny cannot persist during it. The released request is
      // the real 202 and the normal local submitted write completes.
      const held = holdFirstRequest(page, '/vto/generations');
      const newestAllow = allowThroughCard(
        page, agentOrigin, serviceOrigin, thirdCard.part.action_id, thirdCard.part.kind,
        'The serialized newest card',
      );
      await held.arrived;
      const newestCard = serviceActionCard(page, thirdCard.part.action_id);
      await expect(newestCard.getByRole('button', { name: 'Deny', exact: true }),
        'Deny is disabled while this card\'s Allow is in flight').toBeDisabled();
      await expect(newestCard.getByRole('button', { name: 'Allow', exact: true }),
        'Allow is disabled while this card\'s Allow is in flight').toBeDisabled();
      held.release();
      const newestAllowed = await newestAllow;
      await page.unroute('**/vto/generations');
      expect(newestAllowed.idempotencyKey).toBe(confirmationKeyOf(threadId, thirdCard.message, thirdCard.part));
      expect(newestAllowed.serviceRequestBody).toEqual(thirdCard.part.request);
      const newestAccepted = parseVtoAccepted(newestAllowed.serviceBody, 'The newest open card Allow');
      expect(newestAllowed.stateStatus).toBe(200);
      expect(actionStateOf(newestAllowed.message?.parts ?? [], thirdCard.part.action_id)).toMatchObject({
        state: 'submitted',
        effect_id: newestAccepted.generation_id,
      });
      captured.push({ kind: 'outfit_generation', id: newestAccepted.generation_id });
      await waitForVtoStatus(
        page, serviceUrl, headers, newestAccepted.generation_id,
        (candidate) => candidate.status === 'Complete' || candidate.status === 'Failed',
        'The newest open card generation must settle',
      );
      expect(await dailyCredits(page, serviceUrl, headers)).toBe(baselineCredits - 2);
      expect(openActionEntries((await readThreadMessages(page.request, serviceUrl, headers, threadId)).messages))
        .toHaveLength(0);

      // A card whose frozen selection becomes invalid: archive/delete the selected item(s),
      // then Allow. The Service's normal validation error leaves no charge and no effect,
      // and the card is still open (no expiry, no local state overwrite).
      const fourth = await sendBrowserMessage(page, agentOrigin, tryOnOutfitSentence(outfit), 'The invalid selection turn');
      const fourthCard = await proposedActionFor(
        page, serviceUrl, headers, threadId, fourth.receipt.assistant_message_id, 'The invalid selection action',
      );
      if ('outfit_id' in fourthCard.part.request) {
        const removed = await page.request.delete(`${serviceUrl}/outfits/${fourthCard.part.request.outfit_id}`, { headers });
        expect(removed.status()).toBeLessThan(300);
      } else if ('wearable_item_ids' in fourthCard.part.request) {
        for (const itemId of fourthCard.part.request.wearable_item_ids) {
          const archived = await page.request.post(`${serviceUrl}/wardrobe/items/${itemId}/archive`, { headers });
          expect(archived.status()).toBe(200);
        }
      } else {
        throw new Error('A vto.start card carries neither outfit_id nor wearable_item_ids');
      }
      const invalidAllow = await allowVtoCard(page.request, serviceUrl, headers, {
        body: fourthCard.part.request,
        idempotencyKey: confirmationKeyOf(threadId, fourthCard.message, fourthCard.part),
      });
      expect(invalidAllow.status, 'a selection invalidated after the card was shown is refused').toBeGreaterThanOrEqual(400);
      expect(invalidAllow.status).toBeLessThan(500);
      expect(errorCodeOf(invalidAllow.body), 'the normal Service validation error names itself').toBeDefined();
      expect((await listGenerations(page, serviceUrl, headers)).total).toBe(baselineGenerations + 2);
      expect(await dailyCredits(page, serviceUrl, headers)).toBe(baselineCredits - 2);
      const reopenedAfterInvalid = await readThreadMessages(page.request, serviceUrl, headers, threadId);
      const fourthMessage = reopenedAfterInvalid.messages.find(
        (message) => message.message_id === fourthCard.message.message_id,
      );
      if (fourthMessage === undefined) throw new Error('The invalid-selection assistant message was not read back');
      expect(actionStateOf(fourthMessage.parts, fourthCard.part.action_id),
        'the refused Allow leaves the card open; no expiry or declined state was written').toBeUndefined();
      await reloadAndOpenStylist(page);
      await expect(serviceActionCard(page, fourthCard.part.action_id).getByRole('button', { name: 'Allow', exact: true }),
        'a refused Allow leaves Allow available without any age/expiry disabling').toBeVisible({ timeout: AGENT_CARD_WAIT_MS });
      productResult = 'passed';
    } finally {
      await captureAllServiceEffectsBestEffort(page, serviceUrl, headers);
    }
  });
});

// ---------------------------------------------------------------------------------------------
// 4. Wardrobe source add: execution-only task/outbox, view, no credit, cancel.
// ---------------------------------------------------------------------------------------------

test.describe('Wardrobe source add executes through the existing task and outbox with no credit @regression @full-stack', () => {
  test.describe.configure({ retries: 0 });
  useAgentChatAttempt();

  test('creates a wardrobe add for the stable key, completes its item once, cancels a pending add and refuses cancel after success', async ({ page }) => {
    test.setTimeout(SCENE_APPROVAL_TIMEOUT_MS);
    const serviceUrl = requireEnvironment('E2E_SERVICE_URL');
    const serviceJson = serviceJsonFor(serviceUrl);
    const headers = serviceHeaders(authorization);
    try {
      const baselineCredits = await dailyCredits(page, serviceUrl, headers);

      const sourceItem = await uploadTaggedGarment(page, serviceUrl, serviceJson, headers);
      captured.push({ kind: 'wardrobe_item', id: sourceItem.id });
      const otherSourceItem = await uploadTaggedGarment(page, serviceUrl, serviceJson, headers);
      captured.push({ kind: 'wardrobe_item', id: otherSourceItem.id });
      const sourceImageId = await wardrobeItemImageId(page, serviceUrl, headers, sourceItem.id);
      const otherSourceImageId = await wardrobeItemImageId(page, serviceUrl, headers, otherSourceItem.id);
      expect(otherSourceImageId).not.toBe(sourceImageId);

      // Allow of a wardrobe.add_item card is POST /wardrobe/upload {source_image_id} with
      // the same deterministic key shape. The Agent card flow sends this exact body; this
      // Service boundary scenario uses a valid chat-action key to exercise the task/worker.
      const key = serviceStableKey('wardrobe.add_item');
      const accepted = await allowWardrobeCard(page.request, serviceUrl, headers, {
        body: { source_image_id: sourceImageId },
        idempotencyKey: key,
      });
      expect(accepted.status, 'the additive source branch is admitted').toBe(202);
      const view = parseWardrobeAddView(accepted.body, 'The wardrobe source accept');
      expect(['pending', 'processing', 'succeeded']).toContain(view.state);
      expect(view.add_id).toBeTruthy();
      if (view.state !== 'succeeded') expect(view.item_id).toBeNull();

      const replay = await allowWardrobeCard(page.request, serviceUrl, headers, {
        body: { source_image_id: sourceImageId },
        idempotencyKey: key,
      });
      expect(replay.status).toBe(202);
      expect(parseWardrobeAddView(replay.body, 'The wardrobe source replay').add_id).toBe(view.add_id);

      const differentSource = await allowWardrobeCard(page.request, serviceUrl, headers, {
        body: { source_image_id: otherSourceImageId },
        idempotencyKey: key,
      });
      expect(differentSource.status, 'the same key with a different source while the task exists is a conflict').toBe(409);
      expect(errorCodeOf(differentSource.body)).toBe('idempotency_conflict');

      const succeeded = await waitForWardrobeAddState(
        page, serviceUrl, headers, view.add_id,
        (candidate) => candidate.state === 'succeeded' || candidate.state === 'failed',
        'The real wardrobe_add task must settle',
      );
      expect(succeeded.state, 'the worker creates the item and completes the task').toBe('succeeded');
      expect(succeeded.error_code).toBeNull();
      if (succeeded.item_id === null) throw new Error('A succeeded wardrobe add carries its created item_id');
      const createdItemId = succeeded.item_id;
      captured.push({ kind: 'wardrobe_item', id: createdItemId });
      const createdItem = await page.request.get(`${serviceUrl}/wardrobe/items/${createdItemId}`, { headers });
      expect(createdItem.status(), 'the succeeded add names the real created wardrobe item').toBe(200);
      expect(await dailyCredits(page, serviceUrl, headers), 'a wardrobe add charges no credits').toBe(baselineCredits);
      expect((await getWardrobeAdd(page.request, serviceUrl, headers, view.add_id)).state).toBe('succeeded');

      // Success already committed: cancel is the terminal conflict and undoes nothing.
      const cancelAfterSuccess = await cancelWardrobeAdd(page.request, serviceUrl, headers, view.add_id);
      expect(cancelAfterSuccess.status).toBe(409);
      expect(errorCodeOf(cancelAfterSuccess.body)).toBe('effect_terminal');
      const afterRefusedCancel = await getWardrobeAdd(page.request, serviceUrl, headers, view.add_id);
      expect(afterRefusedCancel).toMatchObject({ state: 'succeeded', item_id: createdItemId });
      expect((await page.request.get(`${serviceUrl}/wardrobe/items/${createdItemId}`, { headers })).status())
        .toBe(200);
      expect(await dailyCredits(page, serviceUrl, headers)).toBe(baselineCredits);

      // Pending cancel races the real worker: two concurrent cancels either both observe
      // the owner cancellation (200, no item, no refund) or both observe success (409).
      const pendingKey = serviceStableKey('wardrobe.add_item');
      const pending = await allowWardrobeCard(page.request, serviceUrl, headers, {
        body: { source_image_id: sourceImageId },
        idempotencyKey: pendingKey,
      });
      expect(pending.status).toBe(202);
      const pendingView = parseWardrobeAddView(pending.body, 'The pending wardrobe source accept');
      const [cancelA, cancelB] = await Promise.all([
        cancelWardrobeAdd(page.request, serviceUrl, headers, pendingView.add_id),
        cancelWardrobeAdd(page.request, serviceUrl, headers, pendingView.add_id),
      ]);
      for (const answer of [cancelA, cancelB]) {
        expect([200, 409], 'a concurrent cancel answers idempotent 200 or terminal 409, never 5xx').toContain(answer.status);
      }
      if (cancelA.status === 200) {
        const cancelled = parseWardrobeAddView(cancelA.body, 'The wardrobe cancel answer');
        expect(cancelled.state).toBe('cancelled');
        expect(cancelled.item_id).toBeNull();
        expect(cancelled.error_code).toBe('cancelled_by_owner');
        expect(cancelB.status, 'the second concurrent cancel is idempotent').toBe(200);
        const settledCancel = await getWardrobeAdd(page.request, serviceUrl, headers, pendingView.add_id);
        expect(settledCancel).toMatchObject({ state: 'cancelled', item_id: null, error_code: 'cancelled_by_owner' });
        const cancelAgain = await cancelWardrobeAdd(page.request, serviceUrl, headers, pendingView.add_id);
        expect(cancelAgain.status).toBe(200);
        expect(parseWardrobeAddView(cancelAgain.body, 'The repeated wardrobe cancel').state).toBe('cancelled');
        // A late worker token cannot recreate the item after cancellation.
        await page.waitForTimeout(3_000);
        const stillCancelled = await getWardrobeAdd(page.request, serviceUrl, headers, pendingView.add_id);
        expect(stillCancelled).toMatchObject({ state: 'cancelled', item_id: null });
        expect(await dailyCredits(page, serviceUrl, headers), 'a cancelled wardrobe add has no refund or charge').toBe(baselineCredits);
      } else {
        expect(cancelA.status).toBe(409);
        expect(errorCodeOf(cancelA.body)).toBe('effect_terminal');
        expect(cancelB.status).toBe(409);
        const workerWon = await waitForWardrobeAddState(
          page, serviceUrl, headers, pendingView.add_id,
          (candidate) => candidate.state === 'succeeded' || candidate.state === 'failed',
          'The worker-won wardrobe add must settle',
        );
        expect(workerWon.state).toBe('succeeded');
        if (workerWon.item_id !== null) captured.push({ kind: 'wardrobe_item', id: workerWon.item_id });
        expect(await dailyCredits(page, serviceUrl, headers)).toBe(baselineCredits);
      }

      // An invalid source is refused by the normal validation error before any task: no
      // 202, no add view, no credit movement.
      const invalid = await allowWardrobeCard(page.request, serviceUrl, headers, {
        body: { source_image_id: randomUUID() },
        idempotencyKey: serviceStableKey('wardrobe.add_item'),
      });
      expect(invalid.status, 'a nonexistent source_image_id is refused').toBeGreaterThanOrEqual(400);
      expect(invalid.status).toBeLessThan(500);
      expect(errorCodeOf(invalid.body)).toBeDefined();
      expect(await dailyCredits(page, serviceUrl, headers)).toBe(baselineCredits);
      productResult = 'passed';
    } finally {
      await captureAllServiceEffectsBestEffort(page, serviceUrl, headers);
    }
  });
});

// ---------------------------------------------------------------------------------------------
// 5. VTO pending-effect cancel: one refund, late worker fenced, success wins.
// ---------------------------------------------------------------------------------------------

test.describe('VTO pending-effect cancel refunds at most once and late worker is fenced @regression @full-stack', () => {
  test.describe.configure({ retries: 0 });
  useAgentChatAttempt();

  test('cancels a pending VTO generation with one refund or records the worker success, then refuses cancel after completion', async ({ page }) => {
    test.setTimeout(SCENE_APPROVAL_TIMEOUT_MS);
    const serviceUrl = requireEnvironment('E2E_SERVICE_URL');
    const serviceJson = serviceJsonFor(serviceUrl);
    const headers = serviceHeaders(authorization);
    try {
      const baselineCredits = await dailyCredits(page, serviceUrl, headers);
      expect(baselineCredits).toBeGreaterThan(1);
      const baselineGenerations = (await listGenerations(page, serviceUrl, headers)).total;

      const garment = await uploadTaggedGarment(page, serviceUrl, serviceJson, headers);
      captured.push({ kind: 'wardrobe_item', id: garment.id });
      const outfit = await saveOneOutfit(page, serviceJson, garment);
      captured.push({ kind: 'outfit', id: outfit.id });

      // The existing accept endpoint with a chat-action key is the same call an Allow makes.
      const pendingKey = serviceStableKey('vto.start');
      const accepted = await allowVtoCard(page.request, serviceUrl, headers, {
        body: { outfit_id: outfit.id },
        idempotencyKey: pendingKey,
      });
      expect(accepted.status).toBe(202);
      const generation = parseVtoAccepted(accepted.body, 'The cancellable VTO accept');
      captured.push({ kind: 'outfit_generation', id: generation.generation_id });
      expect(await dailyCredits(page, serviceUrl, headers), 'the accept charges one credit').toBe(baselineCredits - 1);

      // Race two concurrent owner cancels against the real worker. One outcome is true:
      // both see the owner cancellation (200, one refund, Failed) or both see the terminal
      // effect (409 effect_terminal, worker success stands, no refund).
      const [cancelA, cancelB] = await Promise.all([
        cancelVtoGeneration(page.request, serviceUrl, headers, generation.generation_id),
        cancelVtoGeneration(page.request, serviceUrl, headers, generation.generation_id),
      ]);
      for (const answer of [cancelA, cancelB]) {
        expect([200, 409], 'a concurrent cancel answers idempotent 200 or terminal 409, never 5xx').toContain(answer.status);
      }
      let firstOutcome: 'cancelled' | 'worker';
      if (cancelA.status === 200) {
        firstOutcome = 'cancelled';
        for (const answer of [cancelA, cancelB]) {
          expect(answer.status, 'the second concurrent cancel is idempotent after the first committed').toBe(200);
          expect(answer.body).toMatchObject({
            generation_id: generation.generation_id,
            status: 'Failed',
            error_code: 'cancelled_by_owner',
          });
          expect(typeof (answer.body as Record<string, unknown>).credit_refunded).toBe('boolean');
        }
        const failed = await waitForVtoStatus(
          page, serviceUrl, headers, generation.generation_id,
          (candidate) => candidate.status === 'Failed' || candidate.status === 'Complete',
          'The cancelled VTO generation must settle',
        );
        expect(failed.status).toBe('Failed');
        expect(failed.error_message).toBe('Cancelled by owner');
        expect(failed.imageId).toBeNull();
        expect(await dailyCredits(page, serviceUrl, headers), 'the single charged credit is refunded once')
          .toBe(baselineCredits);
        // The cancel is idempotent, refunds at most once and keeps the worker fenced:
        // a little later the generation is still Failed with no image attached.
        const cancelAgain = await cancelVtoGeneration(page.request, serviceUrl, headers, generation.generation_id);
        expect(cancelAgain.status).toBe(200);
        expect(cancelAgain.body).toMatchObject({
          generation_id: generation.generation_id,
          status: 'Failed',
          error_code: 'cancelled_by_owner',
        });
        await page.waitForTimeout(3_000);
        const stillFailed = await getVtoGeneration(page.request, serviceUrl, headers, generation.generation_id);
        expect(stillFailed.status).toBe('Failed');
        expect(stillFailed.imageId).toBeNull();
        expect(await dailyCredits(page, serviceUrl, headers), 'no second refund or charge').toBe(baselineCredits);
      } else {
        firstOutcome = 'worker';
        for (const answer of [cancelA, cancelB]) {
          expect(answer.status).toBe(409);
          expect(errorCodeOf(answer.body)).toBe('effect_terminal');
        }
        const completed = await waitForVtoStatus(
          page, serviceUrl, headers, generation.generation_id,
          (candidate) => candidate.status === 'Failed' || candidate.status === 'Complete',
          'The worker-won VTO generation must settle',
        );
        expect(completed.status).toBe('Complete');
        expect(completed.imageId).toEqual(expect.any(String));
        expect(await dailyCredits(page, serviceUrl, headers), 'a worker success keeps the charge').toBe(baselineCredits - 1);
      }

      // Success committed before cancel: the terminal effect stands and cancel is 409.
      const secondKey = serviceStableKey('vto.start');
      const secondAccepted = await allowVtoCard(page.request, serviceUrl, headers, {
        body: { outfit_id: outfit.id },
        idempotencyKey: secondKey,
      });
      expect(secondAccepted.status).toBe(202);
      const second = parseVtoAccepted(secondAccepted.body, 'The success-before-cancel VTO accept');
      captured.push({ kind: 'outfit_generation', id: second.generation_id });
      const secondCompleted = await waitForVtoStatus(
        page, serviceUrl, headers, second.generation_id,
        (candidate) => candidate.status === 'Complete' || candidate.status === 'Failed',
        'The success-before-cancel VTO generation must complete',
      );
      expect(secondCompleted.status).toBe('Complete');
      const expectedCreditsAfterSecond = firstOutcome === 'cancelled' ? baselineCredits - 1 : baselineCredits - 2;
      expect(await dailyCredits(page, serviceUrl, headers)).toBe(expectedCreditsAfterSecond);
      const cancelAfterSuccess = await cancelVtoGeneration(page.request, serviceUrl, headers, second.generation_id);
      expect(cancelAfterSuccess.status).toBe(409);
      expect(errorCodeOf(cancelAfterSuccess.body)).toBe('effect_terminal');
      expect((cancelAfterSuccess.body as Record<string, unknown>).status).toBe('Complete');
      const afterRefusedCancel = await getVtoGeneration(page.request, serviceUrl, headers, second.generation_id);
      expect(afterRefusedCancel.status).toBe('Complete');
      expect(afterRefusedCancel.imageId).toEqual(expect.any(String));
      expect(await dailyCredits(page, serviceUrl, headers), 'a refused terminal cancel never refunds').toBe(expectedCreditsAfterSecond);
      expect((await listGenerations(page, serviceUrl, headers)).total, 'no cancel creates or deletes an effect').toBe(baselineGenerations + 2);
      productResult = 'passed';
    } finally {
      await captureAllServiceEffectsBestEffort(page, serviceUrl, headers);
    }
  });
});

// ---------------------------------------------------------------------------------------------
// 6. Agent-only conversation delete, latest_reply labels and cleanup receipts/footer.
// ---------------------------------------------------------------------------------------------

test.describe('Conversation delete is Agent-only and the list label comes from latest_reply @regression @full-stack', () => {
  test.describe.configure({ retries: 0 });
  useAgentChatAttempt();

  test('deletes a conversation without a Service retire, keeps list labels free of Waiting and preserves cleanup receipts and footer', async ({ page }) => {
    test.setTimeout(SCENE_APPROVAL_TIMEOUT_MS);
    const serviceUrl = requireEnvironment('E2E_SERVICE_URL');
    const serviceJson = serviceJsonFor(serviceUrl);
    const agentOrigin = agentOriginOf(serviceUrl);
    const headers = serviceHeaders(authorization);
    try {
      const baselineCredits = await dailyCredits(page, serviceUrl, headers);
      const baselineGenerations = (await listGenerations(page, serviceUrl, headers)).total;

      const garment = await uploadTaggedGarment(page, serviceUrl, serviceJson, headers);
      captured.push({ kind: 'wardrobe_item', id: garment.id });
      const outfit = await saveOneOutfit(page, serviceJson, garment);
      captured.push({ kind: 'outfit', id: outfit.id });

      await openStylist(page);
      const sent = await sendBrowserMessage(page, agentOrigin, tryOnOutfitSentence(outfit), 'The delete-turn card');
      const threadId = sent.receipt.conversation_id;
      const card = await proposedActionFor(
        page, serviceUrl, headers, threadId, sent.receipt.assistant_message_id, 'The open Agent card',
      );
      const thread: ThreadSummary = await getThread(page.request, serviceUrl, headers, threadId);
      expect(thread.latest_reply, 'latest_reply derives from the newest assistant message').not.toBeNull();
      expect(thread.latest_reply?.assistant_message_id).toBe(sent.receipt.assistant_message_id);
      expect(thread.latest_reply?.status).toBe('complete');
      expect(thread.latest_reply?.terminal).toBe(true);
      expect(thread.latest_reply && 'reply_id' in thread.latest_reply).toBe(false);

      // The list label now comes only from ThreadSummary.latest_reply. The removed
      // Service open-summaries read is never sent and no Waiting-for-approval badge
      // appears for this complete reply with an open chat-local card.
      const listRequests = recordPageRequests(page);
      const listRefresh = page.waitForResponse(agentResponseMatcher(agentOrigin, {
        method: 'GET',
        path: '/chat/threads',
      }), { timeout: AGENT_CARD_WAIT_MS });
      await reloadAndOpenStylist(page);
      expect((await listRefresh).status()).toBe(200);
      listRequests.stop();
      expect(listRequests.urls.some((url) => new URL(url).pathname.startsWith('/chat/actions')),
        'the list never calls the removed Service action/open-summaries routes').toBe(false);
      const chats = page.getByRole('list', { name: 'Chats' });
      const title = thread.title ?? 'New chat';
      await expect(chats, 'the conversation list shows the conversation').toContainText(title, { timeout: AGENT_CARD_WAIT_MS });
      await expect(chats, 'a complete latest_reply with an open Agent card is never labelled Waiting for approval')
        .not.toContainText('Waiting for your approval');

      // Deleting through the official row menu and confirmation Dialog succeeds while
      // every removed Service action route is answered 503 by the browser: the Agent
      // owns the delete and never calls a Service retire.
      const failingActions = async (route: Route): Promise<void> => {
        await route.fulfill({
          status: 503,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'action_retire_unavailable' }),
        });
      };
      await page.route('**/chat/actions/**', failingActions);
      try {
        await page.getByRole('button', { name: `Chat actions for ${title}`, exact: true }).click();
        await page.getByRole('menuitem', { name: 'Delete', exact: true }).click();
        const dialog = page.getByRole('dialog');
        await expect(dialog, 'row Delete opens the official confirmation Dialog').toBeVisible();
        const deleteWait = page.waitForResponse(agentResponseMatcher(agentOrigin, {
          method: 'DELETE',
          path: `/chat/threads/${threadId}`,
        }));
        const duringDelete = recordPageRequests(page);
        await dialog.getByRole('button', { name: 'Delete chat', exact: true }).click();
        const deleteResponse = await deleteWait;
        duringDelete.stop();
        expect(deleteResponse.status(), 'the confirmed Delete chat is admitted without any Service retire').toBe(200);
        expect(duringDelete.urls.some((url) => new URL(url).pathname.startsWith('/chat/actions')),
          'conversation delete sends no request to a removed Service action route').toBe(false);
        const deleteAnswer = parseDeleteThreadAnswer(await deleteResponse.json(), 'The conversation delete receipt');
        expect(deleteAnswer.thread_id).toBe(threadId);
        expect(deleteAnswer.outcome).toBe('deleted');
        expect((await listChatThreads(page.request, serviceUrl, headers)).threads.map((candidate) => candidate.thread_id),
          'the deleted conversation leaves the owner list').not.toContain(threadId);
        expect(['pending_cleanup', 'complete']).toContain(deleteAnswer.cleanup.state);
        expect(deleteAnswer.cleanup.retryable, 'only a failed cleanup is retryable').toBe(false);
        if (deleteAnswer.cleanup.state === 'complete') {
          expect(deleteAnswer.cleanup.next_retry_at).toBeNull();
        } else {
          expect(deleteAnswer.cleanup.next_retry_at).toEqual(expect.any(String));
        }

        // Every ordinary read of the tombstoned conversation is the same flat 404.
        const floorHeaders = { ...withAgentClientVersion(headers), Accept: 'application/json' };
        await expectFlatNotFound(
          await page.request.get(agentURLOf(serviceUrl, `/threads/${threadId}`), { headers: floorHeaders }),
          'GET the deleted thread',
        );
        await expectFlatNotFound(
          await page.request.get(agentURLOf(serviceUrl, `/threads/${threadId}/messages`), { headers: floorHeaders }),
          'GET the deleted thread messages',
        );
        await expectFlatNotFound(
          await page.request.get(agentURLOf(serviceUrl, `/replies/${sent.receipt.assistant_message_id}`), { headers: floorHeaders }),
          'GET the deleted thread reply by its assistant message id',
        );
        // The delete never executed a Service effect: no generation or credit moved.
        expect((await listGenerations(page, serviceUrl, headers)).total).toBe(baselineGenerations);
        expect(await dailyCredits(page, serviceUrl, headers)).toBe(baselineCredits);
        expect(card.part.action_id).toBeTruthy();

        // Receipt reads: unresolved owner-only content-free tombstones, retry only for failed.
        const unresolved = await listDeletions(page.request, serviceUrl, headers);
        const receipt = unresolved.deletions.find((candidate) => candidate.thread_id === threadId);
        if (receipt !== undefined) {
          expect(Object.keys(receipt).sort()).toEqual(['cleanup', 'deleted_at', 'thread_id']);
          expect(['pending_cleanup', 'failed']).toContain(receipt.cleanup.state);
          expect(receipt.cleanup.retryable).toBe(receipt.cleanup.state === 'failed');
          expect(receipt.cleanup.next_retry_at).toEqual(expect.any(String));
          const retry = await retryDeletion(page.request, serviceUrl, headers, threadId);
          expect(retry.status, 'a pending receipt returns unchanged; a failed one is requeued').toBe(200);
          expect(retry.body).toMatchObject({ deletion: { thread_id: threadId } });
        } else {
          const retry = await retryDeletion(page.request, serviceUrl, headers, threadId);
          expect(retry.status, 'a complete cleanup retry is not found').toBe(404);
        }

        // The cleanup footer stays at the bottom of the history surface and reads the
        // owner receipt list. It never offers opening or restoring a deleted chat.
        const cleanupIssues = page.getByRole('button', { name: 'Cleanup issues', exact: true });
        await expect(cleanupIssues, 'the non-restorable Cleanup issues footer stays').toBeVisible({
          timeout: AGENT_CARD_WAIT_MS,
        });
        const cleanupRead = page.waitForResponse(agentResponseMatcher(agentOrigin, {
          method: 'GET',
          path: '/chat/deletions',
        }), { timeout: 20_000 }).catch(() => undefined);
        await cleanupIssues.click();
        const cleanupResponse = await cleanupRead;
        let shownReceipts: readonly {
          thread_id: string;
          cleanup: { state: string; retryable: boolean; next_retry_at: string | null };
        }[] = unresolved.deletions;
        if (cleanupResponse !== undefined) {
          expect(cleanupResponse.status(), 'the Cleanup issues footer reads GET /chat/deletions').toBe(200);
          const cleanupBody = await cleanupResponse.json() as { deletions?: Array<{
            thread_id: string; cleanup: { state: string; retryable: boolean; next_retry_at: string | null };
          }> };
          shownReceipts = Array.isArray(cleanupBody.deletions) ? cleanupBody.deletions : [];
        }
        const shown = shownReceipts.find((candidate) => candidate.thread_id === threadId);
        const shownRows = page.locator('[data-slot="cleanup-receipt"]');
        if (shown === undefined) {
          await expect(shownRows, 'a complete receipt leaves the unresolved footer list').toHaveCount(0);
        } else {
          await expect(shownRows).toHaveCount(1, { timeout: AGENT_CARD_WAIT_MS });
          await expect(shownRows.first()).toContainText('Deleted chat');
          await expect(shownRows.first()).toContainText(cleanupLabelFor(shown.cleanup.state, shown.cleanup.next_retry_at));
          if (shown.cleanup.state === 'failed' && shown.cleanup.retryable) {
            await expect(shownRows.first().getByRole('button', { name: 'Retry cleanup', exact: true })).toBeVisible();
          } else {
            await expect(shownRows.first().getByRole('button', { name: 'Retry cleanup', exact: true })).toHaveCount(0);
          }
        }
        await expect(page.getByRole('button', { name: 'Restore', exact: true }),
          'a deleted conversation is never restorable').toHaveCount(0);

        // Cleanup completes by the receipt leaving the unresolved list; content never returns.
        await expect.poll(async () => {
          const listed = await listDeletions(page.request, serviceUrl, headers);
          return listed.deletions.some((candidate) => candidate.thread_id === threadId);
        }, { timeout: AGENT_CLEANUP_WAIT_MS, intervals: [1_000, 2_000, 5_000] }).toBe(false);
        expect((await retryDeletion(page.request, serviceUrl, headers, threadId)).status).toBe(404);
        await expectFlatNotFound(
          await page.request.get(agentURLOf(serviceUrl, `/threads/${threadId}/messages`), { headers: floorHeaders }),
          'cleanup never restores the conversation',
        );
        await expect(page.locator('[data-slot="cleanup-issues-footer"]'), 'the cleanup footer stays mounted')
          .toBeVisible();
      } finally {
        await page.unroute('**/chat/actions/**', failingActions);
      }
      productResult = 'passed';
    } finally {
      await captureAllServiceEffectsBestEffort(page, serviceUrl, headers);
    }
  });
});
