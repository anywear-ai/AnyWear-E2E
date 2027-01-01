import { expect, login, test } from './support/fixtures.js';
import { fileURLToPath } from 'node:url';
import { createHash, randomUUID } from 'node:crypto';
import type { APIResponse, Browser, Locator, Page, Route } from '@playwright/test';
import { requireEnvironment, type TestAccount } from './support/account.js';
import { CLIENT_VERSION_HEADER, CLIENT_VERSION_HEADERS } from './support/client-version.js';
import {
  DirectTeardown,
  retainsScope,
  type ProductResult,
  type ResourceRef,
} from './support/cleanup-operation.js';
import {
  readServiceJson,
  serviceOriginOf,
  serviceResponseMatcher,
} from './support/service-json-response.mjs';
import { wardrobeItemLabel } from './support/wardrobe-item-name.js';
import {
  holdNextResultImage,
  holdOutcomeDetailReads,
  installTrackedRoute,
} from './support/route-gates.js';
import {
  AGENT_CARD_WAIT_MS,
  AGENT_READ_TIMEOUT_MS,
  AGENT_REPLY_WAIT_MS,
  AGENT_WORKER_WAIT_MS,
  AGENT_SCHEMA_VERSION,
  CHAT_CLIENT_FLOOR,
  CHAT_PROTOCOL,
  CLIENT_VERSION,
  SERVICE_FLOOR,
  SERVICE_SCHEMA,
  actionPartsOf,
  allowAction,
  assertAgentHealthy,
  assertAgentReady,
  attemptUserMessage,
  agentOriginOf,
  agentURLOf,
  deleteThread,
  denyAction,
  executeFrozenServiceRequest,
  listChatThreads,
  listDeletions,
  matchVtoResultRendition,
  markActionSubmitted,
  markActionUnknown,
  messageTextOf,
  parseAdmissionReceipt,
  parseAllowCardReceipt,
  parseCardActionReceipt,
  parseDeleteThreadAnswer,
  parseVtoGenerateResponse,
  parseVtoOutcomeRead,
  postCardTransition,
  postEditMessage,
  postReloadMessage,
  postUserMessage,
  readAgentCapabilities,
  readServiceDeployment,
  readThreadHistory,
  resolveAndAdoptAgentClientVersionFloor,
  retryDeletion,
  stopReply,
  streamReply,
  vtoOutcomeResultRenditionCandidates,
  waitForActionPart,
  waitForReplyTerminal,
  withAgentClientVersion,
  type ActionPart,
  type AdmissionReceipt,
  type CardState,
  type MessageView,
  type ReplyView,
  type ThreadHistory,
  type UserMessagePart,
  type VtoGenerateResponse,
} from './support/agent-chat.js';

/**
 * The Stylist chat inside the Beta release gate after the #559 checkpoint-memory
 * cutover (ADR-0059, Deep Agents Checkpointer Memory Contract, Agent HTTP contract
 * v1).
 *
 * The Agent owns one stable conversation-scoped LangGraph thread whose official
 * Postgres saver owns native `messages`; the accepted manifest selects ONE explicit
 * checkpoint and the HTTP adapter projects an allowlisted DTO. Visible history is
 * never `chat.messages`, a thread tree, or `getStateHistory`'s newest orphan. Reply
 * execution is the slim R-b table: the admission `Idempotency-Key` is the owner-wide
 * request key, one active reply exists per conversation, and Stop commits the
 * terminal visible reply before it reports success.
 *
 * An action card is immutable `{action_id, kind, state, disclosed_cost, summary,
 * effect_id, preview?}` in an accepted assistant MessageView; the optional #563
 * garment preview is data-only on new nonlegacy vto.start cards. `allow` makes
 * `allow_intent` durable and returns
 * the frozen ordinary Service request; the Client calls that existing Service
 * endpoint directly with its current in-memory bearer and that ordinary
 * `Idempotency-Key`. There is no Service `service_actions` table, no `/chat/actions/**`
 * route, no approval id, no gate sequence and no card expiry: the delivered Service has
 * no action surface because #559 removed it and #566 did not restore it. After
 * Service's ordinary seven-day idempotency receipt expires or is cleaned up, a
 * retained or replayed Allow may be treated as new and charge again; there is no
 * permanent at-most-once promise for old cards. After Allow the accepted effect runs
 * to ordinary completion or failure — there is no post-Allow cancel route.
 *
 * Cards come from the native structured-proposal tools: the reserved call and its
 * fixed acknowledgement are suppressed from public history/SSE, invalid proposals
 * settle complete with zero cards/no error, and only accepted manifest ActionParts
 * are visible. O7 task activity and capabilities are offline-pinned in this round;
 * no deterministic live scenario forces the read-only scout tools.
 *
 * These scenarios are candidate-only: the Development stage never runs or gates the
 * deployed suite. Every wait is a bounded convergence ceiling, never a latency claim.
 * The deterministic two-connection PostgreSQL races, forced summarization,
 * compaction, truncation, orphan newest-first ordering, crash/sweeper/token fences,
 * the historical #559 Recovery-A reverse-0041 transaction and the rich v7 -> v8 import
 * fixture stay in the Agent/Service integration suites; the deployed suite asserts the
 * observable tuple, acceptance, refusal and isolation behaviour those boundaries publish.
 */

test.describe.configure({ mode: 'serial', retries: 0 });

const uploadFixture = fileURLToPath(new URL('./fixtures/dummy.png', import.meta.url));
const MESSAGE_INPUT_LABEL = 'Message input';
const SEND_MESSAGE_LABEL = 'Send message';
const SCENE_SHORT_TIMEOUT_MS = 300_000;
const SCENE_MEMORY_TIMEOUT_MS = 1_800_000;
const SCENE_ACTION_TIMEOUT_MS = 2_400_000;
const SCENE_UI_TIMEOUT_MS = 1_200_000;
const SCENE_PREVIEW_TIMEOUT_MS = 3_600_000;
const PREVIEW_VIEWPORTS = [
  { width: 1024, height: 768, columns: 5 },
  { width: 390, height: 844, columns: 3 },
  { width: 320, height: 568, columns: 2 },
] as const;

interface WardrobeItem {
  id: string;
  name: string | null;
  images: { imageId: string }[];
  category: string;
  taggingStatus: string;
  taggingStateVersion: number;
  archivedAt: string | null;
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
  /** GET /vto/generations list/history items carry their own `id` member. */
  generations: Generation[];
  total: number;
}

/**
 * `GET /vto/generations/{generation_id}` answers the Service
 * `VtoStatusResponseSchema`: its identity field is `generation_id`, NOT the list
 * item's `id`. Keep this separate from the list `Generation` type.
 */
interface GenerationDetail {
  generation_id: string;
  status: string;
  state_version: number;
  imageId: string | null;
}

type ServiceJson = (criteria: { method: string; path?: string }) => ReturnType<typeof serviceResponseMatcher>;

function serviceJsonFor(serviceUrl: string): ServiceJson {
  const serviceOrigin = serviceOriginOf(serviceUrl);
  return (criteria) => serviceResponseMatcher(serviceOrigin, criteria);
}

function requireAuthorization(): string {
  if (!authorization) throw new Error('The attempt has no owner bearer token for its direct API calls');
  return authorization;
}

/** The owner bearer alone; the Agent helpers add the resolved chat floor header. */
function bearerHeaders(): Record<string, string> {
  return { Authorization: requireAuthorization() };
}

/** Direct Service requests carry the committed reviewed Service floor (27) and the owner bearer. */
function serviceHeaders(): Record<string, string> {
  return { ...CLIENT_VERSION_HEADERS, Authorization: requireAuthorization() };
}

function bytes(value: unknown): string {
  return JSON.stringify(value);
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

async function getGeneration(
  page: Page,
  serviceUrl: string,
  headers: Record<string, string>,
  generationId: string,
): Promise<GenerationDetail> {
  const response = await page.request.get(`${serviceUrl}/vto/generations/${generationId}`, { headers });
  expect(response.status()).toBe(200);
  const detail = await readServiceJson<GenerationDetail>(response);
  expect(detail.generation_id, 'the generation detail read names the requested generation').toBe(generationId);
  return detail;
}

interface TaggedGarment {
  readonly id: string;
  readonly imageId: string;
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
  const imageId = latestItem?.images[0]?.imageId;
  if (typeof imageId !== 'string' || imageId.length === 0 || latestItem?.images.length === 0) {
    throw new Error(`Wardrobe item ${accepted.itemId} has no canonical uploaded image after tagging`);
  }
  return {
    id: accepted.itemId,
    imageId,
    label: wardrobeItemLabel(latestItem?.name, latestItem?.category),
    name: latestItem?.name ?? null,
    category: latestItem?.category ?? null,
  };
}

/** Save the attempt's one garment as a saved Outfit through the unchanged Service save path. */
async function saveOneOutfit(page: Page, serviceUrl: string, garment: TaggedGarment): Promise<Outfit> {
  const response = await page.request.post(`${serviceUrl}/outfits`, {
    headers: { ...serviceHeaders(), 'Content-Type': 'application/json' },
    data: JSON.stringify({ wearable_item_ids: [garment.id] }),
  });
  expect([200, 201], 'POST /outfits creates or returns the outfit for exactly this member set').toContain(response.status());
  const outfit = await readServiceJson<Outfit>(response);
  expect(outfit.id).toBeTruthy();
  expect(outfit.wearableItems.map((item) => item.id)).toEqual([garment.id]);
  expect(outfit.generationCount).toBe(0);
  return outfit;
}

async function saveOutfit(
  page: Page,
  serviceUrl: string,
  garments: readonly TaggedGarment[],
): Promise<Outfit> {
  if (garments.length === 0) throw new Error('Cannot save an empty outfit for preview qualification');
  const response = await page.request.post(`${serviceUrl}/outfits`, {
    headers: { ...serviceHeaders(), 'Content-Type': 'application/json' },
    data: JSON.stringify({ wearable_item_ids: garments.map((garment) => garment.id) }),
  });
  expect([200, 201], 'POST /outfits creates or returns the saved outfit').toContain(response.status());
  const accepted = await readServiceJson<Outfit>(response);
  expect(accepted.id).toBeTruthy();
  expect(accepted.generationCount).toBe(0);

  // Preview uses the member order of the owner's GET /outfits response, not a
  // sorted or client-invented order. Read that response back as the oracle.
  const listResponse = await page.request.get(`${serviceUrl}/outfits`, { headers: serviceHeaders() });
  expect(listResponse.status()).toBe(200);
  const list = await readServiceJson<{ outfits: Outfit[] }>(listResponse);
  const outfit = list.outfits.find((candidate) => candidate.id === accepted.id);
  expect(outfit, 'the saved outfit is present in the owner GET /outfits response').toBeDefined();
  if (outfit === undefined) throw new Error('Saved outfit disappeared from GET /outfits');
  expect(outfit.wearableItems).toHaveLength(garments.length);
  expect(
    outfit.wearableItems.map((member) => member.id).sort(),
    'the saved outfit contains exactly the selected garments',
  ).toEqual(garments.map((garment) => garment.id).sort());
  return outfit;
}

/** Set a distinct, realistic garment name before proposal so the frozen preview is attributable. */
async function renameTaggedGarment(
  page: Page,
  serviceUrl: string,
  garment: TaggedGarment,
  name: string,
): Promise<TaggedGarment> {
  const response = await page.request.patch(`${serviceUrl}/wardrobe/items/${garment.id}`, {
    headers: { ...serviceHeaders(), 'Content-Type': 'application/json' },
    data: JSON.stringify({ name }),
  });
  expect(response.status(), 'PATCH /wardrobe/items/{id} updates the garment name').toBe(200);
  const updated = await readServiceJson<{ name: string | null; category: string | null }>(response);
  expect(updated.name).toBe(name);
  return {
    ...garment,
    name: updated.name,
    category: updated.category,
    label: wardrobeItemLabel(updated.name, updated.category),
  };
}

function tryOnItemsSentence(items: readonly TaggedGarment[]): string {
  const names = items.map((item) => JSON.stringify(item.name ?? item.label)).join(', ');
  return `Please try on these individual wardrobe items from my wardrobe, in this exact order: ${names}. Use the individual garment list, not a saved Outfit.`;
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

/** Open the summoned Stylist layer from the floating launcher on a signed-in Workbench route. */
async function openStylist(page: Page, timeout = AGENT_CARD_WAIT_MS): Promise<void> {
  const before = await page.evaluate(() => {
    const holder = window as unknown as { __anywearE2EStylistSummonMarker?: string };
    holder.__anywearE2EStylistSummonMarker = location.href;
    return { href: location.href, historyLength: history.length };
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

/** Send one message through the real Client composer and read the admission it received. */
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
  if (response.status() !== 201 && response.status() !== 200) {
    throw new Error(`${description}: the composer admission answered HTTP ${response.status()}, expected 201 or a duplicate 200`);
  }
  const body = await response.json() as unknown;
  const recorded = body as { conversation_id?: unknown };
  const conversationId = typeof recorded.conversation_id === 'string' ? recorded.conversation_id : undefined;
  if (conversationId === undefined) throw new Error(`${description}: the admission receipt names no conversation`);
  captureConversation(conversationId);
  const receipt = parseAdmissionReceipt(body, description, conversationId);
  const request = response.request();
  const requestBody = request.postDataJSON() as { parent_id?: unknown; parts?: unknown };
  if (requestBody.parent_id !== undefined && requestBody.parent_id !== null && typeof requestBody.parent_id !== 'string') {
    throw new Error(`${description}: an explicit parent_id must be a message id or null`);
  }
  if (!Array.isArray(requestBody.parts)) throw new Error(`${description}: the admission body carries no parts array`);
  const idempotencyKey = request.headers()['idempotency-key'];
  if (idempotencyKey === undefined || idempotencyKey === '') {
    throw new Error(`${description}: the admission request carries no Idempotency-Key header`);
  }
  return {
    receipt,
    idempotencyKey,
    parentId: (requestBody.parent_id ?? null) as string | null,
    parts: requestBody.parts as readonly UserMessagePart[],
  };
}

async function expectFlatNotFound(response: APIResponse, description: string): Promise<void> {
  expect(response.status(), `${description}: must be the flat 404`).toBe(404);
  expect(await response.json(), `${description}: flat not_found`).toEqual({ error: 'not_found' });
}

/** One accepted text turn: admit, wait for the visible terminal reply, return both. */
async function sendTurn(
  page: Page,
  conversationId: string,
  text: string,
  parentId: string | null,
): Promise<{ readonly receipt: AdmissionReceipt; readonly reply: ReplyView }> {
  captureConversation(conversationId);
  const serviceUrl = requireEnvironment('E2E_SERVICE_URL');
  const admitted = await postUserMessage(page.request, serviceUrl, bearerHeaders(), conversationId, {
    idempotencyKey: randomUUID(),
    parentId,
    parts: [{ type: 'text', text }],
  });
  const reply = await waitForReplyTerminal(page.request, serviceUrl, bearerHeaders(), admitted.receipt.reply_id, {
    timeout: AGENT_REPLY_WAIT_MS,
    description: `the accepted turn "${text.slice(0, 40)}" must settle`,
  });
  return { receipt: admitted.receipt, reply };
}

function actionPartOf(history: ThreadHistory, actionId: string): ActionPart | undefined {
  for (const message of history.messages) {
    const part = actionPartsOf(message.parts).find((candidate) => candidate.action_id === actionId);
    if (part !== undefined) return part;
  }
  return undefined;
}

/**
 * Walk the accepted parent links from one message to its root (excluding the message
 * itself). This is the accepted-history ancestry only: it does not read checkpoint IDs,
 * so it proves a new root has no accepted ancestor in another branch, not which
 * official checkpoint the Agent forked from (that remains Agent integration proof).
 */
function acceptedAncestorsOf(messages: readonly MessageView[], messageId: string): readonly string[] {
  const byId = new Map(messages.map((message) => [message.message_id, message]));
  const ancestors: string[] = [];
  let cursor = byId.get(messageId)?.parent_id ?? null;
  const seen = new Set<string>([messageId]);
  while (cursor !== null) {
    if (seen.has(cursor)) throw new Error(`The accepted history has a parent cycle at ${cursor}`);
    seen.add(cursor);
    ancestors.push(cursor);
    cursor = byId.get(cursor)?.parent_id ?? null;
  }
  return ancestors;
}

async function actionStateIn(
  page: Page,
  serviceUrl: string,
  conversationId: string,
  actionId: string,
): Promise<CardState | undefined> {
  const history = await readThreadHistory(page.request, serviceUrl, bearerHeaders(), conversationId);
  return actionPartOf(history, actionId)?.state;
}

/**
 * Candidate-only #563 assertion: the accepted new VTO snapshot carries the frozen
 * preview in the same order as the saved outfit's response members. Unrun until the
 * approved tuple is deployed; this is not deployed proof.
 */
function expectAcceptedOutfitPreview(part: ActionPart, outfit: Outfit): void {
  expect(part.kind).toBe('vto.start');
  expect(part.legacy, 'a new try-on card is not a migrated legacy card').toBeUndefined();
  expect(part.preview, 'the accepted new VTO card carries the immutable garment preview').toBeDefined();
  expect(part.preview?.items.map((item) => item.item_id), 'the preview preserves the saved outfit member order').toEqual(
    outfit.wearableItems.map((item) => item.id),
  );
  expect(part.preview?.items.every((item) => item.name.length > 0)).toBe(true);
}

/**
 * Send a try-on sentence and wait for the accepted assistant message to commit its open
 * action card through the native proposal-tool contract. The reserved proposal tool
 * call and its fixed acknowledgement are suppressed from the public DTO/stream; only
 * the accepted manifest `ActionPart` is observed here.
 */
async function proposeTryOn(
  page: Page,
  conversationId: string,
  outfit: Outfit,
): Promise<{ readonly receipt: AdmissionReceipt; readonly part: ActionPart }> {
  const serviceUrl = requireEnvironment('E2E_SERVICE_URL');
  const turn = await sendTurn(page, conversationId, tryOnOutfitSentence(outfit), null);
  expect(turn.reply.message.status, 'the try-on reply must complete before its action card is accepted').toBe('complete');
  const found = await waitForActionPart(
    page.request,
    serviceUrl,
    bearerHeaders(),
    conversationId,
    turn.receipt.assistant_message_id,
    { timeout: AGENT_REPLY_WAIT_MS, description: 'the accepted try-on reply must commit an action card' },
  );
  expect(found.part.kind, 'the card is the accepted try-on proposal').toBe('vto.start');
  expect(found.part.state, 'a fresh accepted card is open').toBe('open');
  expect(found.part.effect_id, 'a non-submitted VTO card exposes effect_id null').toBeNull();
  expectAcceptedOutfitPreview(found.part, outfit);
  return { receipt: turn.receipt, part: found.part };
}

type PreviewItem = NonNullable<ActionPart['preview']>['items'][number];

function previewAccessibleName(item: PreviewItem, index: number, total: number): string {
  const name = item.name.trim() === '' ? 'Wardrobe item' : item.name;
  return `Proposed garment ${index + 1} of ${total}: ${name}`;
}

function previewCaption(item: PreviewItem): string {
  return item.name.trim() === '' ? 'Wardrobe item' : item.name;
}

function previewActionCard(page: Page, actionId: string): Locator {
  return page.locator(`[data-slot="stylist-action-card"][data-action-id="${actionId}"]`);
}

function assertSignedImageSource(src: string | null, description: string): URL {
  expect(src, `${description} must carry a transient src`).toBeTruthy();
  let parsed: URL;
  try {
    parsed = new URL(src as string);
  } catch {
    throw new Error(`${description}: ${JSON.stringify(src)} is not an absolute URL`);
  }
  expect(parsed.protocol, `${description} must be https`).toBe('https:');
  expect(parsed.username, `${description} must not embed credentials`).toBe('');
  expect(parsed.password, `${description} must not embed credentials`).toBe('');
  expect(parsed.hash, `${description} must not carry a fragment`).toBe('');
  expect(parsed.search.length, `${description} must carry a signed query, not an object key`).toBeGreaterThan(1);
  expect(
    [...parsed.searchParams.values()].some((value) => value.length > 0),
    `${description} must carry a nonempty signature/query value`,
  ).toBe(true);
  return parsed;
}

/**
 * Direct owner-scoped POST /images/urls, used only as an oracle for the signed
 * image URLs the real Client painted. This request is APIRequestContext traffic,
 * not a browser request, so it is not counted in the browser preview fetch log.
 */
async function ownerImageRenditionPathnames(
  page: Page,
  serviceUrl: string,
  imageIds: readonly string[],
): Promise<Map<string, readonly string[]>> {
  const response = await page.request.post(`${serviceUrl}/images/urls`, {
    headers: { ...serviceHeaders(), 'Content-Type': 'application/json' },
    data: JSON.stringify({ imageIds: [...new Set(imageIds)] }),
  });
  expect(response.status(), 'the existing owner-scoped image URL read succeeds').toBe(200);
  const body = await readServiceJson<{
    items?: { imageId?: unknown; status?: unknown; urls?: Record<string, unknown> }[];
  }>(response);
  const paths = new Map<string, readonly string[]>();
  for (const item of body.items ?? []) {
    if (typeof item.imageId !== 'string' || item.status !== 'ok' || typeof item.urls !== 'object' || item.urls === null) continue;
    const renditions: string[] = [];
    for (const name of ['thumb', 'display', 'original'] as const) {
      const raw = item.urls[name];
      if (typeof raw === 'string' && raw.length > 0) {
        try {
          renditions.push(new URL(raw).pathname);
        } catch {
          // A malformed oracle URL is not an allowed pathname.
        }
      }
    }
    if (renditions.length > 0) paths.set(item.imageId, renditions);
  }
  for (const imageId of new Set(imageIds)) {
    expect(paths.get(imageId), `the owner image URL read must offer a signed rendition for ${imageId}`).toBeDefined();
  }
  return paths;
}

function trackBrowserImageUrlRequests(page: Page): string[][] {
  const requests: string[][] = [];
  page.on('request', (request) => {
    if (request.method() !== 'POST' || new URL(request.url()).pathname !== '/images/urls') return;
    try {
      const body = request.postDataJSON() as { imageIds?: unknown };
      if (Array.isArray(body.imageIds) && body.imageIds.every((id) => typeof id === 'string')) {
        requests.push([...body.imageIds]);
      }
    } catch {
      // A non-JSON or unreadable unrelated request is not a preview fetch.
    }
  });
  return requests;
}

function previewImageUrlRequests(requests: readonly (readonly string[])[], imageIds: readonly string[]): readonly (readonly string[])[] {
  const ids = new Set(imageIds);
  return requests.filter((batch) => batch.length > 0 && batch.every((id) => ids.has(id)));
}

/**
 * Prove the rendered strip for one accepted ActionPart: frozen item order and
 * captions, ordinal accessible names, the actual uploaded signed image URLs
 * (matched by origin-less pathname against a fresh owner POST /images/urls
 * oracle, never by signature), and genuinely loaded raster `<img>` elements.
 * No Client harness, synthetic SVG or mocked image is involved.
 */
async function expectExpandedRealPreview(
  card: Locator,
  part: ActionPart,
  renditionPaths: ReadonlyMap<string, readonly string[]>,
): Promise<readonly string[]> {
  const preview = part.preview;
  expect(preview, 'the accepted new nonlegacy vto.start card carries a preview').toBeDefined();
  if (preview === undefined) throw new Error('Accepted try-on card has no preview');
  const section = card.locator('[data-slot="stylist-proposed-garments"]');
  const region = section.locator('[data-slot="stylist-proposed-garments-region"]');
  const tiles = section.locator('[data-slot="stylist-proposed-garment-tile"]');
  const total = preview.items.length;
  const labels = preview.items.map((item, index) => previewAccessibleName(item, index, total));

  await expect(section, 'the accepted card owns the Proposed garments section').toBeVisible();
  await expect(section).toHaveAttribute('aria-label', 'Proposed garments');
  await expect(
    card.getByRole('region', { name: 'Proposed garments', exact: true }),
    'the read-only preview is labelled as the named region',
  ).toBeVisible();
  await expect(region).toBeVisible();
  await expect(region.getByRole('button'), 'the read-only expanded preview has no selection/edit/zoom/remove button').toHaveCount(0);
  await expect(region.getByRole('link'), 'the read-only expanded preview has no clickable image control').toHaveCount(0);
  await expect(region.locator('[data-slot*="selection"]'), 'no retired chooser/selection DOM is revived').toHaveCount(0);
  await expect(tiles).toHaveCount(total);
  expect(
    await tiles.evaluateAll((nodes) => nodes.map((node) => node.getAttribute('aria-label'))),
    'tile order and accessible names follow the accepted frozen proposal order',
  ).toEqual(labels);
  expect(
    (await section.locator('[data-slot="stylist-proposed-garment-caption"]').allTextContents()).map((text) => text.trim()),
    'visible captions are the accepted frozen names in the same order',
  ).toEqual(preview.items.map(previewCaption));

  const renderedSources: string[] = [];
  for (const [index, item] of preview.items.entries()) {
    const tile = tiles.nth(index);
    const image = section.getByRole('img', { name: labels[index], exact: true });
    await expect(tile, 'the tile is a named group').toHaveAttribute('role', 'group');
    await expect(tile).toHaveAttribute('aria-label', labels[index]);
    await expect(tile).toHaveAttribute('data-item-id', item.item_id);
    await expect(tile).toHaveAttribute('data-image-id', item.image_id);
    await expect(image, 'the real signed image has the ordinal accessible name').toHaveCount(1);
    await expect(image).toBeVisible();
    await image.scrollIntoViewIfNeeded();
    expect(await image.getAttribute('alt'), 'alt is derived from the frozen name and ordinal').toBe(labels[index]);
    await expect(image).toHaveAttribute('loading', 'lazy');
    await expect(image).toHaveAttribute('decoding', 'async');
    await expect(image).toHaveAttribute('referrerpolicy', 'no-referrer');
    await expect.poll(async () => await image.evaluate((node) => {
      const img = node as HTMLImageElement;
      return img.complete && img.naturalWidth > 0;
    }), { timeout: AGENT_CARD_WAIT_MS, intervals: [200, 500, 1_000] }).toBe(true);
    const style = await image.evaluate((node) => ({
      fit: getComputedStyle(node).objectFit,
      frame: getComputedStyle(node.parentElement as HTMLElement).aspectRatio,
    }));
    expect(style.fit, 'the preview image keeps the whole garment visible').toBe('contain');
    expect(style.frame, 'the fixed 4:5 frame avoids layout shift').toBe('4 / 5');
    const rawSrc = await image.getAttribute('src');
    const src = assertSignedImageSource(rawSrc, `preview item ${index} image`);
    const paths = renditionPaths.get(item.image_id);
    expect(paths, `the owner image URL read has the frozen image_id ${item.image_id}`).toBeDefined();
    expect(paths ?? [], 'the painted signed URL is a Service-signed rendition of the frozen image_id').toContain(src.pathname);
    renderedSources.push(src.href);
  }
  return renderedSources;
}

async function expectPreviewLayout(
  page: Page,
  card: Locator,
  itemCount: number,
  expectedColumns: number,
  viewport: { readonly width: number; readonly height: number },
): Promise<void> {
  const tiles = card.locator('[data-slot="stylist-proposed-garment-tile"]');
  await expect(tiles).toHaveCount(itemCount);
  const tops = await tiles.evaluateAll((nodes) => [...new Set(nodes.map((node) => (
    Math.round(node.getBoundingClientRect().top)
  )))]);
  expect(tops, `${viewport.width}px preview wraps into ${Math.ceil(itemCount / expectedColumns)} row(s)`).toHaveLength(
    Math.ceil(itemCount / expectedColumns),
  );
  const firstTop = Math.round((await tiles.first().boundingBox())?.y ?? Number.NaN);
  expect(
    await tiles.evaluateAll((nodes, top) => nodes.filter((node) => Math.round(node.getBoundingClientRect().top) === top).length, firstTop),
    `${viewport.width}px preview has ${Math.min(itemCount, expectedColumns)} column(s)`,
  ).toBe(Math.min(itemCount, expectedColumns));
  const frame = await card.locator('[data-slot="stylist-proposed-garment-frame"]').first().boundingBox();
  expect(frame, 'the first preview frame has a measurable bounding box').not.toBeNull();
  if (frame !== null) expect(Math.abs(frame.width / frame.height - 0.8)).toBeLessThan(0.03);
  const overflow = await page.evaluate(() => ({
    documentWidth: document.documentElement.scrollWidth,
    bodyWidth: document.body.scrollWidth,
    viewportWidth: window.innerWidth,
  }));
  expect(overflow.documentWidth, 'the document has no horizontal overflow').toBeLessThanOrEqual(overflow.viewportWidth + 1);
  expect(overflow.bodyWidth, 'the body has no horizontal overflow').toBeLessThanOrEqual(overflow.viewportWidth + 1);
  expect(
    await card.locator('[data-slot="stylist-proposed-garments"]').evaluate((node) => node.scrollWidth - node.clientWidth),
    'the accepted preview strip itself has no horizontal overflow',
  ).toBeLessThanOrEqual(1);
}

/**
 * Acceptance requires the disclosure's target to exist in the DOM while
 * collapsed (hidden appropriately) so aria-controls resolves; the region is
 * still the same stable id when expanded again. Tiles must be out of the
 * accessibility tree, not merely visually clipped.
 */
async function expectCollapsedPreview(
  card: Locator,
  part: ActionPart,
  expectLiveAnnouncement = true,
): Promise<Locator> {
  const preview = part.preview;
  if (preview === undefined) throw new Error('Accepted try-on card has no preview');
  const section = card.locator('[data-slot="stylist-proposed-garments"]');
  const region = section.locator('[data-slot="stylist-proposed-garments-region"]');
  const disclosure = section.locator('[data-slot="stylist-proposed-garments-disclosure"]');
  const total = preview.items.length;
  await expect(disclosure, 'the loaded Complete result exposes one native disclosure').toBeVisible();
  await expect(disclosure).toHaveText(`Show proposed garments (${total})`);
  await expect(disclosure).toHaveAttribute('aria-expanded', 'false');
  const controls = await disclosure.getAttribute('aria-controls');
  expect(controls, 'aria-controls names the stable disclosure target').toBeTruthy();
  await expect(region, 'the aria-controls target remains in the DOM while collapsed').toHaveCount(1);
  await expect(region, 'the collapsed target is hidden').toBeHidden();
  await expect(region).toHaveAttribute('id', controls as string);
  await expect(region.locator('[data-slot="stylist-proposed-garment-tile"]'), 'collapsed wrapper renders zero tiles').toHaveCount(0);
  await expect(region.locator('[data-slot="stylist-proposed-garments-retry"]'), 'collapsed wrapper renders no hidden Retry').toHaveCount(0);
  for (const [index, item] of preview.items.entries()) {
    const label = previewAccessibleName(item, index, total);
    await expect(card.getByRole('img', { name: label, exact: true }), 'collapsed tile image is out of the accessibility tree').toHaveCount(0);
    await expect(card.getByRole('group', { name: label, exact: true }), 'collapsed tile is out of the accessibility tree').toHaveCount(0);
  }
  const status = section.locator('[data-slot="stylist-proposed-garments-status"]');
  await expect(section.locator('[role="status"]'), 'one strip-level status live region').toHaveCount(1);
  await expect(status).toHaveAttribute('aria-live', 'polite');
  await expect(status).toHaveAttribute('aria-atomic', 'true');
  await expect(status).toHaveText(expectLiveAnnouncement
    ? 'Try-on result loaded. Proposed garments collapsed.'
    : '');
  return disclosure;
}

async function expectCollapsedAfterRealLoad(card: Locator, part: ActionPart): Promise<Locator> {
  const image = card.locator('[data-slot="stylist-vto-result-image"]');
  await expect(image, 'the reloaded Complete card paints the real result image').toBeVisible({ timeout: AGENT_CARD_WAIT_MS });
  await image.scrollIntoViewIfNeeded();
  await expect.poll(async () => await image.evaluate((node) => {
    const img = node as HTMLImageElement;
    return img.complete && img.naturalWidth > 0;
  }), { timeout: AGENT_CARD_WAIT_MS, intervals: [200, 500, 1_000] }).toBe(true);
  assertSignedImageSource(await image.getAttribute('src'), 'the reloaded real result image');
  return await expectCollapsedPreview(card, part, false);
}

async function expectDisclosureExpanded(card: Locator, part: ActionPart, disclosure: Locator): Promise<void> {
  const preview = part.preview;
  if (preview === undefined) throw new Error('Accepted try-on card has no preview');
  const section = card.locator('[data-slot="stylist-proposed-garments"]');
  const region = section.locator('[data-slot="stylist-proposed-garments-region"]');
  await expect(disclosure).toHaveText(`Hide proposed garments (${preview.items.length})`);
  await expect(disclosure).toHaveAttribute('aria-expanded', 'true');
  await expect(region).toBeVisible();
  await expect(region).toHaveAttribute('id', (await disclosure.getAttribute('aria-controls')) as string);
  await expect(section.getByRole('img')).toHaveCount(preview.items.length);
  for (const [index, item] of preview.items.entries()) {
    await expect(section.getByRole('img', {
      name: previewAccessibleName(item, index, preview.items.length), exact: true,
    })).toBeVisible();
  }
}

function signedImageLeakTokens(sources: readonly string[]): readonly string[] {
  const tokens = new Set<string>();
  for (const source of sources) {
    let url: URL;
    try {
      url = new URL(source);
    } catch {
      continue;
    }
    tokens.add(source);
    tokens.add(url.pathname);
    if (url.pathname.startsWith('/')) tokens.add(url.pathname.slice(1));
    try {
      tokens.add(decodeURIComponent(url.pathname));
      if (decodeURIComponent(url.pathname).startsWith('/')) tokens.add(decodeURIComponent(url.pathname).slice(1));
    } catch {
      // Keep the raw pathname tokens only.
    }
    tokens.add(url.search);
    for (const [name, value] of url.searchParams) {
      if (name.toLowerCase().includes('signature') && value.length > 0) tokens.add(value);
    }
  }
  return [...tokens].filter((token) => token.length > 0);
}

async function browserPersistentStorageDump(page: Page): Promise<string> {
  return await page.evaluate(async () => {
    const output: {
      local: Record<string, string>;
      session: Record<string, string>;
      indexed: Record<string, unknown>;
      cache: string[];
    } = {
      local: { ...localStorage },
      session: { ...sessionStorage },
      indexed: {},
      cache: [],
    };
    const databases = typeof indexedDB.databases === 'function' ? await indexedDB.databases() : [];
    for (const info of databases) {
      if (!info.name) continue;
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open(info.name as string);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      try {
        const stores: Record<string, unknown[]> = {};
        for (const storeName of Array.from(db.objectStoreNames)) {
          const transaction = db.transaction(storeName, 'readonly');
          const store = transaction.objectStore(storeName);
          stores[storeName] = await new Promise<unknown[]>((resolve, reject) => {
            const request = store.getAll();
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
          });
        }
        output.indexed[info.name] = stores;
      } finally {
        db.close();
      }
    }
    if ('caches' in window) {
      for (const name of await caches.keys()) {
        const cache = await caches.open(name);
        for (const request of await cache.keys()) {
          output.cache.push(request.url);
          const response = await cache.match(request);
          if (response !== undefined) output.cache.push(await response.clone().text());
        }
      }
    }
    return JSON.stringify(output);
  });
}

async function expectNoPreviewLeak(
  page: Page,
  card: Locator,
  preview: NonNullable<ActionPart['preview']>,
  renderedSources: readonly string[],
): Promise<void> {
  const idsAndImageIds = preview.items.flatMap((item) => [item.item_id, item.image_id]);
  const urlTokens = signedImageLeakTokens(renderedSources);
  const visibleText = await page.locator('body').innerText();
  for (const token of [...idsAndImageIds, ...urlTokens]) {
    expect(visibleText.includes(token), 'visible text never leaks a raw preview id, signed URL or object key').toBe(false);
  }
  const attrLeaks = await card.evaluate((root, input) => {
    const leaks: string[] = [];
    // data-item-id/data-image-id are the component's non-visible DOM test hooks;
    // src is the one permitted transient signed capability. Every other
    // attribute (including alt, aria-label, aria-controls and title) must stay
    // free of raw ids, signed URLs and object keys.
    const exempt = new Set(['src', 'data-item-id', 'data-image-id']);
    for (const element of [root, ...Array.from(root.querySelectorAll('*'))]) {
      for (const attribute of Array.from(element.attributes)) {
        if (exempt.has(attribute.name)) continue;
        if ([...input.ids, ...input.tokens].some((token) => attribute.value.includes(token))) {
          leaks.push(`${element.tagName.toLowerCase()}[${attribute.name}]`);
        }
      }
    }
    return leaks;
  }, { ids: idsAndImageIds, tokens: urlTokens });
  expect(attrLeaks, 'non-visible data hooks are the only attributes carrying the accepted ids; src alone carries the signed URL').toEqual([]);
  const storage = await browserPersistentStorageDump(page);
  for (const token of urlTokens) {
    expect(
      storage.includes(token),
      'localStorage/sessionStorage/IndexedDB/CacheStorage never persist a signed preview URL or object key',
    ).toBe(false);
  }
}

function outcomeDetailPattern(generationId: string): RegExp {
  return new RegExp(`/vto/generations/${generationId}(?:\\?.*)?$`);
}

function trackOutcomeDetailRequests(page: Page, generationId: string): string[] {
  const paths: string[] = [];
  page.on('request', (request) => {
    if (request.method() !== 'GET') return;
    const url = new URL(request.url());
    if (url.pathname === `/vto/generations/${generationId}`) paths.push(url.pathname);
  });
  return paths;
}

/**
 * Route-only renewal simulation for the new-result reset: fetch the real
 * Service outcome, bump only its version, and fulfill the response with CORS
 * headers preserved. The actual signed result URL and the real generation
 * remain in use; this is not a synthetic result image.
 */
async function bumpNextOutcomeVersion(page: Page, generationId: string): Promise<void> {
  const pattern = outcomeDetailPattern(generationId);
  let handled = false;
  const handler = async (route: Route): Promise<void> => {
    if (route.request().method() !== 'GET' || handled) {
      await route.continue();
      return;
    }
    const fetched = await route.fetch();
    const raw = await fetched.json() as Record<string, unknown>;
    expect(typeof raw.state_version, 'the live outcome has a state_version to bump').toBe('number');
    raw.state_version = (raw.state_version as number) + 1;
    await route.fulfill({ response: fetched, json: raw });
    handled = true;
  };
  const trackedRoute = await installTrackedRoute(page, pattern, handler);
  try {
    const deadline = Date.now() + AGENT_CARD_WAIT_MS;
    while (!handled && Date.now() < deadline) {
      await page.evaluate(() => { window.dispatchEvent(new Event('focus')); });
      await page.waitForTimeout(250);
    }
    expect(handled, 'a focus re-read reaches the one-shot new-version route').toBe(true);
  } finally {
    await trackedRoute.dispose();
  }
}

async function readCompletedGenerationResponse(
  page: Page,
  serviceUrl: string,
  headers: Record<string, string>,
  generationId: string,
): Promise<Record<string, unknown>> {
  let latest: Record<string, unknown> | undefined;
  await expect.poll(async () => {
    const response = await page.request.get(`${serviceUrl}/vto/generations/${generationId}`, { headers });
    if (response.status() !== 200) return `HTTP ${response.status()}`;
    latest = await readServiceJson<Record<string, unknown>>(response);
    return latest.status;
  }, { timeout: AGENT_WORKER_WAIT_MS, intervals: [1_000, 2_000, 5_000] }).toBe('Complete');
  if (latest === undefined) throw new Error('The live VTO generation never returned a Complete body');
  return latest;
}

async function proposeTryOnInBrowser(
  page: Page,
  prompt: string,
  description: string,
): Promise<{ readonly receipt: AdmissionReceipt; readonly part: ActionPart }> {
  const serviceUrl = requireEnvironment('E2E_SERVICE_URL');
  const sent = await sendBrowserMessage(page, agentOriginOf(serviceUrl), prompt, description);
  const reply = await waitForReplyTerminal(page.request, serviceUrl, bearerHeaders(), sent.receipt.reply_id, {
    timeout: AGENT_REPLY_WAIT_MS,
    description: `${description}: the Client-admitted reply must settle`,
  });
  expect(reply.message.status, 'the try-on reply settles before its action card is accepted').toBe('complete');
  const found = await waitForActionPart(
    page.request, serviceUrl, bearerHeaders(), sent.receipt.conversation_id, sent.receipt.assistant_message_id,
    { timeout: AGENT_REPLY_WAIT_MS, description: `${description}: an accepted action card is committed` },
  );
  expect(found.part.kind, 'the accepted proposal is vto.start').toBe('vto.start');
  expect(found.part.state, 'a fresh accepted card is open').toBe('open');
  expect(found.part.effect_id, 'an open VTO card has no Service effect yet').toBeNull();
  expect(found.part.preview, 'the accepted card carries the real optional preview').toBeDefined();
  return { receipt: sent.receipt, part: found.part };
}

async function clickPreviewAllow(
  page: Page,
  agentOrigin: string,
  serviceOrigin: string,
  conversationId: string,
  actionId: string,
  card: Locator,
): Promise<{
  readonly generationId: string;
  readonly serviceRequestBody: Record<string, unknown>;
  readonly serviceResponseBody: VtoGenerateResponse;
}> {
  const allowResponseWait = page.waitForResponse((response) => {
    if (response.request().method() !== 'POST') return false;
    const url = new URL(response.url());
    return url.origin === agentOrigin
      && url.pathname === `/chat/threads/${conversationId}/actions/${actionId}/allow`;
  }, { timeout: AGENT_CARD_WAIT_MS });
  const serviceResponseWait = page.waitForResponse((response) => {
    if (response.request().method() !== 'POST') return false;
    const url = new URL(response.url());
    return url.origin === serviceOrigin && url.pathname === '/vto/generations';
  }, { timeout: AGENT_CARD_WAIT_MS });

  await card.getByRole('button', { name: 'Allow', exact: true }).click();
  const allowResponse = await allowResponseWait;
  expect(allowResponse.status(), 'the rendered Allow records allow_intent on the Agent').toBe(200);
  const receipt = parseAllowCardReceipt(await allowResponse.json(), 'the browser Allow receipt');
  expect(receipt.action_id).toBe(actionId);
  expect(receipt.conversation_id).toBe(conversationId);
  expect(receipt.state).toBe('allow_intent');
  expect(receipt.service_request.path).toBe('/vto/generations');

  const serviceResponse = await serviceResponseWait;
  expect(serviceResponse.status(), 'the Client calls the existing Service endpoint directly').toBe(202);
  const serviceRequest = serviceResponse.request();
  expect(new URL(serviceRequest.url()).pathname, 'the Client uses the frozen Service path').toBe('/vto/generations');
  const serviceRequestBody = serviceRequest.postDataJSON() as Record<string, unknown>;
  expect(serviceRequestBody, 'the Client sends the exact frozen Service request body').toEqual(receipt.service_request.body);
  const serviceResponseBody = parseVtoGenerateResponse(
    await readServiceJson<unknown>(serviceResponse),
    'the existing Service POST /vto/generations 202 response',
  );
  const generationId = serviceResponseBody.generation_id;
  captured.push({ kind: 'outfit_generation', id: generationId });
  return { generationId, serviceRequestBody, serviceResponseBody };
}

interface CertifiedRealPreview {
  readonly generationId: string;
  readonly serviceRequestBody: Record<string, unknown>;
  readonly serviceResponseBody: VtoGenerateResponse;
  readonly outcome: Locator;
  readonly outcomeRequests: string[];
  readonly disclosure: Locator;
  readonly resultSrc: string;
  readonly previewRequestCount: number;
}

/**
 * Drive one freshly accepted preview card through the real Allow click and real
 * Service generation: Pending/Processing keeps originals expanded, the real
 * Complete image is held at the network boundary to prove collapse happens only
 * after the browser loaded it, then default collapse exposes the disclosure.
 * Every wait is a convergence bound, not a latency claim.
 */
async function certifyRealPreviewAfterAllow(
  page: Page,
  card: Locator,
  part: ActionPart,
  conversationId: string,
  actionId: string,
  agentOrigin: string,
  serviceOrigin: string,
  previewRequests: readonly (readonly string[])[],
): Promise<CertifiedRealPreview> {
  const serviceUrl = requireEnvironment('E2E_SERVICE_URL');
  const previewRequestCount = previewRequests.length;
  const resultImageGate = await holdNextResultImage(page);
  try {
    const allowed = await clickPreviewAllow(page, agentOrigin, serviceOrigin, conversationId, actionId, card);
    const outcome = card.locator('[data-slot="stylist-vto-outcome"]');
    const outcomeRequests = trackOutcomeDetailRequests(page, allowed.generationId);

    await expect(card).toHaveAttribute('data-action-state', 'submitted', { timeout: AGENT_CARD_WAIT_MS });
    await expect(outcome, 'the submitted VTO card carries the read-time outcome projection').toBeVisible({ timeout: AGENT_CARD_WAIT_MS });
    const liveGeneration = await getGeneration(page, serviceUrl, serviceHeaders(), allowed.generationId);
    expect(['Pending', 'Processing'], 'the real generation is still in flight immediately after Service accepts it').toContain(liveGeneration.status);
    await expect.poll(async () => await outcome.getAttribute('data-phase'), {
      timeout: AGENT_WORKER_WAIT_MS, intervals: [200, 500, 1_000],
    }).toMatch(/^(pending|processing)$/);
    await expect(card.locator('[data-slot="stylist-proposed-garments-region"]'), 'originals stay expanded while the real generation is pending/processing').toBeVisible();
    await expect(card.getByRole('button', { name: /proposed garments/i }), 'no disclosure exists before a loaded Complete result').toHaveCount(0);
    expect(previewRequests.length, 'pending/processing does not re-sign valid cached previews').toBe(previewRequestCount);

    const resultImage = card.locator('[data-slot="stylist-vto-result-image"]');
    await expect(outcome).toHaveAttribute('data-phase', 'complete', { timeout: AGENT_WORKER_WAIT_MS });
    await expect(resultImage, 'Complete paints the result <img> inside the same card').toHaveCount(1);
    await resultImage.scrollIntoViewIfNeeded();
    await expect.poll(() => resultImageGate.heldUrl(), {
      timeout: AGENT_CARD_WAIT_MS, intervals: [200, 500, 1_000],
    }).not.toBeNull();
    expect(
      await resultImage.evaluate((node) => {
        const image = node as HTMLImageElement;
        return image.complete && image.naturalWidth > 0;
      }),
      'the Complete outcome alone must not count as a loaded result while its real bytes are still held',
    ).toBe(false);
    await expect(card.locator('[data-slot="stylist-proposed-garments-region"]'), 'Complete-before-load still keeps originals expanded').toBeVisible();
    await expect(card.getByRole('button', { name: /proposed garments/i }), 'no collapse control before the result actually loads').toHaveCount(0);

    // dispose() releases the gate first, waits for the held handler's single
    // route.continue() to settle, and only then unroutes. Do not call
    // page.unroute() while the handler is paused: Playwright auto-continues it.
    await resultImageGate.dispose();
    await expect.poll(async () => await resultImage.evaluate((node) => {
      const image = node as HTMLImageElement;
      return image.complete && image.naturalWidth > 0;
    }), { timeout: AGENT_CARD_WAIT_MS, intervals: [200, 500, 1_000] }).toBe(true);
    const disclosure = await expectCollapsedPreview(card, part);
    const resultSrc = await resultImage.getAttribute('src');
    assertSignedImageSource(resultSrc, 'the real Complete result image');
    expect(await resultImage.getAttribute('data-image-id'), 'the result image carries its stable Service image id').toBeTruthy();
    expect(await card.innerText(), 'the completed card shows no refund badge or claim').not.toMatch(/\brefund/i);
    expect(previewRequests.length, 'after default collapse no hidden preview image is signed again').toBe(previewRequestCount);
  return {
    generationId: allowed.generationId,
    serviceRequestBody: allowed.serviceRequestBody,
    serviceResponseBody: allowed.serviceResponseBody,
      outcome,
      outcomeRequests,
      disclosure,
      resultSrc: resultSrc as string,
      previewRequestCount,
    };
  } finally {
    await resultImageGate.dispose();
  }
}

/**
 * Manual disclosure/keyboard, same-result refresh and new-version reset on a
 * card whose real result has already loaded and collapsed.
 */
async function qualifyPreviewDisclosureAndReset(
  page: Page,
  card: Locator,
  part: ActionPart,
  outcomeRequests: readonly string[],
  previewRequests: readonly (readonly string[])[],
  generationId: string,
): Promise<Locator> {
  const preview = part.preview;
  if (preview === undefined) throw new Error('Accepted try-on card has no preview');
  const disclosure = card.locator('[data-slot="stylist-proposed-garments-disclosure"]');
  await expect(disclosure).toBeVisible();
  await expect(disclosure).toHaveText(`Show proposed garments (${preview.items.length})`);
  await expect(disclosure).toHaveAttribute('aria-expanded', 'false');
  const countAtCollapse = previewRequests.length;

  const collapsedReads = outcomeRequests.length;
  await page.evaluate(() => { window.dispatchEvent(new Event('focus')); });
  await expect.poll(() => outcomeRequests.length, {
    timeout: AGENT_CARD_WAIT_MS, intervals: [200, 500, 1_000],
  }).toBeGreaterThan(collapsedReads);
  await page.waitForTimeout(250);
  expect(previewRequests.length, 'a default-collapsed card does not sign its hidden tiles on outcome refresh').toBe(countAtCollapse);

  await disclosure.focus();
  await expect(disclosure).toBeFocused();
  await page.keyboard.press('Enter');
  await expectDisclosureExpanded(card, part, disclosure);
  await expect(disclosure, 'keyboard expansion retains focus').toBeFocused();
  expect(previewRequests.length, 'manual Show uses the still-valid in-memory preview URLs').toBe(countAtCollapse);

  // A same-logical-result refresh re-reads fresh signed URLs. It must not reset
  // manual expansion or sign preview images again.
  const manualReads = outcomeRequests.length;
  await page.waitForTimeout(1_100);
  await page.evaluate(() => { window.dispatchEvent(new Event('focus')); });
  await expect.poll(() => outcomeRequests.length, {
    timeout: AGENT_CARD_WAIT_MS, intervals: [200, 500, 1_000],
  }).toBeGreaterThan(manualReads);
  await expect(disclosure).toHaveText(`Hide proposed garments (${preview.items.length})`);
  await expect(card.locator('[data-slot="stylist-proposed-garments-region"]')).toBeVisible();
  expect(previewRequests.length, 'same-result renewal never re-signs a valid manually expanded preview').toBe(countAtCollapse);

  // A newer result version/image identity is a new logical result: the former
  // manual expansion must reset to the default collapsed state.
  await bumpNextOutcomeVersion(page, generationId);
  const resetDisclosure = await expectCollapsedPreview(card, part);
  expect(previewRequests.length, 'new-result reset stays collapsed without hidden preview signing').toBe(countAtCollapse);
  return resetDisclosure;
}

async function expectPreviewMobileAndDesktop(
  page: Page,
  card: Locator,
  part: ActionPart,
  renditionPaths: ReadonlyMap<string, readonly string[]>,
  requestLog: readonly (readonly string[])[],
  viewports: readonly { readonly width: number; readonly height: number; readonly columns: number }[],
  singleBatch = true,
): Promise<void> {
  const items = part.preview?.items ?? [];
  const expectedBatch = [...new Set(items.map((item) => item.image_id))];
  for (const viewport of viewports) {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    const before = requestLog.length;
    await reloadAndOpenStylist(page);
    await expect(card).toBeVisible({ timeout: AGENT_CARD_WAIT_MS });
    await expect(card.locator('[data-slot="stylist-proposed-garments-region"]')).toBeVisible();
    await expectExpandedRealPreview(card, part, renditionPaths);
    await expectPreviewLayout(page, card, items.length, viewport.columns, viewport);
    const batches = previewImageUrlRequests(requestLog.slice(before), expectedBatch);
    if (singleBatch) {
      expect(batches, `reload at ${viewport.width}px signs one group-level preview batch`).toEqual([expectedBatch]);
    } else {
      expect(batches.length, `reload at ${viewport.width}px resolves the second card's preview images`).toBeGreaterThan(0);
    }
  }
}

/** A fresh browser context/device: separate storage and JS memory, signed in as the same owner. */
async function openFreshDevicePage(browser: Browser, workerAccount: TestAccount): Promise<{
  readonly page: Page;
  readonly close: () => Promise<void>;
}> {
  const context = await browser.newContext({
    baseURL: requireEnvironment('E2E_CLIENT_URL'),
    viewport: { width: 1024, height: 768 },
  });
  try {
    const freshPage = await context.newPage();
    await login(freshPage, workerAccount);
    return { page: freshPage, close: async () => { await context.close(); } };
  } catch (error) {
    await context.close();
    throw error;
  }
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
    const response = await page.request.get(`${serviceUrl}/outfits`, { headers });
    if (response.status() === 200) {
      const body = await readServiceJson<{ outfits: Outfit[] }>(response);
      for (const outfit of body.outfits) {
        if (!captured.some((ref) => ref.kind === 'outfit' && ref.id === outfit.id)) {
          captured.push({ kind: 'outfit', id: outfit.id });
        }
      }
    }
  } catch {
    // Best-effort cleanup registration only; the scenario's own result stands.
  }
}

/**
 * One attempt's setup and teardown. Setup binds the attempt's local cleanup
 * declaration, asserts the deployed checkpoint-memory tuple (Agent health, readiness,
 * Service floor 27 / schema 35), signs in, then resolves the direct-Agent chat floor
 * from the capability at the live Client's compiled 29.
 */
function useCheckpointChatAttempt(): void {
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
      throw new Error(`No cleanup test scope is declared for the checkpoint chat scenario ${JSON.stringify(testInfo.title)}`);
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
    const health = await assertAgentHealthy(page.request, serviceUrl);
    expect(health.chatProtocol, 'the Agent advertises durable-checkpoint-v1').toBe(CHAT_PROTOCOL);
    expect(health.schemaVersion, 'the Agent chat schema is v8').toBe(AGENT_SCHEMA_VERSION);
    expect(health.minimumClientVersion, 'health keeps the Service global compiled floor 27; chat floor 28 is the capabilities gate').toBe(SERVICE_FLOOR);
    await assertAgentReady(page.request, serviceUrl);
    const deployment = await readServiceDeployment(page.request, serviceUrl);
    expect(deployment.minimumClientVersion, 'the Service global compiled floor is the approved 27').toBe(SERVICE_FLOOR);
    expect(deployment.schemaVersion, 'the delivered Service schema is 35').toBe(SERVICE_SCHEMA);
    const authorized = page.waitForRequest((request) => new URL(request.url()).pathname === '/users/me'
      && request.headers().authorization !== undefined);
    await login(page, workerAccount);
    authorization = (await authorized).headers().authorization;
    if (!authorization) throw new Error('Sign-in did not capture the bearer session the agent reads require');
    const chatFloor = await resolveAndAdoptAgentClientVersionFloor(
      page.request,
      serviceUrl,
      authorization,
      requireEnvironment('E2E_CLIENT_URL'),
    );
    expect(chatFloor, 'the enrolled capabilities advertise the Agent chat floor 28').toBe(CHAT_CLIENT_FLOOR);
  });

  test.afterEach(async ({ page }, testInfo) => {
    if (!teardown) return;
    if (productResult === 'skipped') {
      productResult = testInfo.status === testInfo.expectedStatus ? 'skipped' : 'failed';
    }
    if (authorization) {
      await captureAllServiceEffectsBestEffort(
        page,
        requireEnvironment('E2E_SERVICE_URL'),
        serviceHeaders(),
      );
    }
    for (const { kind, id } of captured) teardown.capture(kind, id);
    const generationIds = captured.filter((ref) => ref.kind === 'outfit_generation').map((ref) => ref.id);
    if (generationIds.length > 0 && authorization) {
      const headers = serviceHeaders();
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
    if (retainsScope(result.teardown_result)) {
      expect(result.scope_state, result.retention_reason ?? 'teardown retained its scope').toBe('retained');
      throw new Error(`Teardown gate failed (${result.teardown_result}): ${result.retention_reason ?? 'unknown'}`);
    }
  });
}

const ATTEMPT_SCOPES = new Map([
  ['advertises the exact checkpoint tuple and refuses old callers and retired surfaces',
    'checkpoint-chat.spec.ts::tuple-capability-refusals'],
  ['keeps three turns, one reload read and one retry on one conversation',
    'checkpoint-chat.spec.ts::memory-turns-reload-retry'],
  ['branches root edit, middle edit, reload and a new root without mutating old siblings',
    'checkpoint-chat.spec.ts::branches-edit-reload-default'],
  ['replays one request key, conflicts on changed or cross-conversation reuse and holds one active reply',
    'checkpoint-chat.spec.ts::reply-request-key-active'],
  ['commits Stop as a terminal cancelled reply and retries it as an explicit new branch',
    'checkpoint-chat.spec.ts::stop-terminal-retry'],
  ['deletes a conversation to a flat tombstone on every path and lists its cleanup receipt',
    'checkpoint-chat.spec.ts::deletion-tombstone-d1'],
  ['denies an open try-on card without an effect and resolves concurrent Deny and Allow to one winner',
    'checkpoint-chat.spec.ts::action-deny-concurrent-win'],
  ['allows through the frozen direct Service request, records unknown and submitted, and never resends on reload',
    'checkpoint-chat.spec.ts::action-allow-frozen-request'],
  ['renders an accepted reply in the Stylist layer, restores it after reload and fits the phone viewport',
    'checkpoint-chat.spec.ts::client-runtime-reload-phone'],
  ['clicks the rendered Allow card, sends the frozen direct Service request with the current bearer and never resends on reload',
    'checkpoint-chat.spec.ts::client-ui-allow-direct-service'],
  ['shows real outfit and garment-list previews and collapses them only after the loaded result',
    'checkpoint-chat.spec.ts::client-garment-preview-success'],
  ['keeps garment previews expanded for route-controlled outcome failures, unavailable states and a broken result image',
    'checkpoint-chat.spec.ts::client-garment-preview-outcome-failures'],
]);

let teardown: DirectTeardown | undefined;
let authorization: string | undefined;
let captured: ResourceRef[] = [];
let productResult: ProductResult = 'skipped';
const leaseGenerationFor = (seed: string) => (parseInt(createHash('sha256').update(seed).digest('hex').slice(0, 6), 16) % 2_000_000) + 1;

/** Record one Agent conversation this attempt created, so its owner DELETE runs in finalize. */
function captureConversation(conversationId: string): void {
  captured.push({ kind: 'agent_conversation', id: conversationId });
}

// ---------------------------------------------------------------------------------------------
// 1. Tuple, capability, artifact declarations and refusals.
// ---------------------------------------------------------------------------------------------

test.describe('Checkpoint memory checkpoint-memory-tuple qualification @regression @full-stack', () => {
  useCheckpointChatAttempt();

  test('advertises the exact checkpoint tuple and refuses old callers and retired surfaces', async ({ page }) => {
    test.setTimeout(SCENE_SHORT_TIMEOUT_MS);
    const serviceUrl = requireEnvironment('E2E_SERVICE_URL');
    const auth = requireAuthorization();
    const agentOrigin = agentOriginOf(serviceUrl);

    const capabilities = await readAgentCapabilities(page.request, serviceUrl, bearerHeaders());
    expect(capabilities.chatProtocol).toBe(CHAT_PROTOCOL);
    expect(capabilities.minClientVersion, 'the Agent chat floor is 28').toBe(CHAT_CLIENT_FLOOR);
    expect(capabilities.durableCheckpoint).toEqual({ version: 1, minClientVersion: 28 });
    expect(capabilities.checkpointMemory).toEqual({ version: 1, minClientVersion: 28 });
    expect(capabilities.structuredProposals, 'positive native structured-proposal capability').toEqual({ version: 1, minClientVersion: 28 });
    expect(capabilities.taskActivity, 'positive O7 compact task-activity capability').toEqual({ version: 1, minClientVersion: 28 });
    expect(capabilities.conversations).toEqual({ version: 1, enabled: true });
    expect(capabilities.imageInput, 'image_input advertises only its availability gate').toEqual({ available: expect.any(Boolean) });
    expect(typeof capabilities.imageInput.available, 'image availability is a boolean, never required true').toBe('boolean');

    // The Service's own statement: global compiled floor 27 and delivered schema 35.
    const deployment = await readServiceDeployment(page.request, serviceUrl);
    expect(deployment.minimumClientVersion).toBe(SERVICE_FLOOR);
    expect(deployment.schemaVersion).toBe(SERVICE_SCHEMA);
    expect(CLIENT_VERSION_HEADERS[CLIENT_VERSION_HEADER], 'direct Service requests present the committed floor 27')
      .toBe(String(SERVICE_FLOOR));
    expect(CLIENT_VERSION, 'the deployed Client compiled version is 29').toBe(29);

    // `/chat/health` stays a public read without a Client-version floor and states the
    // protocol, Agent schema 8 and the existing health field `minimum_client_version`
    // = Service global compiled floor 27. The Agent chat floor 28 is the capabilities
    // gate read above (`/chat/capabilities`), never the health field.
    const health = await assertAgentHealthy(page.request, serviceUrl);
    expect(health.minimumClientVersion, 'health minimum_client_version is the Service global floor 27').toBe(SERVICE_FLOOR);

    // The Agent authenticates before its handlers, so the floor refusal is proved with
    // this valid owner bearer. Both old Client 26 and pre-floor 27 are refused; 28 is admitted.
    const statefulRoutes: readonly [string, string][] = [
      ['GET', '/chat/capabilities'],
      ['GET', '/chat/threads'],
      ['GET', `/chat/threads/${randomUUID()}`],
      ['GET', `/chat/threads/${randomUUID()}/history`],
      ['POST', `/chat/threads/${randomUUID()}/messages`],
      ['POST', `/chat/threads/${randomUUID()}/actions/${randomUUID()}/deny`],
      ['GET', `/chat/replies/${randomUUID()}`],
      ['GET', `/chat/replies/${randomUUID()}/stream`],
      ['POST', `/chat/replies/${randomUUID()}/stop`],
    ];
    for (const oldVersion of [26, 27]) {
      for (const [method, path] of statefulRoutes) {
        const response = await page.request.fetch(`${agentOrigin}${path}`, {
          method,
          headers: {
            Authorization: auth,
            [CLIENT_VERSION_HEADER]: String(oldVersion),
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          data: method === 'POST' ? '{}' : undefined,
          timeout: AGENT_READ_TIMEOUT_MS,
        });
        expect(response.status(), `Agent ${method} ${path} refuses Client ${oldVersion}`).toBe(400);
        const refusal = await response.json() as Record<string, unknown>;
        expect(refusal.error, `Agent ${method} ${path} names CLIENT_VERSION_UNSUPPORTED`).toBe('CLIENT_VERSION_UNSUPPORTED');
        expect(refusal.minimum_client_version).toBe(CHAT_CLIENT_FLOOR);
        expect(refusal.received_client_version).toBe(oldVersion);
      }
    }
    const atFloor = await page.request.get(agentURLOf(serviceUrl, '/capabilities'), {
      headers: { Authorization: auth, [CLIENT_VERSION_HEADER]: String(CHAT_CLIENT_FLOOR) },
    });
    expect(atFloor.status(), 'an owner at chat floor 28 is admitted').toBe(200);

    // Public health/readiness are exempt from the floor and keep reporting the tuple.
    for (const path of ['/health', '/readyz']) {
      const response = await page.request.get(agentURLOf(serviceUrl, path), {
        headers: { [CLIENT_VERSION_HEADER]: '26' },
      });
      expect(response.status(), `Agent ${path} stays a public read below the floor`).toBe(200);
    }
    const chatHealthAt26 = await page.request.get(agentURLOf(serviceUrl, '/health'), {
      headers: { [CLIENT_VERSION_HEADER]: '26' },
    });
    const chatHealthBody = await chatHealthAt26.json() as Record<string, unknown>;
    expect(chatHealthBody.chat_protocol).toBe(CHAT_PROTOCOL);
    expect(chatHealthBody.schema_version).toBe(AGENT_SCHEMA_VERSION);
    expect(chatHealthBody.minimum_client_version, 'chat health reports the Service floor 27, not the chat floor 28')
      .toBe(SERVICE_FLOOR);
    expect(health.agentCommit).toMatch(/^[0-9a-f]{40}$/);

    // The sole bearer-only cleanup-receipt exemption: no Client-version header needed.
    const anonymousDeletionRead = await page.request.get(agentURLOf(serviceUrl, '/deletions'), {
      headers: { [CLIENT_VERSION_HEADER]: '26' },
    });
    expect(anonymousDeletionRead.status(), 'GET /chat/deletions stays bearer-only, not version-gated').toBe(401);
    const deletionRead = await page.request.get(agentURLOf(serviceUrl, '/deletions'), {
      headers: { Authorization: auth, [CLIENT_VERSION_HEADER]: '26' },
    });
    expect(deletionRead.status(), 'the owner cleanup receipt read is exempt from the chat floor').toBe(200);

    // Removed Agent surfaces: a floor-valid owner bearer gets the flat not_found.
    const retiredAgentRoutes: readonly [string, string][] = [
      ['POST', '/chat'],
      ['GET', '/chat/approvals'],
      ['GET', `/chat/runs/${randomUUID()}/events`],
      ['POST', `/chat/runs/${randomUUID()}/cancel`],
      ['POST', `/chat/runs/${randomUUID()}/approvals/${randomUUID()}/selection`],
      ['GET', `/chat/threads/${randomUUID()}/tree`],
      ['GET', `/chat/threads/${randomUUID()}/messages`],
    ];
    for (const [method, path] of retiredAgentRoutes) {
      const response = await page.request.fetch(`${agentOrigin}${path}`, {
        method,
        headers: { ...withAgentClientVersion({ Authorization: auth }), 'Content-Type': 'application/json' },
        data: method === 'GET' ? undefined : '{}',
        timeout: AGENT_READ_TIMEOUT_MS,
      });
      await expectFlatNotFound(response, `${method} ${path} is retired after #559`);
    }

    // The delivered Service has no action surface because #559 removed it and #566 did
    // not restore it; that removal is NOT probed from E2E: the shared edge sends
    // `/chat/*` to the Agent, so a `/chat/actions/**` answer here cannot prove the
    // Service route is gone. The absent `service_actions` table, the absent
    // `service_action_id` columns, the journal and the catalog stay Service/Infra-owned
    // evidence.
    productResult = 'passed';
  });
});

// ---------------------------------------------------------------------------------------------
// 2. One conversation-scoped memory: three turns, a reload read and one retry.
// ---------------------------------------------------------------------------------------------

test.describe('Checkpoint memory conversation history qualification @regression @full-stack', () => {
  useCheckpointChatAttempt();

  test('keeps three turns, one reload read and one retry on one conversation', async ({ page }) => {
    test.setTimeout(SCENE_MEMORY_TIMEOUT_MS);
    const serviceUrl = requireEnvironment('E2E_SERVICE_URL');
    const conversationId = randomUUID();

    const first = await sendTurn(
      page, conversationId,
      'Please remember this codeword for our conversation: AMBER-OWL-417. Reply with only: stored.',
      null,
    );
    const second = await sendTurn(
      page, conversationId,
      'Second turn: suggest one quiet linen outfit for a summer lunch in one sentence.',
      first.receipt.assistant_message_id,
    );
    const third = await sendTurn(
      page, conversationId,
      'Third turn: what was the codeword I asked you to remember at the start? Reply with only that codeword.',
      second.receipt.assistant_message_id,
    );
    // Observable model memory: the third turn's reply is produced from the same
    // conversation thread and names the codeword only the first user turn supplied.
    // (Forced summarization / compaction preserving content is Agent integration proof,
    // not claimed by this deployed scenario.)
    expect(messageTextOf(third.reply.message).toUpperCase(), 'the model recalls the codeword from the first turn')
      .toContain('AMBER-OWL-417');

    for (const [label, turn, expectedParent] of [
      ['first', first, null],
      ['second', second, first.receipt.assistant_message_id],
      ['third', third, second.receipt.assistant_message_id],
    ] as const) {
      expect(turn.reply.message.status, `the ${label} accepted reply is complete`).toBe('complete');
      expect(turn.receipt.conversation_id).toBe(conversationId);
      expect(turn.receipt.duplicate).toBe(false);
      const history = await readThreadHistory(page.request, serviceUrl, bearerHeaders(), conversationId);
      const user = history.messages.find((message) => message.message_id === turn.receipt.user_message_id);
      const assistant = history.messages.find((message) => message.message_id === turn.receipt.assistant_message_id);
      expect(user?.parent_id, `the ${label} user message continues from the previous accepted assistant`).toBe(expectedParent);
      expect(assistant?.parent_id, `the ${label} assistant message is a child of its own user message`).toBe(turn.receipt.user_message_id);
      expect(assistant?.role).toBe('assistant');
      expect(assistant?.reply_id).toBe(turn.receipt.reply_id);
    }

    const history = await readThreadHistory(page.request, serviceUrl, bearerHeaders(), conversationId);
    expect(history.messages).toHaveLength(6);
    expect(history.defaultHeadId, 'the accepted continuation is the default head').toBe(third.receipt.assistant_message_id);
    expect(new Set(history.messages.map((message) => message.message_id)).size, 'one accepted conversation, no duplicate rows').toBe(6);

    // Pagination reads the same single snapshot through a one-message cursor.
    const paged = await readThreadHistory(page.request, serviceUrl, bearerHeaders(), conversationId, { limit: 1 });
    expect(paged.pages).toBe(6);
    expect(paged.viewCheckpointId).toBe(history.viewCheckpointId);
    expect(paged.defaultHeadId).toBe(history.defaultHeadId);
    expect(paged.messages.map((message) => message.message_id)).toEqual(history.messages.map((message) => message.message_id));

    // The wire is the allowlisted DTO only: no saver handle, manifest control, system
    // role, reasoning field or signed URL appears on it.
    const raw = await page.request.get(
      agentURLOf(serviceUrl, `/threads/${conversationId}/history?limit=100`),
      { headers: { ...withAgentClientVersion({ Authorization: requireAuthorization() }), Accept: 'application/json' } },
    );
    expect(raw.status()).toBe(200);
    const rawBody = await raw.json() as Record<string, unknown>;
    expect(Object.keys(rawBody).sort()).toEqual(['conversation_id', 'default_head_id', 'messages', 'next_cursor', 'view_checkpoint_id']);
    expect(bytes(rawBody)).not.toMatch(/"(reasoning|reasoning_content|checkpoint_ns|manifest|signed_url|authorization|thread_id|saver_config)":/i);
    for (const message of rawBody.messages as Record<string, unknown>[]) {
      expect(Object.keys(message).sort()).toEqual([
        'created_at', 'error_code', 'message_id', 'parent_id', 'parts', 'reply_id', 'role',
        'status', 'terminal_at', 'version',
      ]);
      for (const part of message.parts as Record<string, unknown>[]) {
        expect(['text', 'image', 'task_card', 'action', 'tool_call', 'tool_result', 'image_activity'])
          .toContain(part.type);
      }
    }

    // Reload (a fresh accepted-history read) returns the identical visible messages.
    const reloaded = await readThreadHistory(page.request, serviceUrl, bearerHeaders(), conversationId);
    expect(reloaded.viewCheckpointId).toBe(history.viewCheckpointId);
    expect(reloaded.defaultHeadId).toBe(history.defaultHeadId);
    expect(reloaded.messages).toEqual(history.messages);
    const summary = (await page.request.get(agentURLOf(serviceUrl, `/threads/${conversationId}`), {
      headers: withAgentClientVersion({ Authorization: requireAuthorization() }),
    }));
    expect(summary.status()).toBe(200);
    const summaryBody = await summary.json() as { thread: { thread_id: string; default_head_id: string | null } };
    expect(summaryBody.thread.thread_id).toBe(conversationId);
    expect(summaryBody.thread.default_head_id, 'the directory summary reads the accepted manifest head').toBe(history.defaultHeadId);

    // One retry: Reload on the third accepted user message reuses the original user input
    // once, adds only a new assistant sibling, and leaves the old reply unchanged.
    const oldThirdAssistant = history.messages.find((message) => message.message_id === third.receipt.assistant_message_id);
    const retried = await postReloadMessage(
      page.request, serviceUrl, bearerHeaders(), conversationId, third.receipt.user_message_id, randomUUID(),
    );
    expect(retried.status).toBe(201);
    expect(retried.receipt.duplicate).toBe(false);
    expect(retried.receipt.user_message_id, 'Reload never appends the original user input a second time')
      .toBe(third.receipt.user_message_id);
    expect(retried.receipt.assistant_message_id).not.toBe(third.receipt.assistant_message_id);
    expect(retried.receipt.conversation_id).toBe(conversationId);
    const retryReply = await waitForReplyTerminal(page.request, serviceUrl, bearerHeaders(), retried.receipt.reply_id, {
      timeout: AGENT_REPLY_WAIT_MS,
      description: 'the explicit retry reply must settle',
    });
    expect(retryReply.message.status).toBe('complete');

    const afterRetry = await readThreadHistory(page.request, serviceUrl, bearerHeaders(), conversationId);
    expect(afterRetry.messages).toHaveLength(7);
    expect(afterRetry.messages.filter((message) => message.message_id === third.receipt.user_message_id)).toHaveLength(1);
    const oldAfterRetry = afterRetry.messages.find((message) => message.message_id === third.receipt.assistant_message_id);
    expect(oldAfterRetry, 'the previous assistant sibling is still accepted and unchanged').toEqual(oldThirdAssistant);
    const newAssistant = afterRetry.messages.find((message) => message.message_id === retried.receipt.assistant_message_id);
    expect(newAssistant?.parent_id).toBe(third.receipt.user_message_id);
    expect(messageTextOf(newAssistant as MessageView).toUpperCase(), 'the retried reply still recalls the earlier-turn codeword')
      .toContain('AMBER-OWL-417');
    expect(afterRetry.defaultHeadId, 'only the new accepted continuation becomes the default head')
      .toBe(retried.receipt.assistant_message_id);
    expect(afterRetry.viewCheckpointId).not.toBe(history.viewCheckpointId);

    // A parent from another conversation cannot resume or read this thread: unknown/foreign
    // accepted ids are the same flat not-found, and a controlled parent is never chosen.
    const other = randomUUID();
    const foreignParent = await attemptUserMessage(page.request, serviceUrl, bearerHeaders(), other, {
      idempotencyKey: randomUUID(),
      parentId: third.receipt.assistant_message_id,
      parts: [{ type: 'text', text: 'This parent belongs to another conversation.' }],
    });
    expect(foreignParent.status, 'a foreign accepted parent message is not found and never joins another thread').toBe(404);
    expect(foreignParent.body).toEqual({ error: 'not_found' });
    productResult = 'passed';
  });
});

// ---------------------------------------------------------------------------------------------
// 3. Branching: root edit, middle edit, reload, new root, multi-sibling accepted frontier.
// ---------------------------------------------------------------------------------------------

test.describe('Checkpoint memory branch edit and reload qualification @regression @full-stack', () => {
  useCheckpointChatAttempt();

  test('branches root edit, middle edit, reload and a new root without mutating old siblings', async ({ page }) => {
    test.setTimeout(SCENE_MEMORY_TIMEOUT_MS);
    const serviceUrl = requireEnvironment('E2E_SERVICE_URL');
    const conversationId = randomUUID();

    const first = await sendTurn(page, conversationId, 'First turn: one quiet linen outfit idea, please.', null);
    const second = await sendTurn(page, conversationId, 'Second turn: what shoes pair with that outfit?', first.receipt.assistant_message_id);
    const beforeBranch = await readThreadHistory(page.request, serviceUrl, bearerHeaders(), conversationId);

    // Middle edit of the second user message: a new user sibling from the verified
    // pre-user base (the first accepted assistant), not a mutation of the old turn.
    const middle = await postEditMessage(
      page.request, serviceUrl, bearerHeaders(), conversationId, second.receipt.user_message_id,
      { idempotencyKey: randomUUID(), parts: [{ type: 'text', text: 'Edited second turn: what light jacket pairs with that outfit?' }] },
    );
    expect(middle.status).toBe(201);
    expect(middle.receipt.user_message_id).not.toBe(second.receipt.user_message_id);
    expect(middle.receipt.assistant_message_id).not.toBe(second.receipt.assistant_message_id);
    expect(middle.receipt.duplicate).toBe(false);
    const middleReply = await waitForReplyTerminal(page.request, serviceUrl, bearerHeaders(), middle.receipt.reply_id, {
      timeout: AGENT_REPLY_WAIT_MS, description: 'the middle-edit reply must settle',
    });
    expect(middleReply.message.status).toBe('complete');
    let history = await readThreadHistory(page.request, serviceUrl, bearerHeaders(), conversationId);
    const middleUser = history.messages.find((message) => message.message_id === middle.receipt.user_message_id);
    expect(middleUser?.parent_id, 'a middle edit forks from the edited turn\'s pre-user base').toBe(first.receipt.assistant_message_id);
    expect(messageTextOf(middleUser as MessageView)).toContain('Edited second turn');
    expect(history.messages.find((message) => message.message_id === second.receipt.user_message_id), 'the old user sibling is retained')
      .toEqual(beforeBranch.messages.find((message) => message.message_id === second.receipt.user_message_id));
    expect(history.messages.find((message) => message.message_id === second.receipt.assistant_message_id), 'the old assistant sibling is retained')
      .toEqual(beforeBranch.messages.find((message) => message.message_id === second.receipt.assistant_message_id));
    expect(history.defaultHeadId, 'the new accepted continuation becomes the default head').toBe(middle.receipt.assistant_message_id);

    // Root edit after completion: a new accepted root with no accepted ancestor from
    // the old branch. (The official empty-baseline checkpoint itself is Agent
    // integration proof; this deployed scenario reads only accepted-history parents.)
    const rootEdit = await postEditMessage(
      page.request, serviceUrl, bearerHeaders(), conversationId, first.receipt.user_message_id,
      { idempotencyKey: randomUUID(), parts: [{ type: 'text', text: 'Edited first turn: one relaxed weekend outfit idea, please.' }] },
    );
    expect(rootEdit.status).toBe(201);
    expect(rootEdit.receipt.user_message_id).not.toBe(first.receipt.user_message_id);
    const rootReply = await waitForReplyTerminal(page.request, serviceUrl, bearerHeaders(), rootEdit.receipt.reply_id, {
      timeout: AGENT_REPLY_WAIT_MS, description: 'the root-edit reply must settle',
    });
    expect(rootReply.message.status).toBe('complete');
    history = await readThreadHistory(page.request, serviceUrl, bearerHeaders(), conversationId);
    const newRoot = history.messages.find((message) => message.message_id === rootEdit.receipt.user_message_id);
    expect(newRoot?.parent_id, 'a root edit is a new accepted root, never the newest sibling').toBeNull();
    expect(acceptedAncestorsOf(history.messages, rootEdit.receipt.user_message_id), 'the root edit has no accepted ancestor in another branch')
      .toEqual([]);
    expect(acceptedAncestorsOf(history.messages, rootEdit.receipt.assistant_message_id), 'the root-edit reply belongs only to the new root')
      .toEqual([rootEdit.receipt.user_message_id]);
    expect(history.messages.find((message) => message.message_id === first.receipt.user_message_id), 'the old root branch is retained')
      .toEqual(beforeBranch.messages.find((message) => message.message_id === first.receipt.user_message_id));
    expect(history.messages.find((message) => message.message_id === first.receipt.assistant_message_id), 'the old root reply is retained')
      .toEqual(beforeBranch.messages.find((message) => message.message_id === first.receipt.assistant_message_id));
    expect(history.defaultHeadId, 'only an accepted new continuation changes the default head').toBe(rootEdit.receipt.assistant_message_id);

    // Reload the original accepted user turn: another assistant sibling under the same
    // user message, never a duplicate user message and never a rewrite of the old reply.
    const reload = await postReloadMessage(
      page.request, serviceUrl, bearerHeaders(), conversationId, first.receipt.user_message_id, randomUUID(),
    );
    expect(reload.status).toBe(201);
    expect(reload.receipt.user_message_id, 'Reload reuses the original accepted user message').toBe(first.receipt.user_message_id);
    expect(reload.receipt.assistant_message_id).not.toBe(first.receipt.assistant_message_id);
    const reloadReply = await waitForReplyTerminal(page.request, serviceUrl, bearerHeaders(), reload.receipt.reply_id, {
      timeout: AGENT_REPLY_WAIT_MS, description: 'the reload branch reply must settle',
    });
    expect(reloadReply.message.status).toBe('complete');
    history = await readThreadHistory(page.request, serviceUrl, bearerHeaders(), conversationId);
    const firstTurnSiblings = history.messages.filter((message) => (
      message.role === 'assistant' && message.parent_id === first.receipt.user_message_id
    ));
    expect(firstTurnSiblings.map((message) => message.message_id).sort(), 'the accepted multi-sibling frontier is preserved')
      .toEqual([first.receipt.assistant_message_id, reload.receipt.assistant_message_id].sort());
    expect(history.messages.filter((message) => message.message_id === first.receipt.user_message_id)).toHaveLength(1);
    expect(history.defaultHeadId).toBe(reload.receipt.assistant_message_id);

    // A new root after branches: root send on an existing conversation uses the explicit
    // empty baseline and changes the default only through its accepted new continuation.
    const newRootTurn = await postUserMessage(page.request, serviceUrl, bearerHeaders(), conversationId, {
      idempotencyKey: randomUUID(),
      parentId: null,
      parts: [{ type: 'text', text: 'A brand new root after the branches: one colour palette for winter.' }],
    });
    expect(newRootTurn.status).toBe(201);
    const newRootReply = await waitForReplyTerminal(page.request, serviceUrl, bearerHeaders(), newRootTurn.receipt.reply_id, {
      timeout: AGENT_REPLY_WAIT_MS, description: 'the new-root reply must settle',
    });
    expect(newRootReply.message.status).toBe('complete');
    const final = await readThreadHistory(page.request, serviceUrl, bearerHeaders(), conversationId);
    const finalRoot = final.messages.find((message) => message.message_id === newRootTurn.receipt.user_message_id);
    expect(finalRoot?.parent_id).toBeNull();
    expect(finalRoot?.message_id).not.toBe(first.receipt.user_message_id);
    expect(acceptedAncestorsOf(final.messages, newRootTurn.receipt.user_message_id), 'the new root has no accepted ancestor')
      .toEqual([]);
    expect(acceptedAncestorsOf(final.messages, newRootTurn.receipt.assistant_message_id), 'the new root reply has only its own user parent')
      .toEqual([newRootTurn.receipt.user_message_id]);
    expect(final.defaultHeadId).toBe(newRootTurn.receipt.assistant_message_id);
    for (const oldId of [
      first.receipt.user_message_id, first.receipt.assistant_message_id,
      second.receipt.user_message_id, second.receipt.assistant_message_id,
      middle.receipt.user_message_id, middle.receipt.assistant_message_id,
      rootEdit.receipt.user_message_id, rootEdit.receipt.assistant_message_id,
      reload.receipt.assistant_message_id,
    ]) {
      expect(final.messages.some((message) => message.message_id === oldId), `old accepted message ${oldId} remains readable`)
        .toBe(true);
    }

    // Historical branch selection is read-only: re-reading the accepted history twice
    // never changes the pointer or the default head.
    const readAgain = await readThreadHistory(page.request, serviceUrl, bearerHeaders(), conversationId);
    expect(readAgain.viewCheckpointId).toBe(final.viewCheckpointId);
    expect(readAgain.defaultHeadId).toBe(final.defaultHeadId);
    expect(readAgain.messages).toEqual(final.messages);
    productResult = 'passed';
  });
});

// ---------------------------------------------------------------------------------------------
// 4. Slim R-b: owner-wide request key, replay/conflict and one active reply.
// ---------------------------------------------------------------------------------------------

test.describe('Checkpoint memory reply request key qualification @regression @full-stack', () => {
  useCheckpointChatAttempt();

  test('replays one request key, conflicts on changed or cross-conversation reuse and holds one active reply', async ({ page }) => {
    test.setTimeout(SCENE_MEMORY_TIMEOUT_MS);
    const serviceUrl = requireEnvironment('E2E_SERVICE_URL');
    const conversation = randomUUID();
    captureConversation(conversation);
    const requestKey = randomUUID();
    const text = 'Turn one for the owner-wide request-key scenario.';

    const admitted = await postUserMessage(page.request, serviceUrl, bearerHeaders(), conversation, {
      idempotencyKey: requestKey,
      parentId: null,
      parts: [{ type: 'text', text }],
    });
    expect(admitted.status).toBe(201);
    expect(admitted.receipt.duplicate).toBe(false);
    await waitForReplyTerminal(page.request, serviceUrl, bearerHeaders(), admitted.receipt.reply_id, {
      timeout: AGENT_REPLY_WAIT_MS, description: 'the request-key anchor reply must settle',
    });

    // Same owner+conversation+key+canonical fingerprint replays the original receipt
    // after terminal and publishes nothing new.
    const replay = await postUserMessage(page.request, serviceUrl, bearerHeaders(), conversation, {
      idempotencyKey: requestKey, parentId: null, parts: [{ type: 'text', text }],
    });
    expect(replay.status).toBe(200);
    expect(replay.receipt.duplicate).toBe(true);
    expect(replay.receipt.reply_id).toBe(admitted.receipt.reply_id);
    expect(replay.receipt.assistant_message_id).toBe(admitted.receipt.assistant_message_id);
    expect(replay.receipt.user_message_id).toBe(admitted.receipt.user_message_id);
    expect(replay.receipt.turn_id).toBe(admitted.receipt.turn_id);
    const afterReplay = await readThreadHistory(page.request, serviceUrl, bearerHeaders(), conversation);
    expect(afterReplay.messages).toHaveLength(2);

    // Same conversation + key with a different canonical fingerprint is 409.
    const changed = await attemptUserMessage(page.request, serviceUrl, bearerHeaders(), conversation, {
      idempotencyKey: requestKey, parentId: null, parts: [{ type: 'text', text: 'A changed body under the same request key.' }],
    });
    expect(changed.status).toBe(409);
    expect(changed.error).toBe('idempotency_conflict');
    expect((await readThreadHistory(page.request, serviceUrl, bearerHeaders(), conversation)).messages).toHaveLength(2);

    // Any reuse of that owner/key in another conversation is 409 regardless of
    // fingerprint and never replays the original receipt.
    const other = randomUUID();
    captureConversation(other);
    for (const bodyText of [text, 'A different body in another conversation.']) {
      const reused = await attemptUserMessage(page.request, serviceUrl, bearerHeaders(), other, {
        idempotencyKey: requestKey, parentId: null, parts: [{ type: 'text', text: bodyText }],
      });
      expect(reused.status, 'owner-wide request key reuse in another conversation always conflicts').toBe(409);
      expect(reused.error).toBe('idempotency_conflict');
      expect(typeof reused.body).not.toBe('undefined');
    }

    // The other conversation is still usable with a fresh key; the old key stays burnt
    // for it too (409), and the original conversation's receipt is untouched.
    const freshKey = randomUUID();
    const otherFirst = await postUserMessage(page.request, serviceUrl, bearerHeaders(), other, {
      idempotencyKey: freshKey, parentId: null, parts: [{ type: 'text', text: 'A fresh key for the second conversation.' }],
    });
    expect(otherFirst.status).toBe(201);
    const otherReused = await attemptUserMessage(page.request, serviceUrl, bearerHeaders(), other, {
      idempotencyKey: requestKey, parentId: null, parts: [{ type: 'text', text }],
    });
    expect(otherReused.status).toBe(409);
    expect(otherReused.error).toBe('idempotency_conflict');
    const stillOriginal = await readThreadHistory(page.request, serviceUrl, bearerHeaders(), conversation);
    expect(stillOriginal.messages).toHaveLength(2);

    // One active reply per conversation: a second admission while the first is still
    // pending/running answers 409 reply_active and names the active reply. A fresh
    // conversation is retried because a fast reply can finish before the second POST;
    // observing the conflict is the assertion, not a latency claim.
    let observedConflict = false;
    let activeReplyId: string | undefined;
    for (let attempt = 0; attempt < 4 && !observedConflict; attempt += 1) {
      const activeConversation = randomUUID();
      captureConversation(activeConversation);
      const first = await postUserMessage(page.request, serviceUrl, bearerHeaders(), activeConversation, {
        idempotencyKey: randomUUID(),
        parentId: null,
        parts: [{ type: 'text', text: 'Please write a detailed three-paragraph styling plan for a formal dinner; take your time.' }],
      });
      const concurrent = await attemptUserMessage(page.request, serviceUrl, bearerHeaders(), activeConversation, {
        idempotencyKey: randomUUID(),
        parentId: null,
        parts: [{ type: 'text', text: 'A competing second root while the first reply is still active.' }],
      });
      if (concurrent.status === 409 && concurrent.error === 'reply_active') {
        observedConflict = true;
        activeReplyId = first.receipt.reply_id;
        const conflict = concurrent.body as Record<string, unknown>;
        expect(conflict.reply_id, 'the active-reply conflict names the reply that owns the conversation').toBe(first.receipt.reply_id);
        expect(['pending', 'running']).toContain(conflict.status as string);
        const terminal = await waitForReplyTerminal(page.request, serviceUrl, bearerHeaders(), first.receipt.reply_id, {
          timeout: AGENT_REPLY_WAIT_MS, description: 'the active anchor reply must settle',
        });
        expect(terminal.message.status).toBe('complete');
        // After the terminal reply the same conversation accepts a fresh key and parent.
        const next = await postUserMessage(page.request, serviceUrl, bearerHeaders(), activeConversation, {
          idempotencyKey: randomUUID(),
          parentId: first.receipt.assistant_message_id,
          parts: [{ type: 'text', text: 'Continue once the active reply has settled.' }],
        });
        expect(next.status).toBe(201);
      } else {
        // The first reply already terminalised: finish the attempt honestly so no
        // pending account state leaks into the next loop and try another conversation.
        await waitForReplyTerminal(page.request, serviceUrl, bearerHeaders(), first.receipt.reply_id, {
          timeout: AGENT_REPLY_WAIT_MS, description: 'the completed anchor reply',
        });
      }
    }
    expect(observedConflict, 'a second admission during one active reply must conflict with reply_active').toBe(true);
    expect(activeReplyId).toBeTruthy();

    // Receipts survive other branches/terminal outcomes within their conversation:
    // after a new accepted turn the original key still replays its original receipt.
    const originalAfterBranches = await postUserMessage(page.request, serviceUrl, bearerHeaders(), conversation, {
      idempotencyKey: requestKey, parentId: null, parts: [{ type: 'text', text }],
    });
    expect(originalAfterBranches.status).toBe(200);
    expect(originalAfterBranches.receipt.duplicate).toBe(true);
    expect(originalAfterBranches.receipt.reply_id).toBe(admitted.receipt.reply_id);
    productResult = 'passed';
  });
});

// ---------------------------------------------------------------------------------------------
// 5. Stop: terminal cancelled reply, immediate publication and explicit retry.
// ---------------------------------------------------------------------------------------------

test.describe('Checkpoint memory Stop and retry qualification @regression @full-stack', () => {
  useCheckpointChatAttempt();

  test('commits Stop as a terminal cancelled reply and retries it as an explicit new branch', async ({ page }) => {
    test.setTimeout(SCENE_MEMORY_TIMEOUT_MS);
    const serviceUrl = requireEnvironment('E2E_SERVICE_URL');

    // Stop succeeds only after the terminal reply and its visible pointer commit.
    // A2 accepts that the cancelled snapshot may preserve only the latest durably
    // checkpointed partial, and an uncheckpointed tail (including an entire first
    // response) may be lost. No partial-text completeness or new status is asserted.
    // An active reply is stopped immediately after admission; the loop retries a new
    // conversation if the first reply finished before Stop arrived.
    let stopped:
      | { conversationId: string; receipt: AdmissionReceipt; view: NonNullable<Awaited<ReturnType<typeof stopReply>>['view']> }
      | undefined;
    for (let attempt = 0; attempt < 4 && stopped === undefined; attempt += 1) {
      const conversationId = randomUUID();
      captureConversation(conversationId);
      const admitted = await postUserMessage(page.request, serviceUrl, bearerHeaders(), conversationId, {
        idempotencyKey: randomUUID(),
        parentId: null,
        parts: [{ type: 'text', text: 'Please plan several detailed evening outfits; take your time before answering.' }],
      });
      expect(admitted.status).toBe(201);
      const stoppedAnswer = await stopReply(page.request, serviceUrl, bearerHeaders(), admitted.receipt.reply_id);
      if (stoppedAnswer.status === 200 && stoppedAnswer.view !== undefined && stoppedAnswer.view.cancelled) {
        stopped = { conversationId, receipt: admitted.receipt, view: stoppedAnswer.view };
      } else if (stoppedAnswer.status === 503) {
        expect(stoppedAnswer.error, 'a Stop publish/CAS failure is the retryable 503').toBe('stop_failed_retryable');
        await waitForReplyTerminal(page.request, serviceUrl, bearerHeaders(), admitted.receipt.reply_id, {
          timeout: AGENT_REPLY_WAIT_MS, description: 'the reply whose Stop failed stays active until the sweeper deadline',
        });
      } else {
        await waitForReplyTerminal(page.request, serviceUrl, bearerHeaders(), admitted.receipt.reply_id, {
          timeout: AGENT_REPLY_WAIT_MS, description: 'an already-terminal reply before Stop',
        });
      }
    }
    expect(stopped, 'an in-flight reply can be stopped within the deployed convergence bound').toBeDefined();
    if (stopped === undefined) return;
    const conversationId = stopped.conversationId;
    const replyId = stopped.receipt.reply_id;
    const stoppedView = stopped.view;
    expect(stoppedView.status, 'a Stop that won the race records the terminal cancelled status').toBe('cancelled');
    expect(stoppedView.message.status).toBe('cancelled');
    expect(stoppedView.message.terminal_at, 'the cancelled reply is terminal with a timestamp').not.toBeNull();
    expect(stoppedView.reply_id).toBe(replyId);

    // The terminal cancelled reply is visible in accepted history immediately after Stop.
    const afterStop = await readThreadHistory(page.request, serviceUrl, bearerHeaders(), conversationId);
    const cancelled = afterStop.messages.find((message) => message.message_id === replyId);
    expect(cancelled?.status).toBe('cancelled');
    expect(cancelled?.terminal_at).not.toBeNull();

    // A second Stop is the actual terminal reply with cancelled false.
    const secondStop = await stopReply(page.request, serviceUrl, bearerHeaders(), replyId);
    expect(secondStop.status).toBe(200);
    expect(secondStop.view?.cancelled).toBe(false);
    expect(secondStop.view?.status).toBe('cancelled');

    // After the stop, a new request is a separate accepted continuation (new root from
    // the explicit baseline here; the cancelled assistant is not a valid parent).
    const newRoot = await postUserMessage(page.request, serviceUrl, bearerHeaders(), conversationId, {
      idempotencyKey: randomUUID(),
      parentId: null,
      parts: [{ type: 'text', text: 'A new root after the Stop: one short styling tip.' }],
    });
    expect(newRoot.status).toBe(201);
    const newRootReply = await waitForReplyTerminal(page.request, serviceUrl, bearerHeaders(), newRoot.receipt.reply_id, {
      timeout: AGENT_REPLY_WAIT_MS, description: 'the post-Stop new root must settle',
    });
    expect(newRootReply.message.status).toBe('complete');
    const afterNewRoot = await readThreadHistory(page.request, serviceUrl, bearerHeaders(), conversationId);
    expect(afterNewRoot.messages.find((message) => message.message_id === replyId), 'a late settle never overwrites the cancelled reply')
      .toEqual(cancelled);
    expect(afterNewRoot.defaultHeadId).toBe(newRoot.receipt.assistant_message_id);

    // Retry after the sole failed (cancelled) reply: Reload the original accepted user
    // message creates one explicit new assistant branch; the cancelled reply stays readable.
    const retried = await postReloadMessage(
      page.request, serviceUrl, bearerHeaders(), conversationId, stopped.receipt.user_message_id, randomUUID(),
    );
    expect(retried.status).toBe(201);
    expect(retried.receipt.user_message_id, 'the retry reuses the original user input once').toBe(stopped.receipt.user_message_id);
    expect(retried.receipt.assistant_message_id).not.toBe(replyId);
    const retriedReply = await waitForReplyTerminal(page.request, serviceUrl, bearerHeaders(), retried.receipt.reply_id, {
      timeout: AGENT_REPLY_WAIT_MS, description: 'the explicit retry of the stopped reply must settle',
    });
    expect(retriedReply.message.status).toBe('complete');
    const afterRetry = await readThreadHistory(page.request, serviceUrl, bearerHeaders(), conversationId);
    expect(afterRetry.messages.find((message) => message.message_id === replyId)).toEqual(cancelled);
    const siblings = afterRetry.messages.filter((message) => (
      message.role === 'assistant' && message.parent_id === stopped.receipt.user_message_id
    ));
    expect(siblings.map((message) => message.message_id).sort()).toEqual([replyId, retried.receipt.assistant_message_id].sort());
    expect(afterRetry.defaultHeadId).toBe(retried.receipt.assistant_message_id);
    productResult = 'passed';
  });
});

// ---------------------------------------------------------------------------------------------
// 6. Deletion: immediate flat tombstone on every path, cleanup receipt, D1 limits.
// ---------------------------------------------------------------------------------------------

test.describe('Checkpoint memory conversation deletion qualification @regression @full-stack', () => {
  useCheckpointChatAttempt();

  test('deletes a conversation to a flat tombstone on every path and lists its cleanup receipt', async ({ page }) => {
    test.setTimeout(SCENE_SHORT_TIMEOUT_MS);
    const serviceUrl = requireEnvironment('E2E_SERVICE_URL');
    const auth = requireAuthorization();
    const conversationId = randomUUID();
    const turn = await sendTurn(page, conversationId, 'Delete me after one short accepted reply, please.', null);
    const before = await readThreadHistory(page.request, serviceUrl, bearerHeaders(), conversationId);
    expect(before.messages).toHaveLength(2);

    const deleted = await deleteThread(page.request, serviceUrl, bearerHeaders(), conversationId);
    expect(deleted.status).toBe(200);
    const receipt = parseDeleteThreadAnswer(deleted.body, 'DELETE conversation');
    expect(receipt.thread_id).toBe(conversationId);
    expect(receipt.deleted).toBe(true);
    expect(receipt.outcome).toBe('deleted');
    expect(['pending_cleanup', 'failed', 'complete']).toContain(receipt.cleanup.state);

    const headers = { ...withAgentClientVersion({ Authorization: auth }), 'Content-Type': 'application/json' };
    const history = await page.request.get(
      agentURLOf(serviceUrl, `/threads/${conversationId}/history?limit=100`), { headers },
    );
    await expectFlatNotFound(history, 'history of a tombstoned conversation');

    // Every read/write/decision/branch path answers the same flat not-found.
    const probes: readonly [string, string, string | undefined][] = [
      ['GET', `/threads/${conversationId}`, undefined],
      ['PATCH', `/threads/${conversationId}`, JSON.stringify({ title: 'Renamed after delete', expected_title_version: 1 })],
      ['GET', `/threads/${conversationId}/history?limit=100`, undefined],
      ['POST', `/threads/${conversationId}/messages`, JSON.stringify({ parent_id: null, parts: [{ type: 'text', text: 'after delete' }] })],
      ['POST', `/threads/${conversationId}/messages/${turn.receipt.user_message_id}/edit`, JSON.stringify({ parts: [{ type: 'text', text: 'after delete' }] })],
      ['POST', `/threads/${conversationId}/messages/${turn.receipt.user_message_id}/reload`, undefined],
      ['GET', `/replies/${turn.receipt.reply_id}`, undefined],
      ['GET', `/replies/${turn.receipt.reply_id}/stream`, undefined],
      ['POST', `/replies/${turn.receipt.reply_id}/stop`, undefined],
      ['POST', `/threads/${conversationId}/actions/${randomUUID()}/deny`, undefined],
      ['POST', `/threads/${conversationId}/actions/${randomUUID()}/allow`, undefined],
      ['POST', `/threads/${conversationId}/actions/${randomUUID()}/unknown`, JSON.stringify({})],
      ['POST', `/threads/${conversationId}/actions/${randomUUID()}/submitted`, JSON.stringify({ effect_id: 'e' })],
    ];
    for (const [method, path, data] of probes) {
      const response = await page.request.fetch(agentURLOf(serviceUrl, path), {
        method,
        headers: { ...headers, ...(method === 'POST' ? { 'Idempotency-Key': randomUUID() } : {}) },
        ...(data === undefined ? {} : { data }),
        timeout: AGENT_READ_TIMEOUT_MS,
      });
      await expectFlatNotFound(response, `${method} ${path} after deletion`);
    }

    // Foreign/unknown/malformed handles are indistinguishable from the deleted one.
    for (const handle of [randomUUID(), 'not-a-uuid', '00000000-0000-4000-8000-000000000000']) {
      const response = await page.request.get(
        agentURLOf(serviceUrl, `/threads/${encodeURIComponent(handle)}/history?limit=100`), { headers },
      );
      await expectFlatNotFound(response, `unknown/malformed history handle ${JSON.stringify(handle)}`);
    }
    for (const handle of [randomUUID(), 'not-a-uuid']) {
      const response = await page.request.get(agentURLOf(serviceUrl, `/threads/${encodeURIComponent(handle)}`), { headers });
      await expectFlatNotFound(response, `unknown/malformed thread handle ${JSON.stringify(handle)}`);
    }
    const listed = await listChatThreads(page.request, serviceUrl, bearerHeaders());
    expect(listed.threads.some((thread) => thread.thread_id === conversationId), 'the deleted conversation leaves the owner list')
      .toBe(false);

    // The owner-scoped cleanup receipt is listed while unresolved, and retry is
    // answered for unresolved receipts only. Completion removes it without restoring chat.
    const deletions = await listDeletions(page.request, serviceUrl, bearerHeaders());
    const listedReceipt = deletions.deletions.find((entry) => entry.thread_id === conversationId);
    if (receipt.cleanup.state !== 'complete') {
      expect(listedReceipt, 'an unresolved deletion is listed for its owner').toBeDefined();
      const retry = await retryDeletion(page.request, serviceUrl, bearerHeaders(), conversationId);
      expect([200, 404], 'retry answers 200 for unresolved or 404 once cleanup completed').toContain(retry.status);
    }
    // The raw cleanup receipt carries no title or conversation content.
    const rawDeletions = await page.request.get(agentURLOf(serviceUrl, '/deletions?limit=100'), {
      headers: withAgentClientVersion({ Authorization: auth }),
    });
    expect(rawDeletions.status()).toBe(200);
    const rawDeletionBody = await rawDeletions.json() as { deletions?: Record<string, unknown>[] };
    expect(Array.isArray(rawDeletionBody.deletions)).toBe(true);
    for (const entry of rawDeletionBody.deletions ?? []) {
      expect(Object.keys(entry).sort()).toEqual(['cleanup', 'deleted_at', 'thread_id']);
    }

    // Deleting again is the same terminal outcome class and remains a flat tombstone.
    const again = await deleteThread(page.request, serviceUrl, bearerHeaders(), conversationId);
    expect(again.status).toBe(200);
    const againReceipt = parseDeleteThreadAnswer(again.body, 'DELETE conversation again');
    expect(againReceipt.thread_id).toBe(conversationId);
    expect(againReceipt.deleted).toBe(true);
    const historyAgain = await page.request.get(
      agentURLOf(serviceUrl, `/threads/${conversationId}/history?limit=100`), { headers },
    );
    await expectFlatNotFound(historyAgain, 'history after a repeated delete');
    productResult = 'passed';
  });
});

// ---------------------------------------------------------------------------------------------
// 7. Immutable action cards: Deny has no effect; concurrent Deny/Allow has one winner.
// ---------------------------------------------------------------------------------------------

test.describe('Checkpoint memory action Deny and concurrency qualification @regression @full-stack', () => {
  useCheckpointChatAttempt();

  test('denies an open try-on card without an effect and resolves concurrent Deny and Allow to one winner', async ({ page }) => {
    test.setTimeout(SCENE_ACTION_TIMEOUT_MS);
    const serviceUrl = requireEnvironment('E2E_SERVICE_URL');
    const headers = serviceHeaders();
    const serviceJson = serviceJsonFor(serviceUrl);

    const garment = await uploadTaggedGarment(page, serviceUrl, serviceJson, headers);
    captured.push({ kind: 'wardrobe_item', id: garment.id });
    const outfit = await saveOneOutfit(page, serviceUrl, garment);
    captured.push({ kind: 'outfit', id: outfit.id });

    const baselineCredits = await dailyCredits(page, serviceUrl, headers);
    const baselineGenerations = (await listGenerations(page, serviceUrl, headers)).total;

    const deniedConversation = randomUUID();
    const denied = await proposeTryOn(page, deniedConversation, outfit);
    const actionId = denied.part.action_id;

    // Deny: a guarded Agent transition, no model or Service call, terminal declined.
    const deniedReceipt = await denyAction(page.request, serviceUrl, bearerHeaders(), deniedConversation, actionId);
    expect(deniedReceipt.state).toBe('declined');
    expect(deniedReceipt.action_id).toBe(actionId);
    expect(await actionStateIn(page, serviceUrl, deniedConversation, actionId)).toBe('declined');
    const deniedHistory = await readThreadHistory(page.request, serviceUrl, bearerHeaders(), deniedConversation);
    expect(actionPartOf(deniedHistory, actionId)?.effect_id, 'a non-submitted (declined) VTO card exposes effect_id null').toBeNull();
    expect(actionPartOf(deniedHistory, actionId)?.preview, 'declined keeps the frozen preview snapshot').toEqual(denied.part.preview);
    expect(deniedHistory.viewCheckpointId).toBe(deniedReceipt.view_checkpoint_id);
    expect(deniedHistory.messages.find((message) => message.message_id === denied.receipt.assistant_message_id)?.status).toBe('complete');

    // Repeated same-decision replay is safe and returns the same receipt.
    const deniedAgain = await denyAction(page.request, serviceUrl, bearerHeaders(), deniedConversation, actionId);
    expect(deniedAgain).toEqual(deniedReceipt);

    // Terminal declined never reopens: allow and submitted are incompatible.
    for (const transition of ['allow', 'submitted'] as const) {
      const result = await postCardTransition(
        page.request, serviceUrl, bearerHeaders(), deniedConversation, actionId, transition,
        transition === 'submitted' ? { effect_id: 'not-accepted' } : undefined,
      );
      expect(result.status, `declined -> ${transition} is an action_conflict`).toBe(409);
      expect(result.error).toBe('action_conflict');
      expect(result.conflictState).toBe('declined');
    }
    expect(await dailyCredits(page, serviceUrl, headers), 'Deny never charges').toBe(baselineCredits);
    expect((await listGenerations(page, serviceUrl, headers)).total, 'Deny never creates a generation').toBe(baselineGenerations);
    expect(await actionStateIn(page, serviceUrl, deniedConversation, actionId)).toBe('declined');

    // Concurrent Deny/Allow on a fresh open card: exactly one guarded transition
    // commits; the loser gets 409 action_conflict naming the winner's state.
    const racingConversation = randomUUID();
    const racing = await proposeTryOn(page, racingConversation, outfit);
    const [denyOutcome, allowOutcome] = await Promise.all([
      postCardTransition(page.request, serviceUrl, bearerHeaders(), racingConversation, racing.part.action_id, 'deny'),
      postCardTransition(page.request, serviceUrl, bearerHeaders(), racingConversation, racing.part.action_id, 'allow'),
    ]);
    const outcomes = [denyOutcome, allowOutcome];
    const winners = outcomes.filter((outcome) => outcome.status === 200);
    const losers = outcomes.filter((outcome) => outcome.status === 409);
    expect(winners, 'exactly one concurrent card transition wins').toHaveLength(1);
    expect(losers, 'the losing concurrent card transition conflicts').toHaveLength(1);
    expect(losers[0].error).toBe('action_conflict');
    const winnerReceipt = parseCardActionReceipt(winners[0].body, 'winning concurrent card transition');
    expect(losers[0].conflictState).toBe(winnerReceipt.state);
    expect(['declined', 'allow_intent']).toContain(winnerReceipt.state);
    expect(await actionStateIn(page, serviceUrl, racingConversation, racing.part.action_id)).toBe(winnerReceipt.state);
    expect((await listGenerations(page, serviceUrl, headers)).total, 'a concurrent Allow without an accepted Service call creates no generation')
      .toBe(baselineGenerations);
    expect(await dailyCredits(page, serviceUrl, headers)).toBe(baselineCredits);

    // A historical-branch card is read-only: after editing that turn, the old accepted
    // branch remains visible but only the default branch's cards are actionable. The
    // freshly accepted continuation changes the default head, so a new action id is
    // needed to make a new decision; the old branch's card is not reachable by the new
    // default. The Agent answers 409/404 for a card that is not on the accepted
    // actionable branch (the dedicated branch-isolation proof stays in Agent integration).
    if (winnerReceipt.state === 'allow_intent') {
      const unknown = await markActionUnknown(page.request, serviceUrl, bearerHeaders(), racingConversation, racing.part.action_id, 'race_loser_was_allow');
      expect(unknown.state).toBe('unknown');
    }
    productResult = 'passed';
  });
});

// ---------------------------------------------------------------------------------------------
// 8. Allow: frozen direct Service request, unknown -> submitted, no auto-resend.
// ---------------------------------------------------------------------------------------------

test.describe('Checkpoint memory action Allow and Service effect qualification @regression @full-stack', () => {
  useCheckpointChatAttempt();

  test('allows through the frozen direct Service request, records unknown and submitted, and never resends on reload', async ({ page }) => {
    test.setTimeout(SCENE_ACTION_TIMEOUT_MS);
    const serviceUrl = requireEnvironment('E2E_SERVICE_URL');
    const headers = serviceHeaders();
    const serviceJson = serviceJsonFor(serviceUrl);

    const garment = await uploadTaggedGarment(page, serviceUrl, serviceJson, headers);
    captured.push({ kind: 'wardrobe_item', id: garment.id });
    const outfit = await saveOneOutfit(page, serviceUrl, garment);
    captured.push({ kind: 'outfit', id: outfit.id });

    const baselineCredits = await dailyCredits(page, serviceUrl, headers);
    const baselineGenerations = (await listGenerations(page, serviceUrl, headers)).total;

    const conversationId = randomUUID();
    const proposal = await proposeTryOn(page, conversationId, outfit);
    const actionId = proposal.part.action_id;

    // Allow first makes allow_intent durable and returns the frozen ordinary Service
    // request. The Agent stores no bearer and calls no Service endpoint itself.
    const allowed = await allowAction(page.request, serviceUrl, bearerHeaders(), conversationId, actionId);
    expect(allowed.state).toBe('allow_intent');
    expect(allowed.service_request.method).toBe('POST');
    expect(allowed.service_request.path).toBe('/vto/generations');
    const bodyKeys = Object.keys(allowed.service_request.body);
    expect(bodyKeys.length).toBeGreaterThan(0);
    expect(bodyKeys.every((key) => key === 'outfit_id' || key === 'wearable_item_ids'), 'the frozen body is the exact validated selector').toBe(true);
    const frozenKey = Object.entries(allowed.service_request.headers)
      .find(([name]) => name.toLowerCase() === 'idempotency-key')?.[1];
    expect(frozenKey, 'the frozen request carries an ordinary Service Idempotency-Key').toBeTruthy();
    expect(frozenKey?.startsWith('chat-action:v1:'), 'there is no dedicated chat-action key namespace').toBe(false);
    expect(await actionStateIn(page, serviceUrl, conversationId, actionId)).toBe('allow_intent');
    expect(
      actionPartOf(await readThreadHistory(page.request, serviceUrl, bearerHeaders(), conversationId), actionId)?.effect_id,
      'an allow_intent VTO card exposes effect_id null',
    ).toBeNull();
    expect((await listGenerations(page, serviceUrl, headers)).total, 'Allow alone dispatches no Service effect').toBe(baselineGenerations);
    expect(await dailyCredits(page, serviceUrl, headers)).toBe(baselineCredits);

    // Allow on allow_intent is an idempotent read: the identical frozen request.
    const allowedAgain = await allowAction(page.request, serviceUrl, bearerHeaders(), conversationId, actionId);
    expect(allowedAgain.state).toBe('allow_intent');
    expect(allowedAgain.service_request).toEqual(allowed.service_request);
    expect(allowedAgain.disclosed_cost).toEqual(allowed.disclosed_cost);

    // Lost response: the card stays unresolved (unknown) and reloads/branches never resend.
    const unknown = await markActionUnknown(
      page.request, serviceUrl, bearerHeaders(), conversationId, actionId, 'service_response_lost',
    );
    expect(unknown.state).toBe('unknown');
    expect(await actionStateIn(page, serviceUrl, conversationId, actionId)).toBe('unknown');
    expect(
      actionPartOf(await readThreadHistory(page.request, serviceUrl, bearerHeaders(), conversationId), actionId)?.effect_id,
      'an unknown VTO card exposes effect_id null',
    ).toBeNull();
    expect((await listGenerations(page, serviceUrl, headers)).total).toBe(baselineGenerations);
    expect(await dailyCredits(page, serviceUrl, headers)).toBe(baselineCredits);

    // A reload and an explicit Allow retry return the same frozen request without state
    // change and without dispatching it automatically.
    const afterReload = await readThreadHistory(page.request, serviceUrl, bearerHeaders(), conversationId);
    expect(actionPartOf(afterReload, actionId)?.state).toBe('unknown');
    expect(actionPartOf(afterReload, actionId)?.preview, 'reloading an unknown card keeps the frozen preview').toEqual(proposal.part.preview);
    const allowFromUnknown = await allowAction(page.request, serviceUrl, bearerHeaders(), conversationId, actionId);
    expect(allowFromUnknown.state, 'an allow retry on unknown is an idempotent read of the frozen request').toBe('unknown');
    expect(allowFromUnknown.service_request).toEqual(allowed.service_request);
    expect((await listGenerations(page, serviceUrl, headers)).total, 'reload/branch/reconnect never auto-resend').toBe(baselineGenerations);

    // The E2E executes the frozen direct Service request with the attempt's owner
    // bearer (API-level Allow; the real Client Allow click is a separate candidate
    // scenario) and the frozen body + ordinary Service key.
    const executed = await executeFrozenServiceRequest(page.request, serviceUrl, requireAuthorization(), allowed.service_request);
    expect(executed.status(), 'the existing Service endpoint accepts the frozen try-on request').toBe(202);
    const executedBody = await executed.json() as { generation_id?: unknown; outfit_id?: unknown };
    expect(typeof executedBody.generation_id).toBe('string');
    const generationId = executedBody.generation_id as string;
    expect(executedBody.outfit_id).toBe(outfit.id);
    captured.push({ kind: 'outfit_generation', id: generationId });

    // It is explicitly in flight right after acceptance, so the later active-Stop
    // step observes a Pending/Processing effect across Stop (never a completed one).
    const generationNow = await getGeneration(page, serviceUrl, headers, generationId);
    expect(['Pending', 'Processing'], 'the accepted generation is in flight after the direct Service call')
      .toContain(generationNow.status);

    // While Pending/Processing the existing DELETE stays terminal-only (409). The
    // retired `/chat/actions/**` caller paths answer 404 at the deployed edge; the
    // Service's own route removal is Service/Infra-owned evidence, not claimed here.
    const refusedDelete = await page.request.delete(`${serviceUrl}/vto/generations/${generationId}`, { headers });
    expect(refusedDelete.status(), 'DELETE /vto/generations refuses a Pending/Processing generation').toBe(409);
    for (const retired of [
      `${serviceUrl}/chat/actions/${actionId}/cancel`,
      `${serviceUrl}/chat/actions/${actionId}/decision`,
      `${serviceUrl}/chat/actions/${actionId}`,
    ]) {
      const response = await page.request.fetch(retired, {
        method: retired.endsWith(`/${actionId}`) ? 'GET' : 'POST',
        headers: { ...headers, 'Content-Type': 'application/json', [CLIENT_VERSION_HEADER]: String(CHAT_CLIENT_FLOOR) },
        data: retired.endsWith(`/${actionId}`) ? undefined : '{}',
        timeout: AGENT_READ_TIMEOUT_MS,
      });
      expect(response.status(), `no post-Allow cancel/status caller path exists at the deployed edge: ${retired}`).toBe(404);
    }

    // Verified owner-bound acceptance records submitted with the effect id. This
    // happens while the Allow card is still on the default branch: a new root or a
    // fresh reply would change default_head and make the old card historical/read-only.
    const submitted = await markActionSubmitted(
      page.request, serviceUrl, bearerHeaders(), conversationId, actionId, generationId,
    );
    expect(submitted.state).toBe('submitted');
    expect(submitted.effect_id).toBe(generationId);
    expect(await actionStateIn(page, serviceUrl, conversationId, actionId)).toBe('submitted');
    const submittedHistory = await readThreadHistory(page.request, serviceUrl, bearerHeaders(), conversationId);
    const submittedPart = actionPartOf(submittedHistory, actionId);
    expect(submittedPart?.state).toBe('submitted');
    expect(submittedPart?.effect_id, 'the submitted VTO action exposes its typed accepted generation id').toBe(generationId);
    expect(submittedPart?.preview, 'submitted keeps the same preview snapshot').toEqual(proposal.part.preview);

    // submitted is terminal: allow/deny never reopen it (the card is still the default branch).
    const allowAfterSubmit = await postCardTransition(page.request, serviceUrl, bearerHeaders(), conversationId, actionId, 'allow');
    expect(allowAfterSubmit.status).toBe(409);
    expect(allowAfterSubmit.error).toBe('action_conflict');
    expect(allowAfterSubmit.conflictState).toBe('submitted');
    const denyAfterSubmit = await postCardTransition(page.request, serviceUrl, bearerHeaders(), conversationId, actionId, 'deny');
    expect(denyAfterSubmit.status).toBe(409);

    // A reply Stop while a fresh reply is in flight does not cancel the accepted
    // effect. The Allow reply itself is already terminal; the fresh root reply is
    // stopped while active, and the Pending/Processing generation still completes.
    let stoppedActiveReply = false;
    for (let attempt = 0; attempt < 4 && !stoppedActiveReply; attempt += 1) {
      const inFlightAtStop = await getGeneration(page, serviceUrl, headers, generationId);
      expect(['Pending', 'Processing'], 'the accepted generation is still in flight at the active Stop attempt')
        .toContain(inFlightAtStop.status);
      const afterAllowRoot = await postUserMessage(page.request, serviceUrl, bearerHeaders(), conversationId, {
        idempotencyKey: randomUUID(),
        parentId: null,
        parts: [{ type: 'text', text: 'Please plan several detailed evening outfits; take your time before answering.' }],
      });
      expect(afterAllowRoot.status).toBe(201);
      const stopped = await stopReply(page.request, serviceUrl, bearerHeaders(), afterAllowRoot.receipt.reply_id);
      if (stopped.status === 200 && stopped.view?.cancelled === true) {
        stoppedActiveReply = true;
        expect(stopped.view.status).toBe('cancelled');
      } else {
        // The reply terminalised before Stop arrived: finish it honestly and try
        // another fresh root so the active-reply Stop is actually observed.
        await waitForReplyTerminal(page.request, serviceUrl, bearerHeaders(), afterAllowRoot.receipt.reply_id, {
          timeout: AGENT_REPLY_WAIT_MS, description: 'the reply that finished before Stop arrived',
        });
      }
    }
    expect(stoppedActiveReply, 'an active reply was stopped while the accepted effect was in progress').toBe(true);
    const generationAfterStop = await getGeneration(page, serviceUrl, headers, generationId);
    expect(generationAfterStop.generation_id, 'the accepted generation is still present after the active-reply Stop').toBe(generationId);
    expect(['Pending', 'Processing', 'Complete', 'Failed'], 'the post-Stop generation read is a known Service outcome')
      .toContain(generationAfterStop.status);

    // The real worker completes the effect exactly once; one credit is spent and stands.
    await expect.poll(async () => {
      const listed = await listGenerations(page, serviceUrl, headers);
      const generation = listed.generations.find((candidate) => candidate.id === generationId);
      return generation === undefined ? 'missing' : (generation.status === 'Complete' || generation.status === 'Failed' ? 'terminal' : generation.status);
    }, { timeout: AGENT_WORKER_WAIT_MS, intervals: [1_000, 2_000, 5_000] }).toBe('terminal');
    const finalGeneration = await getGeneration(page, serviceUrl, headers, generationId);
    expect(finalGeneration.status, 'the accepted VTO succeeds and the success stands').toBe('Complete');
    expect((await listGenerations(page, serviceUrl, headers)).total).toBe(baselineGenerations + 1);
    expect(await dailyCredits(page, serviceUrl, headers), 'exactly one credit is spent').toBe(baselineCredits - 1);

    // Within Service's ordinary seven-day idempotency window the frozen key+body is a
    // Service replay, not a second effect. (After expiry or record cleanup an old
    // replay may be treated as new and charge again; that accepted limit is stated in
    // the contract/UI and pinned by scripts/checkpoint-memory-contract.test.mjs.)
    const replayed = await executeFrozenServiceRequest(page.request, serviceUrl, requireAuthorization(), allowed.service_request);
    expect(replayed.status()).toBe(202);
    const replayedBody = await replayed.json() as { generation_id?: unknown };
    expect(replayedBody.generation_id, 'the ordinary Service idempotency receipt replays the same generation').toBe(generationId);
    expect((await listGenerations(page, serviceUrl, headers)).total).toBe(baselineGenerations + 1);
    expect(await dailyCredits(page, serviceUrl, headers)).toBe(baselineCredits - 1);

    // Service effects survive conversation deletion while the chat is a flat tombstone.
    const deleted = await deleteThread(page.request, serviceUrl, bearerHeaders(), conversationId);
    expect(deleted.status).toBe(200);
    const historyAfterDelete = await page.request.get(
      agentURLOf(serviceUrl, `/threads/${conversationId}/history?limit=100`),
      { headers: { Authorization: requireAuthorization(), [CLIENT_VERSION_HEADER]: String(CHAT_CLIENT_FLOOR) } },
    );
    await expectFlatNotFound(historyAfterDelete, 'deleted conversation after an accepted effect');
    expect((await getGeneration(page, serviceUrl, headers, generationId)).status).toBe('Complete');
    expect((await listGenerations(page, serviceUrl, headers)).total).toBe(baselineGenerations + 1);
    expect(await dailyCredits(page, serviceUrl, headers), 'the completed effect and its charge survive chat deletion')
      .toBe(baselineCredits - 1);
    productResult = 'passed';
  });
});

// ---------------------------------------------------------------------------------------------
// 9. Client runtime: real composer, accepted history restore, document reload, phone viewport.
// ---------------------------------------------------------------------------------------------

test.describe('Checkpoint memory Client runtime qualification @regression @full-stack', () => {
  useCheckpointChatAttempt();

  test('renders an accepted reply in the Stylist layer, restores it after reload and fits the phone viewport', async ({ page }) => {
    test.setTimeout(SCENE_UI_TIMEOUT_MS);
    const serviceUrl = requireEnvironment('E2E_SERVICE_URL');
    const agentOrigin = agentOriginOf(serviceUrl);
    const prompt = 'Reply with one short sentence about caring for a linen shirt.';

    await openStylist(page);
    const sent = await sendBrowserMessage(page, agentOrigin, prompt, 'the first accepted Client turn');
    expect(sent.receipt.duplicate).toBe(false);
    expect(sent.parentId, 'a fresh conversation composer turn is a root with no client-chosen checkpoint').toBeNull();
    expect(sent.parts.some((part) => part.type === 'text' && part.text.includes('linen shirt'))).toBe(true);

    const reply = await waitForReplyTerminal(page.request, serviceUrl, bearerHeaders(), sent.receipt.reply_id, {
      timeout: AGENT_REPLY_WAIT_MS, description: 'the Client-admitted reply must settle',
    });
    expect(reply.message.status).toBe('complete');
    const assistantText = messageTextOf(reply.message);
    expect(assistantText.length, 'the accepted assistant reply carries visible text').toBeGreaterThan(0);

    // The terminal stream is the committed snapshot then the terminal done; it has no
    // event id, no [DONE] sentinel and no replay authority.
    const terminal = await streamReply(page.request, serviceUrl, bearerHeaders(), sent.receipt.reply_id);
    expect(terminal.events[0]?.event, 'the reply stream starts from the committed snapshot').toBe('snapshot');
    const terminalEvent = terminal.events[terminal.events.length - 1];
    expect(terminalEvent?.event).toBe('done');
    expect(terminalEvent?.event === 'done' ? terminalEvent.terminal : false).toBe(true);
    const historyBeforeReload = await readThreadHistory(page.request, serviceUrl, bearerHeaders(), sent.receipt.conversation_id);
    expect(historyBeforeReload.messages).toHaveLength(2);
    expect(historyBeforeReload.viewCheckpointId).toBeTruthy();

    // Reload the Workbench document and re-summon: the Client re-reads the accepted
    // history and paints the same messages; no second admission or model turn appears.
    const admissionCount = { posts: 0 };
    page.on('request', (request) => {
      if (request.method() === 'POST' && /^\/chat\/threads\/[^/]+\/messages$/.test(new URL(request.url()).pathname)) {
        admissionCount.posts += 1;
      }
    });
    await reloadAndOpenStylist(page);
    await expect(stylistLayer(page)).toContainText(prompt, { timeout: AGENT_CARD_WAIT_MS });
    await expect(stylistLayer(page)).toContainText(assistantText.slice(0, Math.min(80, assistantText.length)), { timeout: AGENT_CARD_WAIT_MS });
    await page.waitForTimeout(1_000);
    expect(admissionCount.posts, 'reload re-reads accepted history and never sends a second admission').toBe(0);
    const historyAfterReload = await readThreadHistory(page.request, serviceUrl, bearerHeaders(), sent.receipt.conversation_id);
    expect(historyAfterReload.viewCheckpointId).toBe(historyBeforeReload.viewCheckpointId);
    expect(historyAfterReload.messages, 'reload paints the identical accepted visible messages').toEqual(historyBeforeReload.messages);

    // A narrow phone-size viewport still renders the accepted conversation without
    // losing the visible user and assistant text. (Packaged desktop and phone WebView
    // builds stay Client-owned; this is the deployed web runtime both load.)
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await expect(stylistLayer(page)).toBeHidden({ timeout: AGENT_CARD_WAIT_MS });
    await openStylist(page);
    await expect(stylistLayer(page)).toContainText(prompt, { timeout: AGENT_CARD_WAIT_MS });
    await expect(stylistLayer(page)).toContainText(assistantText.slice(0, Math.min(80, assistantText.length)), { timeout: AGENT_CARD_WAIT_MS });
    const historyAtPhone = await readThreadHistory(page.request, serviceUrl, bearerHeaders(), sent.receipt.conversation_id);
    expect(historyAtPhone.messages).toEqual(historyBeforeReload.messages);
    expect(historyAtPhone.viewCheckpointId).toBe(historyBeforeReload.viewCheckpointId);
    productResult = 'passed';
  });
});

// ---------------------------------------------------------------------------------------------
// 10. Client runtime Allow: the rendered card records allow_intent on the Agent and then
//     sends the frozen direct Service request with the Client's current in-memory bearer.
// ---------------------------------------------------------------------------------------------

test.describe('Checkpoint memory Client Allow qualification @regression @full-stack', () => {
  useCheckpointChatAttempt();

  test('clicks the rendered Allow card, sends the frozen direct Service request with the current bearer and never resends on reload', async ({ page }) => {
    test.setTimeout(SCENE_ACTION_TIMEOUT_MS);
    const serviceUrl = requireEnvironment('E2E_SERVICE_URL');
    const agentOrigin = agentOriginOf(serviceUrl);
    const serviceOrigin = serviceOriginOf(serviceUrl);
    const headers = serviceHeaders();
    const serviceJson = serviceJsonFor(serviceUrl);

    const garment = await uploadTaggedGarment(page, serviceUrl, serviceJson, headers);
    captured.push({ kind: 'wardrobe_item', id: garment.id });
    const outfit = await saveOneOutfit(page, serviceUrl, garment);
    captured.push({ kind: 'outfit', id: outfit.id });
    const baselineCredits = await dailyCredits(page, serviceUrl, headers);
    const baselineGenerations = (await listGenerations(page, serviceUrl, headers)).total;

    // Count the page's own direct Service Allow POSTs (not page.request helpers): a
    // reload or reconnect after Allow must never send a second direct Service request.
    let serviceAllowPosts = 0;
    page.on('request', (request) => {
      if (request.method() !== 'POST') return;
      const url = new URL(request.url());
      if (url.origin === serviceOrigin && url.pathname === '/vto/generations') serviceAllowPosts += 1;
    });
    // Count the page's own read-time VTO outcome GETs (the approved §6.1
    // projection): mount/reload/focus reads of the existing owner-scoped route.
    const outcomeReadPaths: string[] = [];
    page.on('request', (request) => {
      if (request.method() !== 'GET') return;
      const url = new URL(request.url());
      if (url.origin === serviceOrigin && url.pathname.startsWith('/vto/generations/')) {
        outcomeReadPaths.push(url.pathname);
      }
    });

    await openStylist(page);
    const sent = await sendBrowserMessage(
      page, agentOrigin, tryOnOutfitSentence(outfit), 'the try-on turn through the real composer',
    );
    const conversationId = sent.receipt.conversation_id;
    const reply = await waitForReplyTerminal(page.request, serviceUrl, bearerHeaders(), sent.receipt.reply_id, {
      timeout: AGENT_REPLY_WAIT_MS,
      description: 'the Client-admitted try-on reply must settle',
    });
    expect(reply.message.status).toBe('complete');
    const found = await waitForActionPart(
      page.request, serviceUrl, bearerHeaders(), conversationId, sent.receipt.assistant_message_id,
      { timeout: AGENT_REPLY_WAIT_MS, description: 'the accepted try-on reply must commit an action card' },
    );
    const actionId = found.part.action_id;
    expect(found.part.state).toBe('open');
    expect(found.part.effect_id, 'the open VTO card exposes effect_id null').toBeNull();
    expectAcceptedOutfitPreview(found.part, outfit);

    // Reload so the rendered card comes from the committed accepted history, not a stream.
    await reloadAndOpenStylist(page);
    const card = page.locator(`[data-slot="stylist-action-card"][data-action-id="${actionId}"]`);
    await expect(card, 'the accepted action card renders for the exact action id').toBeVisible({ timeout: AGENT_CARD_WAIT_MS });
    await expect(card).toHaveAttribute('data-action-state', 'open');
    // The card states the accepted ordinary seven-day limit and the no-cancel note.
    await expect(card).toContainText('7-day window');
    await expect(card).toContainText('may be treated as a new request and charged again');
    await expect(card).toContainText('Stopping the chat reply does not cancel this request');

    const allowResponseWait = page.waitForResponse((response) => {
      if (response.request().method() !== 'POST') return false;
      const url = new URL(response.url());
      return url.origin === agentOrigin
        && url.pathname === `/chat/threads/${conversationId}/actions/${actionId}/allow`;
    }, { timeout: AGENT_CARD_WAIT_MS });
    const serviceResponseWait = page.waitForResponse((response) => {
      if (response.request().method() !== 'POST') return false;
      const url = new URL(response.url());
      return url.origin === serviceOrigin && url.pathname === '/vto/generations';
    }, { timeout: AGENT_CARD_WAIT_MS });

    await card.getByRole('button', { name: 'Allow', exact: true }).click();
    const allowResponse = await allowResponseWait;
    expect(allowResponse.status(), 'the rendered Allow records allow_intent on the Agent').toBe(200);
    const allowReceipt = parseAllowCardReceipt(await allowResponse.json(), 'the browser Allow receipt');
    expect(allowReceipt.action_id).toBe(actionId);
    expect(allowReceipt.conversation_id).toBe(conversationId);
    expect(allowReceipt.state).toBe('allow_intent');
    expect(allowReceipt.service_request.path).toBe('/vto/generations');
    // Capture the browser's CURRENT session bearer from its own Allow request
    // (not the login-time token, which may have refreshed).
    const browserBearer = allowResponse.request().headers().authorization;
    expect(browserBearer, 'the browser Allow request carries its current in-memory owner bearer').toBeTruthy();

    const serviceResponse = await serviceResponseWait;
    expect(serviceResponse.status(), 'the Client calls the existing Service endpoint directly').toBe(202);
    const serviceRequest = serviceResponse.request();
    const serviceUrlPath = new URL(serviceRequest.url()).pathname;
    expect(serviceUrlPath, 'the browser Service request uses the frozen path').toBe(allowReceipt.service_request.path);
    expect(serviceRequest.postDataJSON(), 'the browser Service request sends the exact frozen body')
      .toEqual(allowReceipt.service_request.body);
    const sentHeaders = serviceRequest.headers();
    const frozenHeaderMap = Object.fromEntries(
      Object.entries(allowReceipt.service_request.headers).map(([name, value]) => [name.toLowerCase(), value]),
    );
    expect(sentHeaders['idempotency-key'], 'the browser sends the frozen ordinary Service Idempotency-Key')
      .toBe(frozenHeaderMap['idempotency-key']);
    expect(sentHeaders.authorization, 'the browser sends the same current in-memory owner bearer on its direct Service call as on its Agent Allow request')
      .toBe(browserBearer);

    const serviceBody = await serviceResponse.json() as { generation_id?: unknown; outfit_id?: unknown };
    expect(typeof serviceBody.generation_id).toBe('string');
    const generationId = serviceBody.generation_id as string;
    expect(serviceBody.outfit_id).toBe(outfit.id);
    captured.push({ kind: 'outfit_generation', id: generationId });
    expect(serviceAllowPosts, 'exactly one direct Service Allow request left the page').toBe(1);

    // The Agent verifies the owner-bound Service acceptance and records submitted.
    await expect.poll(
      async () => await actionStateIn(page, serviceUrl, conversationId, actionId),
      { timeout: AGENT_CARD_WAIT_MS, intervals: [500, 1_000, 2_000, 5_000] },
    ).toBe('submitted');
    await expect(card).toHaveAttribute('data-action-state', 'submitted', { timeout: AGENT_CARD_WAIT_MS });
    const submittedHistory = await readThreadHistory(page.request, serviceUrl, bearerHeaders(), conversationId);
    const submittedPart = actionPartOf(submittedHistory, actionId);
    expect(submittedPart?.state).toBe('submitted');
    expect(submittedPart?.effect_id, 'the submitted Client Allow card history exposes its typed generation effect_id')
      .toBe(generationId);
    expect(submittedPart?.preview, 'submitted Client Allow history keeps the frozen preview snapshot')
      .toEqual(found.part.preview);

    // ---- Approved VTO outcome-projection amendment (contract §6.1/§9.1). The
    // immutable submitted card reads the existing owner-scoped generation GET and
    // projects the current Service outcome inside the SAME existing card. ----
    const outcomeReadPath = `/vto/generations/${generationId}`;
    const outcomeReadCount = () => outcomeReadPaths.filter((path) => path === outcomeReadPath).length;

    await expect.poll(async () => {
      const listed = await listGenerations(page, serviceUrl, headers);
      const generation = listed.generations.find((candidate) => candidate.id === generationId);
      return generation === undefined ? 'missing' : (generation.status === 'Complete' || generation.status === 'Failed' ? 'terminal' : generation.status);
    }, { timeout: AGENT_WORKER_WAIT_MS, intervals: [1_000, 2_000, 5_000] }).toBe('terminal');
    const finalGeneration = await getGeneration(page, serviceUrl, headers, generationId);
    expect(finalGeneration.status).toBe('Complete');
    expect((await listGenerations(page, serviceUrl, headers)).total).toBe(baselineGenerations + 1);
    expect(await dailyCredits(page, serviceUrl, headers), 'the Allow click charged exactly one credit').toBe(baselineCredits - 1);

    const outcome = card.locator('[data-slot="stylist-vto-outcome"]');
    const resultImage = card.locator('[data-slot="stylist-vto-result-image"]');
    const expectResultImageLoaded = async (): Promise<void> => {
      await expect(resultImage).toBeVisible();
      await expect.poll(async () => await resultImage.evaluate((node) => {
        const image = node as HTMLImageElement;
        return image.complete && image.naturalWidth > 0;
      }), { timeout: AGENT_CARD_WAIT_MS, intervals: [200, 500, 1_000] }).toBe(true);
    };
    await expect(outcome, 'the submitted VTO card carries the read-time outcome projection').toBeVisible({ timeout: AGENT_CARD_WAIT_MS });
    await expect(outcome).toHaveAttribute('data-phase', 'complete', { timeout: AGENT_WORKER_WAIT_MS });
    await expectResultImageLoaded();
    expect(outcomeReadCount(), 'the Client read the existing owner-scoped generation GET').toBeGreaterThan(0);

    const outcomeResponse = await page.request.get(`${serviceUrl}/vto/generations/${generationId}`, { headers });
    expect(outcomeResponse.status()).toBe(200);
    const outcomeRead = parseVtoOutcomeRead(await outcomeResponse.json(), 'the existing VTO generation GET');
    expect(outcomeRead.status).toBe('Complete');
    // Service enqueues the display derivative asynchronously in the same transaction
    // that makes the generation Complete. The Client stops polling at Complete, so
    // the src it painted may be the original fallback even if this later oracle GET
    // now includes display. Admit any fresh signed display/original/url rendition for
    // this same imageId; never compare signed query strings across independent GETs.
    expect(
      vtoOutcomeResultRenditionCandidates(outcomeRead).length,
      'the later owner-scoped Service GET exposes at least one permitted signed result rendition',
    ).toBeGreaterThan(0);
    const renderedSrc = await resultImage.getAttribute('src');
    const renderedImageId = await resultImage.getAttribute('data-image-id');
    expect(renderedSrc, 'the result image is painted from a signed URL inside the same card').toBeTruthy();
    expect(outcomeRead.imageId, 'Complete names its stable result image id').not.toBeNull();
    expect(renderedImageId, 'the painted result image carries its stable data-image-id').toBe(outcomeRead.imageId);
    expect(outcomeRead.imageId).toBe(finalGeneration.imageId);
    const matchedRendition = matchVtoResultRendition(outcomeRead, renderedSrc, renderedImageId);
    expect(
      matchedRendition,
      'the painted result src is a signed https URL whose origin/pathname is an oracle-permitted rendition (display, original or url fallback) for this same imageId',
    ).not.toBeNull();
    expect(await card.innerText(), 'the completed card shows no refund badge or claim').not.toMatch(/\brefund/i);

    // Oracle: no new assistant message, checkpoint publication or model run. The
    // accepted history and pointer are exactly the submitted snapshot.
    const afterOutcome = await readThreadHistory(page.request, serviceUrl, bearerHeaders(), conversationId);
    expect(afterOutcome.messages, 'the outcome projection creates no new assistant message').toEqual(submittedHistory.messages);
    expect(afterOutcome.viewCheckpointId, 'the outcome projection publishes no checkpoint').toBe(submittedHistory.viewCheckpointId);
    expect(actionPartOf(afterOutcome, actionId)?.state).toBe('submitted');
    expect(actionPartOf(afterOutcome, actionId)?.effect_id).toBe(generationId);
    expect(actionPartOf(afterOutcome, actionId)?.preview, 'outcome reads never mutate the frozen preview').toEqual(found.part.preview);
    await expect(card).toHaveAttribute('data-action-state', 'submitted');

    // A reload re-reads the current accepted card and the current Service outcome
    // from the existing GET; it never re-sends Allow or creates a new message/charge.
    const readsBeforeReload = outcomeReadCount();
    await reloadAndOpenStylist(page);
    await expect(card).toHaveAttribute('data-action-state', 'submitted', { timeout: AGENT_CARD_WAIT_MS });
    await expect(card).toContainText('Stopping the chat reply does not cancel this request');
    await expect(outcome).toHaveAttribute('data-phase', 'complete', { timeout: AGENT_CARD_WAIT_MS });
    await expectResultImageLoaded();
    await expect.poll(outcomeReadCount, { timeout: AGENT_CARD_WAIT_MS, intervals: [200, 500, 1_000] })
      .toBeGreaterThan(readsBeforeReload);
    await page.waitForTimeout(1_000);
    expect(serviceAllowPosts, 'reload/reconnect never resends the accepted direct Service request').toBe(1);
    expect(await dailyCredits(page, serviceUrl, headers), 'no second charge on reload').toBe(baselineCredits - 1);
    expect((await listGenerations(page, serviceUrl, headers)).total, 'no second generation on reload').toBe(baselineGenerations + 1);
    const afterOutcomeReload = await readThreadHistory(page.request, serviceUrl, bearerHeaders(), conversationId);
    expect(afterOutcomeReload.messages).toEqual(submittedHistory.messages);
    expect(afterOutcomeReload.viewCheckpointId).toBe(submittedHistory.viewCheckpointId);

    // Focus/reconnect resumes the existing owner-scoped read from current Service
    // state (same effect; no Allow POST and no Agent message).
    const readsBeforeFocus = outcomeReadCount();
    await page.evaluate(() => { window.dispatchEvent(new Event('focus')); });
    await expect.poll(outcomeReadCount, { timeout: AGENT_CARD_WAIT_MS, intervals: [200, 500, 1_000] })
      .toBeGreaterThan(readsBeforeFocus);
    expect(serviceAllowPosts, 'focus re-reads the outcome only, never posts Allow again').toBe(1);
    productResult = 'passed';
  });
});

// ---------------------------------------------------------------------------------------------
// 11. #563 garment preview: real UI/DOM, frozen order, images, lifecycle, a11y,
//     responsive layout, reload/new page/new device and signed-URL persistence.
//     Candidate-only; these scenarios execute only on the authorized full E2E.
// ---------------------------------------------------------------------------------------------

test.describe('Checkpoint memory garment preview qualification @regression @full-stack', () => {
  useCheckpointChatAttempt();

  test('shows real outfit and garment-list previews and collapses them only after the loaded result', async ({ page, browser, workerAccount }) => {
    test.setTimeout(SCENE_PREVIEW_TIMEOUT_MS);
    const serviceUrl = requireEnvironment('E2E_SERVICE_URL');
    const agentOrigin = agentOriginOf(serviceUrl);
    const serviceOrigin = serviceOriginOf(serviceUrl);
    const headers = serviceHeaders();
    const serviceJson = serviceJsonFor(serviceUrl);

    const garmentNames = [
      'Navy linen jacket',
      'Ivory cotton shirt',
      'Olive pleated trousers',
      'Camel wool coat',
      'Long sleeve charcoal merino turtleneck with a deliberately long descriptive garment name that wraps cleanly without overflowing the phone preview',
    ];
    const garments: TaggedGarment[] = [];
    for (const name of garmentNames) {
      let garment = await uploadTaggedGarment(page, serviceUrl, serviceJson, headers);
      captured.push({ kind: 'wardrobe_item', id: garment.id });
      garment = await renameTaggedGarment(page, serviceUrl, garment, name);
      garments.push(garment);
    }
    expect(new Set(garments.map((garment) => garment.imageId)).size, 'five garments have five real uploaded images').toBe(5);
    const garmentById = new Map(garments.map((garment) => [garment.id, garment]));

    const outfit = await saveOutfit(page, serviceUrl, garments);
    captured.push({ kind: 'outfit', id: outfit.id });
    const requestedList = [garments[3], garments[0], garments[4], garments[1], garments[2]];
    const baselineCredits = await dailyCredits(page, serviceUrl, headers);
    const baselineGenerations = (await listGenerations(page, serviceUrl, headers)).total;
    const previewRequests = trackBrowserImageUrlRequests(page);

    await openStylist(page);
    const outfitProposal = await proposeTryOnInBrowser(
      page, tryOnOutfitSentence(outfit), 'the real outfit preview proposal',
    );
    const outfitPart = outfitProposal.part;
    expectAcceptedOutfitPreview(outfitPart, outfit);
    const outfitPreview = outfitPart.preview;
    if (outfitPreview === undefined) throw new Error('The real outfit proposal carries no accepted preview');
    expect(
      outfitPreview.items.map((item) => ({ item_id: item.item_id, image_id: item.image_id })),
      'outfit preview uses real response member order and each primary-else-first uploaded image',
    ).toEqual(outfit.wearableItems.map((member) => {
      const garment = garmentById.get(member.id);
      if (garment === undefined) throw new Error(`Outfit member ${member.id} is not one of the uploaded garments`);
      return { item_id: garment.id, image_id: garment.imageId };
    }));
    const outfitActionId = outfitPart.action_id;
    const conversationId = outfitProposal.receipt.conversation_id;
    const outfitCard = previewActionCard(page, outfitActionId);
    const outfitRenditionPaths = await ownerImageRenditionPathnames(
      page, serviceUrl, outfitPreview.items.map((item) => item.image_id),
    );
    const outfitImageIds = [...new Set(outfitPreview.items.map((item) => item.image_id))];
    expect(outfitImageIds, 'the outfit preview has five distinct real uploaded images').toHaveLength(5);

    await expectPreviewMobileAndDesktop(
      page, outfitCard, outfitPart, outfitRenditionPaths, previewRequests, PREVIEW_VIEWPORTS,
    );
    await page.setViewportSize({ width: 1024, height: 768 });
    const beforeDesktopReload = previewRequests.length;
    await reloadAndOpenStylist(page);
    await expect(outfitCard).toHaveAttribute('data-action-state', 'open', { timeout: AGENT_CARD_WAIT_MS });
    const outfitSources = await expectExpandedRealPreview(outfitCard, outfitPart, outfitRenditionPaths);
    expect(
      previewImageUrlRequests(previewRequests.slice(beforeDesktopReload), outfitImageIds),
      'the expanded five-entry card makes one owner-scoped preview URL batch per mount',
    ).toEqual([outfitImageIds]);
    await expectNoPreviewLeak(page, outfitCard, outfitPreview, outfitSources);
    expect(await outfitCard.innerText(), 'the read-only preview never revives a chooser/Change selection').not.toMatch(
      /change selection|selection control/i,
    );
    const previewCountBeforeAllow = previewRequests.length;
    await page.evaluate(() => { window.dispatchEvent(new Event('focus')); });
    await page.waitForTimeout(250);
    expect(previewRequests.length, 'focus reuses valid unexpired preview URLs while the card is expanded').toBe(previewCountBeforeAllow);

    const outfitCertified = await certifyRealPreviewAfterAllow(
      page, outfitCard, outfitPart, conversationId, outfitActionId, agentOrigin, serviceOrigin, previewRequests,
    );
    expect(Object.keys(outfitCertified.serviceRequestBody).sort(), 'the outfit POST requests only outfit_id').toEqual(['outfit_id']);
    expect(outfitCertified.serviceRequestBody, 'the outfit POST request is exactly the saved-outfit selector').toEqual({
      outfit_id: outfit.id,
    });
    expect(outfitCertified.serviceResponseBody, 'the outfit POST 202 response is exactly the Service generation schema').toEqual({
      generation_id: outfitCertified.generationId,
      outfit_id: outfit.id,
    });
    await expectNoPreviewLeak(page, outfitCard, outfitPreview, [...outfitSources, outfitCertified.resultSrc]);
    await qualifyPreviewDisclosureAndReset(
      page, outfitCard, outfitPart, outfitCertified.outcomeRequests, previewRequests, outfitCertified.generationId,
    );

    // Second real proposal in the same accepted conversation: explicit garment
    // list in a different requested order from the saved outfit.
    const previewBeforeList = previewRequests.length;
    const listProposal = await proposeTryOnInBrowser(
      page, tryOnItemsSentence(requestedList), 'the real garment-list preview proposal',
    );
    expect(listProposal.receipt.conversation_id, 'both proposal forms live in the same real conversation').toBe(conversationId);
    const listPart = listProposal.part;
    const listPreview = listPart.preview;
    if (listPreview === undefined) throw new Error('The real garment-list proposal carries no accepted preview');
    expect(listPreview.items.map((item) => item.item_id), 'explicit garment-list preview preserves requested order').toEqual(
      requestedList.map((garment) => garment.id),
    );
    expect(
      listPreview.items.map((item) => ({ item_id: item.item_id, image_id: item.image_id })),
      'explicit garment-list preview uses the requested items and their real images',
    ).toEqual(requestedList.map((garment) => ({ item_id: garment.id, image_id: garment.imageId })));
    const listActionId = listPart.action_id;
    const listCard = previewActionCard(page, listActionId);
    await expect(listCard).toHaveAttribute('data-action-state', 'open', { timeout: AGENT_CARD_WAIT_MS });
    const listRenditionPaths = await ownerImageRenditionPathnames(
      page, serviceUrl, listPreview.items.map((item) => item.image_id),
    );
    const listImageIds = [...new Set(listPreview.items.map((item) => item.image_id))];
    expect(listImageIds, 'the garment-list preview has five distinct real uploaded images').toHaveLength(5);
    await expectExpandedRealPreview(listCard, listPart, listRenditionPaths);
    expect(
      previewImageUrlRequests(previewRequests.slice(previewBeforeList), listImageIds).length,
      'the new visible garment-list card resolves its five preview images in at least one batch',
    ).toBeGreaterThan(0);

    await expectPreviewMobileAndDesktop(
      page, listCard, listPart, listRenditionPaths, previewRequests, PREVIEW_VIEWPORTS, false,
    );
    await page.setViewportSize({ width: 1024, height: 768 });
    await reloadAndOpenStylist(page);
    await expect(listCard).toHaveAttribute('data-action-state', 'open', { timeout: AGENT_CARD_WAIT_MS });
    const listSources = await expectExpandedRealPreview(listCard, listPart, listRenditionPaths);

    const listCertified = await certifyRealPreviewAfterAllow(
      page, listCard, listPart, conversationId, listActionId, agentOrigin, serviceOrigin, previewRequests,
    );
    expect(Object.keys(listCertified.serviceRequestBody).sort(), 'the garment-list POST requests only wearable_item_ids').toEqual([
      'wearable_item_ids',
    ]);
    expect(listCertified.serviceRequestBody, 'the garment-list POST request is exactly the requested distinct ids in accepted order').toEqual({
      wearable_item_ids: requestedList.map((garment) => garment.id),
    });
    const generatedOutfitId = listCertified.serviceResponseBody.outfit_id;
    expect(listCertified.serviceResponseBody, 'the garment-list POST 202 response is exactly the Service generation schema').toEqual({
      generation_id: listCertified.generationId,
      outfit_id: generatedOutfitId,
    });
    const generatedOutfitsResponse = await page.request.get(`${serviceUrl}/outfits`, { headers });
    expect(generatedOutfitsResponse.status()).toBe(200);
    const generatedOutfits = await readServiceJson<{ outfits: Outfit[] }>(generatedOutfitsResponse);
    const generatedOutfit = generatedOutfits.outfits.find((candidate) => candidate.id === generatedOutfitId);
    expect(generatedOutfit, 'the POST /vto/generations response outfit_id is an existing created/reused owner Outfit').toBeDefined();
    expect(
      generatedOutfit?.wearableItems.map((member) => member.id).sort(),
      'the returned outfit_id names the created/reused outfit for the requested garment set',
    ).toEqual(requestedList.map((garment) => garment.id).sort());
    await expectNoPreviewLeak(page, listCard, listPreview, [...listSources, listCertified.resultSrc]);
    await qualifyPreviewDisclosureAndReset(
      page, listCard, listPart, listCertified.outcomeRequests, previewRequests, listCertified.generationId,
    );
    expect((await listGenerations(page, serviceUrl, headers)).total, 'two real Allow clicks create exactly two generations').toBe(
      baselineGenerations + 2,
    );
    expect(await dailyCredits(page, serviceUrl, headers), 'two real Allow clicks spend exactly two credits').toBe(baselineCredits - 2);

    const bothGenerations = [outfitCertified.generationId, listCertified.generationId];

    // Reload: while the outcome GETs are held, both cards show their real
    // originals; only after the real Complete result images load do they default
    // to collapsed. This also proves manual state was not persisted.
    const reloadGate = await holdOutcomeDetailReads(page, bothGenerations);
    const previewBeforeReload = previewRequests.length;
    try {
      await reloadAndOpenStylist(page);
      await expect(outfitCard).toHaveAttribute('data-action-state', 'submitted', { timeout: AGENT_CARD_WAIT_MS });
      await expect(listCard).toHaveAttribute('data-action-state', 'submitted', { timeout: AGENT_CARD_WAIT_MS });
      await expect.poll(() => reloadGate.held(), {
        timeout: AGENT_CARD_WAIT_MS, intervals: [100, 250, 500],
      }).toBeGreaterThanOrEqual(2);
      await expect(outfitCard.locator('[data-slot="stylist-vto-outcome"]'), 'reload starts from the unresolved read before Complete').toHaveAttribute('data-phase', 'loading');
      await expect(listCard.locator('[data-slot="stylist-vto-outcome"]'), 'reload starts from the unresolved read before Complete').toHaveAttribute('data-phase', 'loading');
      const reloadOutfitSources = await expectExpandedRealPreview(outfitCard, outfitPart, outfitRenditionPaths);
      const reloadListSources = await expectExpandedRealPreview(listCard, listPart, listRenditionPaths);
      const reloadBatches = previewImageUrlRequests(previewRequests.slice(previewBeforeReload), outfitImageIds);
      expect(reloadBatches.length, 'both reloaded expanded previews resolve once before their results settle').toBe(2);
      for (const batch of reloadBatches) {
        expect([...batch].sort(), 'the reload preview batch contains the same five frozen image ids').toEqual([...outfitImageIds].sort());
      }
      await expect(outfitCard.getByRole('button', { name: /proposed garments/i })).toHaveCount(0);
      await expect(listCard.getByRole('button', { name: /proposed garments/i })).toHaveCount(0);
      reloadGate.release();
      await reloadGate.dispose();
      await expectCollapsedAfterRealLoad(outfitCard, outfitPart);
      await expectCollapsedAfterRealLoad(listCard, listPart);
      const reloadOutfitResultSrc = await outfitCard.locator('[data-slot="stylist-vto-result-image"]').getAttribute('src');
      const reloadListResultSrc = await listCard.locator('[data-slot="stylist-vto-result-image"]').getAttribute('src');
      assertSignedImageSource(reloadOutfitResultSrc, 'the reloaded outfit result image');
      assertSignedImageSource(reloadListResultSrc, 'the reloaded list result image');
      await expectNoPreviewLeak(page, outfitCard, outfitPreview, [...reloadOutfitSources, reloadOutfitResultSrc as string]);
      await expectNoPreviewLeak(page, listCard, listPreview, [...reloadListSources, reloadListResultSrc as string]);
      const afterReloadPreviewCount = previewRequests.length;
      await page.waitForTimeout(300);
      expect(previewRequests.length, 'the reloaded default-collapsed cards do not sign previews again').toBe(afterReloadPreviewCount);
    } finally {
      reloadGate.release();
      await reloadGate.dispose();
    }

    // A new page in the same browser context has fresh JS memory but the same
    // persisted conversation selection. Both real previews resolve while their
    // outcomes are held; both collapse only after their result images load.
    const secondPage = await page.context().newPage();
    try {
      await secondPage.setViewportSize({ width: 1024, height: 768 });
      const secondGate = await holdOutcomeDetailReads(secondPage, bothGenerations);
      const secondPreviewRequests = trackBrowserImageUrlRequests(secondPage);
      try {
        await secondPage.goto('/wardrobe');
        await openStylist(secondPage);
        const secondOutfitCard = previewActionCard(secondPage, outfitActionId);
        const secondListCard = previewActionCard(secondPage, listActionId);
        await expect(secondOutfitCard).toBeVisible({ timeout: AGENT_CARD_WAIT_MS });
        await expect(secondListCard).toBeVisible({ timeout: AGENT_CARD_WAIT_MS });
        await expect.poll(() => secondGate.held(), {
          timeout: AGENT_CARD_WAIT_MS, intervals: [100, 250, 500],
        }).toBeGreaterThanOrEqual(2);
        await expect(secondOutfitCard.locator('[data-slot="stylist-vto-outcome"]')).toHaveAttribute('data-phase', 'loading');
        await expect(secondListCard.locator('[data-slot="stylist-vto-outcome"]')).toHaveAttribute('data-phase', 'loading');
        const secondOutfitSources = await expectExpandedRealPreview(secondOutfitCard, outfitPart, outfitRenditionPaths);
        const secondListSources = await expectExpandedRealPreview(secondListCard, listPart, listRenditionPaths);
        expect(previewImageUrlRequests(secondPreviewRequests, outfitImageIds).length).toBeGreaterThanOrEqual(2);
        secondGate.release();
        await secondGate.dispose();
        await expectCollapsedAfterRealLoad(secondOutfitCard, outfitPart);
        await expectCollapsedAfterRealLoad(secondListCard, listPart);
        const secondOutfitResultSrc = await secondOutfitCard.locator('[data-slot="stylist-vto-result-image"]').getAttribute('src');
        const secondListResultSrc = await secondListCard.locator('[data-slot="stylist-vto-result-image"]').getAttribute('src');
        await expectNoPreviewLeak(secondPage, secondOutfitCard, outfitPreview, [...secondOutfitSources, secondOutfitResultSrc as string]);
        await expectNoPreviewLeak(secondPage, secondListCard, listPreview, [...secondListSources, secondListResultSrc as string]);
      } finally {
        secondGate.release();
        await secondGate.dispose();
      }
    } finally {
      await secondPage.close();
    }

    // New device: a fresh BrowserContext with no shared localStorage/IndexedDB/
    // cache, logs in again as the same owner and restores the single real
    // conversation from Agent history. No Client fixture or synthetic asset.
    const freshDevice = await openFreshDevicePage(browser, workerAccount);
    try {
      const freshPage = freshDevice.page;
      const freshGate = await holdOutcomeDetailReads(freshPage, bothGenerations);
      try {
        await openStylist(freshPage);
        const freshOutfitCard = previewActionCard(freshPage, outfitActionId);
        const freshListCard = previewActionCard(freshPage, listActionId);
        await expect(freshOutfitCard).toBeVisible({ timeout: AGENT_CARD_WAIT_MS });
        await expect(freshListCard).toBeVisible({ timeout: AGENT_CARD_WAIT_MS });
        await expect.poll(() => freshGate.held(), {
          timeout: AGENT_CARD_WAIT_MS, intervals: [100, 250, 500],
        }).toBeGreaterThanOrEqual(2);
        await expect(freshOutfitCard.locator('[data-slot="stylist-vto-outcome"]')).toHaveAttribute('data-phase', 'loading');
        await expect(freshListCard.locator('[data-slot="stylist-vto-outcome"]')).toHaveAttribute('data-phase', 'loading');
        const freshOutfitSources = await expectExpandedRealPreview(freshOutfitCard, outfitPart, outfitRenditionPaths);
        const freshListSources = await expectExpandedRealPreview(freshListCard, listPart, listRenditionPaths);
        freshGate.release();
        await freshGate.dispose();
        await expectCollapsedAfterRealLoad(freshOutfitCard, outfitPart);
        await expectCollapsedAfterRealLoad(freshListCard, listPart);
        const freshOutfitResultSrc = await freshOutfitCard.locator('[data-slot="stylist-vto-result-image"]').getAttribute('src');
        const freshListResultSrc = await freshListCard.locator('[data-slot="stylist-vto-result-image"]').getAttribute('src');
        await expectNoPreviewLeak(freshPage, freshOutfitCard, outfitPreview, [...freshOutfitSources, freshOutfitResultSrc as string]);
        await expectNoPreviewLeak(freshPage, freshListCard, listPreview, [...freshListSources, freshListResultSrc as string]);
      } finally {
        freshGate.release();
        await freshGate.dispose();
      }
    } finally {
      await freshDevice.close();
    }

    const finalHistory = await readThreadHistory(page.request, serviceUrl, bearerHeaders(), conversationId);
    expect(actionPartOf(finalHistory, outfitActionId)?.preview, 'outfit preview stays immutable in accepted history').toEqual(outfitPreview);
    expect(actionPartOf(finalHistory, listActionId)?.preview, 'garment-list preview stays immutable in accepted history').toEqual(listPreview);
    productResult = 'passed';
  });

  test('keeps garment previews expanded for route-controlled outcome failures, unavailable states and a broken result image', async ({ page }) => {
    test.setTimeout(SCENE_PREVIEW_TIMEOUT_MS);
    const serviceUrl = requireEnvironment('E2E_SERVICE_URL');
    const agentOrigin = agentOriginOf(serviceUrl);
    const serviceOrigin = serviceOriginOf(serviceUrl);
    const headers = serviceHeaders();
    const serviceJson = serviceJsonFor(serviceUrl);

    const uploaded = await uploadTaggedGarment(page, serviceUrl, serviceJson, headers);
    captured.push({ kind: 'wardrobe_item', id: uploaded.id });
    const garment = await renameTaggedGarment(page, serviceUrl, uploaded, 'Heather grey knit cardigan');
    const outfit = await saveOneOutfit(page, serviceUrl, garment);
    captured.push({ kind: 'outfit', id: outfit.id });
    const baselineCredits = await dailyCredits(page, serviceUrl, headers);
    const baselineGenerations = (await listGenerations(page, serviceUrl, headers)).total;
    const previewRequests = trackBrowserImageUrlRequests(page);

    await openStylist(page);
    const proposal = await proposeTryOnInBrowser(
      page, tryOnOutfitSentence(outfit), 'the one-entry preview failure-state proposal',
    );
    const part = proposal.part;
    const preview = part.preview;
    if (preview === undefined) throw new Error('The real one-entry proposal carries no accepted preview');
    expect(preview.items).toHaveLength(1);
    const actionId = part.action_id;
    const conversationId = proposal.receipt.conversation_id;
    const card = previewActionCard(page, actionId);
    const renditionPaths = await ownerImageRenditionPathnames(
      page, serviceUrl, preview.items.map((item) => item.image_id),
    );
    await expectPreviewMobileAndDesktop(
      page, card, part, renditionPaths, previewRequests, PREVIEW_VIEWPORTS,
    );
    await page.setViewportSize({ width: 1024, height: 768 });
    await reloadAndOpenStylist(page);
    await expect(card).toHaveAttribute('data-action-state', 'open', { timeout: AGENT_CARD_WAIT_MS });
    const originalSources = await expectExpandedRealPreview(card, part, renditionPaths);
    await expectNoPreviewLeak(page, card, preview, originalSources);
    const previewCountBeforeAllow = previewRequests.length;

    type OutcomeMode = 'failed' | 'not_found' | 'unavailable' | 'complete_no_url' | 'complete_broken' | 'real';
    let outcomeMode: OutcomeMode = 'failed';
    let completedRaw: Record<string, unknown> | null = null;
    const brokenResultUrl = 'https://signed.invalid/outfit-generations/route-controlled-broken-result.png?X-Amz-Signature=route-controlled';
    const jsonHeaders = { 'access-control-allow-origin': '*', 'content-type': 'application/json' };
    const outcomePattern = /\/vto\/generations\/[0-9a-f-]{36}(?:\?.*)?$/;
    const outcomeHandler = async (route: Route): Promise<void> => {
      if (route.request().method() !== 'GET') {
        await route.continue();
        return;
      }
      const pathId = new URL(route.request().url()).pathname.split('/').pop() ?? '';
      if (outcomeMode === 'failed') {
        await route.fulfill({
          status: 200,
          headers: jsonHeaders,
          body: JSON.stringify({
            generation_id: pathId,
            status: 'Failed',
            state_version: 2,
            imageId: null,
            url: null,
            urls: null,
            error_message: 'Route-controlled failure for preview qualification',
            created_at: '2026-12-28T00:00:00.000Z',
            prompt_used: null,
            rating: null,
          }),
        });
        return;
      }
      if (outcomeMode === 'not_found') {
        await route.fulfill({ status: 404, headers: jsonHeaders, body: JSON.stringify({ error: 'not_found' }) });
        return;
      }
      if (outcomeMode === 'unavailable') {
        await route.fulfill({ status: 503, headers: jsonHeaders, body: JSON.stringify({ error: 'temporarily_unavailable' }) });
        return;
      }
      if (outcomeMode === 'real') {
        await route.continue();
        return;
      }
      if (completedRaw === null) {
        await route.continue();
        return;
      }
      if (outcomeMode === 'complete_no_url') {
        await route.fulfill({
          status: 200, headers: jsonHeaders, body: JSON.stringify({ ...completedRaw, url: null, urls: null }),
        });
        return;
      }
      if (outcomeMode === 'complete_broken') {
        await route.fulfill({
          status: 200,
          headers: jsonHeaders,
          body: JSON.stringify({
            ...completedRaw,
            state_version: Number(completedRaw.state_version) + 1,
            url: brokenResultUrl,
            urls: null,
          }),
        });
        return;
      }
      await route.continue();
    };
    const outcomeRoute = await installTrackedRoute(page, outcomePattern, outcomeHandler);
    const brokenImageRoute = await installTrackedRoute(page, 'https://signed.invalid/**', async (route) => {
      await route.fulfill({ status: 404, headers: jsonHeaders, body: 'missing' });
    });

    const allowed = await clickPreviewAllow(
      page, agentOrigin, serviceOrigin, conversationId, actionId, card,
    );
    const generationId = allowed.generationId;
    expect(allowed.serviceRequestBody, 'the one-entry failure-state Allow request is exactly the saved-outfit selector').toEqual({
      outfit_id: outfit.id,
    });
    expect(allowed.serviceResponseBody, 'the one-entry failure-state Allow response is exactly the Service generation schema').toEqual({
      generation_id: generationId,
      outfit_id: outfit.id,
    });
    const outcomeReads = trackOutcomeDetailRequests(page, generationId);
    const outcome = card.locator('[data-slot="stylist-vto-outcome"]');
    const resultImage = card.locator('[data-slot="stylist-vto-result-image"]');
    const disclosureName = /proposed garments/i;

    // Route-controlled terminal Failed is still a submitted immutable Agent card:
    // the preview is unchanged/expanded, copy is the existing safe sentence, no refund.
    await expect(card).toHaveAttribute('data-action-state', 'submitted', { timeout: AGENT_CARD_WAIT_MS });
    await expect(outcome).toHaveAttribute('data-phase', 'failed', { timeout: AGENT_CARD_WAIT_MS });
    await expect(outcome).toContainText('The try-on could not be completed.');
    await expectExpandedRealPreview(card, part, renditionPaths);
    await expect(card.getByRole('button', { name: disclosureName })).toHaveCount(0);
    expect(await card.innerText(), 'Failed shows no refund claim').not.toMatch(/\brefund/i);
    expect(previewRequests.length, 'a terminal Failed read signs no new preview images').toBe(previewCountBeforeAllow);

    // 404 becomes the existing no-longer-available copy and still keeps originals.
    outcomeMode = 'not_found';
    await reloadAndOpenStylist(page);
    await expect(card).toHaveAttribute('data-action-state', 'submitted', { timeout: AGENT_CARD_WAIT_MS });
    await expect(outcome).toHaveAttribute('data-phase', 'not_found', { timeout: AGENT_CARD_WAIT_MS });
    await expect(outcome).toContainText('This try-on result is no longer available.');
    await expectExpandedRealPreview(card, part, renditionPaths);
    await expect(card.getByRole('button', { name: disclosureName })).toHaveCount(0);
    expect(await card.innerText(), '404/no-longer-available shows no refund claim').not.toMatch(/\brefund/i);

    // A transient 503 maps to temporary-unavailable while originals remain shown.
    outcomeMode = 'unavailable';
    await reloadAndOpenStylist(page);
    await expect(card).toHaveAttribute('data-action-state', 'submitted', { timeout: AGENT_CARD_WAIT_MS });
    await expect(outcome).toHaveAttribute('data-phase', 'unavailable', { timeout: AGENT_CARD_WAIT_MS });
    await expect(outcome).toContainText('The try-on status is temporarily unavailable. We will check again while this chat is open.');
    await expectExpandedRealPreview(card, part, renditionPaths);
    await expect(card.getByRole('button', { name: disclosureName })).toHaveCount(0);
    expect(await card.innerText(), 'transient unavailable shows no refund claim').not.toMatch(/\brefund/i);

    // The real worker generation still completes in the background; its raw
    // Complete outcome becomes the oracle for the Complete-without-URL and
    // broken-result-image states (only the browser's outcome read is routed).
    completedRaw = await readCompletedGenerationResponse(page, serviceUrl, headers, generationId);
    expect(completedRaw.status).toBe('Complete');
    expect(typeof completedRaw.imageId).toBe('string');
    outcomeMode = 'complete_no_url';
    await reloadAndOpenStylist(page);
    await expect(card).toHaveAttribute('data-action-state', 'submitted', { timeout: AGENT_CARD_WAIT_MS });
    await expect(outcome).toHaveAttribute('data-phase', 'complete', { timeout: AGENT_CARD_WAIT_MS });
    await expect(outcome).toContainText('The try-on is complete, but its image is unavailable right now. Return to this chat or reload it to check again.');
    await expect(resultImage).toHaveCount(0);
    await expectExpandedRealPreview(card, part, renditionPaths);
    await expect(card.getByRole('button', { name: disclosureName })).toHaveCount(0);
    expect(await card.innerText(), 'Complete without a signed URL shows no refund claim').not.toMatch(/\brefund/i);

    // With the real outcome restored, the real result actually loads and the
    // preview defaults collapsed (same behavior as the plain happy path).
    outcomeMode = 'real';
    await reloadAndOpenStylist(page);
    await expect(card).toHaveAttribute('data-action-state', 'submitted', { timeout: AGENT_CARD_WAIT_MS });
    await expect(outcome).toHaveAttribute('data-phase', 'complete', { timeout: AGENT_CARD_WAIT_MS });
    await expect(resultImage).toBeVisible({ timeout: AGENT_CARD_WAIT_MS });
    await resultImage.scrollIntoViewIfNeeded();
    await expect.poll(async () => await resultImage.evaluate((node) => {
      const img = node as HTMLImageElement;
      return img.complete && img.naturalWidth > 0;
    }), { timeout: AGENT_CARD_WAIT_MS, intervals: [200, 500, 1_000] }).toBe(true);
    const realResultSrc = await resultImage.getAttribute('src');
    assertSignedImageSource(realResultSrc, 'the real Complete result after route states');
    await expectCollapsedPreview(card, part, false);
    expect((await listGenerations(page, serviceUrl, headers)).total).toBe(baselineGenerations + 1);
    expect(await dailyCredits(page, serviceUrl, headers), 'the one real generation spends exactly one credit').toBe(baselineCredits - 1);
    expect(await card.innerText(), 'the real Complete shows no refund claim').not.toMatch(/\brefund/i);

    // Switch the installed route to a newer version whose result URL fails to
    // load. From the previously collapsed card the failed result must restore
    // the originals, show only the existing safe Complete-unavailable copy and
    // remain non-refundable. It must not re-sign previews (cache still valid).
    outcomeMode = 'complete_broken';
    const previewsBeforeBroken = previewRequests.length;
    const readsBeforeBroken = outcomeReads.length;
    await page.evaluate(() => { window.dispatchEvent(new Event('focus')); });
    await expect.poll(() => outcomeReads.length, {
      timeout: AGENT_CARD_WAIT_MS, intervals: [200, 500, 1_000],
    }).toBeGreaterThan(readsBeforeBroken);
    await expect(outcome).toContainText(
      'The try-on is complete, but its image is unavailable right now. Return to this chat or reload it to check again.',
      { timeout: AGENT_CARD_WAIT_MS },
    );
    await expect(resultImage).toHaveCount(0);
    await expectExpandedRealPreview(card, part, renditionPaths);
    await expect(card.getByRole('button', { name: disclosureName })).toHaveCount(0);
    expect(await card.innerText(), 'a broken result image shows no refund claim').not.toMatch(/\brefund/i);
    expect(previewRequests.length, 'restoring originals from the cached preview signs no new preview image').toBe(previewsBeforeBroken);
    expect(await card.innerText()).not.toMatch(/\bFailed\b/i);
    await outcomeRoute.dispose();
    await brokenImageRoute.dispose();
    productResult = 'passed';
  });
});
