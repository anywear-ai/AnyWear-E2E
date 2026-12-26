import { expect, login, test } from './support/fixtures.js';
import { fileURLToPath } from 'node:url';
import { createHash, randomUUID } from 'node:crypto';
import type { APIResponse, Locator, Page, Route } from '@playwright/test';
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
  AGENT_ACTION_WAIT_MS,
  AGENT_CARD_WAIT_MS,
  AGENT_CLEANUP_WAIT_MS,
  AGENT_READ_TIMEOUT_MS,
  AGENT_REPLY_WAIT_MS,
  AGENT_WORKER_WAIT_MS,
  CHAT_CLIENT_FLOOR,
  DURABLE_CHAT_PROTOCOL,
  agentOriginOf,
  agentResponseMatcher,
  agentURLOf,
  assertAgentHealthy,
  cancelAction,
  decideAction,
  deleteThread,
  getAction,
  getThread,
  listChatThreads,
  listDeletions,
  messageTextOf,
  openActionSummaries,
  openLiveReplyStream,
  parseActionView,
  parseAdmissionReceipt,
  parseDeleteThreadAnswer,
  postEditMessage,
  postReloadMessage,
  postUserMessage,
  readAgentCapabilities,
  readThreadMessages,
  resolveAndAdoptAgentClientVersionFloor,
  retryDeletion,
  selectionChoicePartsOf,
  stopReply,
  streamReply,
  waitForAction,
  waitForActionPart,
  waitForReplyTerminal,
  withAgentClientVersion,
  type ActionPart,
  type ActionView,
  type AdmissionReceipt,
  type MessageView,
  type ThreadSummary,
  type UserMessagePart,
} from './support/agent-chat.js';

/**
 * The Stylist chat inside the Beta release gate after the clean-room Option S
 * cutover (ADR-0057, Stylist Chat Clean-Room Option S contract).
 *
 * The Agent owns the only visible history: `chat.messages` rows linked by
 * `parent_id`, read through REST and followed through a bounded reply SSE stream
 * (`snapshot`/`update`/`done`, no event ids and no replay). Every mutation is a
 * durable Service `service_actions` row: the model may only propose one; the
 * Client's Allow/Deny is a direct Service call and the Agent is never resumed.
 * Change selection is a new visible user message with a `selection_choice` part,
 * not an in-place revision: the old card is retired and the new proposal has a
 * new action id and approval id.
 *
 * These scenes replace the retired AG-UI/run/journal/tree/approval/resume scenes
 * with the flows the contract actually publishes:
 *
 *  1. durable sends, idempotent receipts, append-only Edit/Reload branches, Stop
 *     and Retry, all read back as `parent_id` rows with the server default head;
 *  2. an activated Service action allowing one real VTO effect through the SQS
 *     worker, a duplicate Allow without a second charge, and a chat delete that
 *     preserves the completed effect and receipt;
 *  3. a Deny with no effect, then Change selection through a new
 *     `selection_choice` user message, the old gate closing and the new
 *     immutable action being the only gate that can execute;
 *  4. conversation delete retiring the open proposal, blocking the stale Allow,
 *     returning flat 404 for old reads, and the truthful cleanup receipt;
 *  5. Allow followed by cancel: the Service refunds at most once, or the worker
 *     success wins the same lock and the success receipt stands.
 *
 * The Client and the Service/Agent APIs stay black boxes: nothing here imports
 * Client, Service or Agent implementation code. Every wait is a bounded
 * convergence ceiling, never a latency measurement.
 */

test.describe.configure({ mode: 'serial' });

const uploadFixture = fileURLToPath(new URL('./fixtures/dummy.png', import.meta.url));
const MESSAGE_INPUT_LABEL = 'Message input';
const SEND_MESSAGE_LABEL = 'Send message';
const CHANGE_SELECTION_LABEL = 'Change selection';
const UPDATE_SELECTION_LABEL = 'Update selection';
const CHANGE_SELECTION_DIALOG_NAME = 'Change try-on selection';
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

/** The rendered Service card for one exact action, never another card in the same conversation. */
function serviceActionCard(page: Page, actionId: string): Locator {
  return page.locator(`[data-slot="stylist-service-action"][data-action-id="${actionId}"]`);
}

/** Wait for the new admission's assistant message to commit an action reference and for that Service action to be proposed. */
async function proposedActionFor(
  page: Page,
  serviceUrl: string,
  headers: Record<string, string>,
  threadId: string,
  assistantMessageId: string,
  description: string,
): Promise<{ readonly action: ActionView; readonly part: ActionPart; readonly message: MessageView }> {
  const found = await waitForActionPart(page.request, serviceUrl, headers, threadId, assistantMessageId, {
    timeout: AGENT_REPLY_WAIT_MS,
    description: `${description}: the reply must commit a Service action reference`,
  });
  expect(found.message.message_id, `${description}: the action part is on the new admission's assistant message`)
    .toBe(assistantMessageId);
  expect(found.message.role, `${description}: the action part belongs to an assistant message`).toBe('assistant');
  if (found.part.kind !== 'vto.start' && found.part.kind !== 'wardrobe.add_item') {
    throw new Error(`${description}: the action part carries an unpublished kind ${String(found.part.kind)}`);
  }
  let current: ActionView | undefined;
  try {
    current = await getAction(page.request, serviceUrl, headers, found.part.action_id);
  } catch {
    current = undefined;
  }
  if (current?.status === 'registered') {
    // The Client repairs a lost post-commit activation on a later owner-authenticated
    // history read; reloading is exactly that owner request.
    await reloadAndOpenStylist(page);
  }
  const action = await waitForAction(
    page.request,
    serviceUrl,
    headers,
    found.part.action_id,
    (candidate) => candidate.status === 'proposed',
    { timeout: AGENT_ACTION_WAIT_MS, description: `${description}: the Service action must be activated to proposed` },
  );
  expect(action.action_id, `${description}: the Service row matches the committed action reference`).toBe(found.part.action_id);
  expect(action.approval_id, `${description}: the message reference and Service row name one approval`).toBe(found.part.approval_id);
  return { action, part: found.part, message: found.message };
}

type DecisionResponse = {
  readonly status: number;
  readonly view: ActionView | undefined;
};

async function decideThroughCard(
  page: Page,
  buttonName: 'Allow' | 'Deny',
  actionId: string,
  description: string,
): Promise<DecisionResponse> {
  // Resolve the control inside the exact action card. Earlier cards remain in the
  // thread as terminal history, and one can still show its last proposed view while
  // the new card is becoming actionable.
  const button = serviceActionCard(page, actionId).getByRole('button', { name: buttonName, exact: true });
  await expect(button, `${description}: the activated card exposes ${buttonName}`).toBeVisible({ timeout: AGENT_CARD_WAIT_MS });
  const responseWait = page.waitForResponse((response) => {
    if (response.request().method() !== 'POST') return false;
    const url = new URL(response.url());
    return url.pathname === `/chat/actions/${actionId}/decision`;
  });
  await button.click();
  const response = await responseWait;
  const status = response.status();
  let view: ActionView | undefined;
  if (status === 200) view = parseActionView(await response.json(), `${description}: ${buttonName} decision`);
  return { status, view };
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

function cleanupLabelFor(state: string, nextRetryAt: string | null): string {
  if (state === 'failed') return 'Cleanup failed';
  if (state === 'complete') return 'Cleanup complete';
  if (nextRetryAt !== null && Date.parse(nextRetryAt) > Date.now()) return 'Cleanup scheduled';
  return 'Cleanup pending';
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
    expect(health.minimumClientVersion, 'the Agent chat floor is the reviewed 26').toBe(CHAT_CLIENT_FLOOR);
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
  ['admits idempotent sends, retains edit and reload branches, stops and retries a new reply',
    'agent-chat.spec.ts::durable-messages-branch-stop-retry'],
  ['allows one activated proposal, runs the real worker once and ignores a duplicate Allow',
    'agent-chat.spec.ts::service-action-allow-worker-receipt'],
  ['denies one proposal, changes selection through a new user message and activates only the new gate',
    'agent-chat.spec.ts::service-action-deny-change-selection'],
  ['deletes a conversation with an open proposal, blocks the stale Allow and preserves effects and cleanup receipts',
    'agent-chat.spec.ts::conversation-delete-retire-cleanup'],
  ['cancels an allowed VTO action and refunds at most once or records the worker success',
    'agent-chat.spec.ts::service-action-cancel-refund-once'],
]);

let teardown: DirectTeardown | undefined;
let authorization: string | undefined;
let captured: ResourceRef[] = [];
let productResult: ProductResult = 'skipped';
const leaseGenerationFor = (seed: string) => (parseInt(createHash('sha256').update(seed).digest('hex').slice(0, 6), 16) % 2_000_000) + 1;

// ---------------------------------------------------------------------------------------------
// 1. Durable history, branch retention, Stop and Retry.
// ---------------------------------------------------------------------------------------------

test.describe('Durable messages branch, stop and retry over REST and SSE @regression @full-stack', () => {
  test.describe.configure({ retries: 0 });
  useAgentChatAttempt();

  test('admits idempotent sends, retains edit and reload branches, stops and retries a new reply', async ({ page }) => {
    test.setTimeout(SCENE_BRANCH_TIMEOUT_MS);
    const serviceUrl = requireEnvironment('E2E_SERVICE_URL');
    const agentOrigin = agentOriginOf(serviceUrl);
    const headers = serviceHeaders(authorization);

    const capabilities = await readAgentCapabilities(page.request, serviceUrl, headers);
    expect(capabilities.chatProtocol).toBe(DURABLE_CHAT_PROTOCOL);
    expect(capabilities.minClientVersion).toBe(CHAT_CLIENT_FLOOR);
    expect(capabilities.conversations).toEqual({ version: 1, enabled: true });
    expect(capabilities.durableMessages.version).toBe(1);
    expect(capabilities.durableMessages.minClientVersion).toBeLessThanOrEqual(CHAT_CLIENT_FLOOR);
    expect(capabilities.tryOnSelection.version).toBe(1);
    expect(capabilities.imageInput.maxImagesPerMessage).toBeGreaterThan(0);
    expect(capabilities.imageOutput.maxImagesPerMessage).toBeGreaterThan(0);

    // The Agent authenticates before its chat handlers, so the floor refusal is proved with
    // this valid owner bearer: old Client 25 is refused with the flat typed 400 before any
    // stateful read/write, naming the floor 26 and the received 25.
    const agentGatedRoutes: readonly [string, string][] = [
      ['GET', '/chat/threads'],
      ['GET', `/chat/threads/${randomUUID()}`],
      ['GET', `/chat/threads/${randomUUID()}/messages`],
      ['POST', `/chat/threads/${randomUUID()}/messages`],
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
      expect(response.status(), `Agent ${method} ${path} refuses Client 25`).toBe(400);
      const refusal = await response.json() as Record<string, unknown>;
      expect(refusal.error, `Agent ${method} ${path} names CLIENT_VERSION_UNSUPPORTED`).toBe('CLIENT_VERSION_UNSUPPORTED');
      expect(refusal.minimum_client_version).toBe(CHAT_CLIENT_FLOOR);
      expect(refusal.received_client_version).toBe(CHAT_CLIENT_FLOOR - 1);
    }

    // Option S removes the old AG-UI/run/tree/approval surfaces. A floor-valid owner
    // bearer gets the same flat 404 for every retired route; there is no compatibility alias.
    const retiredRoutes: readonly [string, string][] = [
      ['POST', '/chat'],
      ['GET', '/chat/approvals'],
      ['GET', `/chat/runs/${randomUUID()}/events`],
      ['POST', `/chat/runs/${randomUUID()}/cancel`],
      ['POST', `/chat/runs/${randomUUID()}/approvals/${randomUUID()}/selection`],
      ['GET', `/chat/threads/${randomUUID()}/tree`],
    ];
    for (const [method, path] of retiredRoutes) {
      const response = await page.request.fetch(`${agentOrigin}${path}`, {
        method,
        headers: { ...withAgentClientVersion(headers), 'Content-Type': 'application/json' },
        data: method === 'GET' ? undefined : '{}',
        timeout: AGENT_READ_TIMEOUT_MS,
      });
      await expectFlatNotFound(response, `${method} ${path} is retired after Option S`);
    }

    await openStylist(page);
    const sent = await sendBrowserMessage(
      page, agentOrigin, 'Reply with one short sentence about caring for a linen shirt.', 'The first durable turn',
    );
    const threadId = sent.receipt.conversation_id;
    expect(sent.receipt.user_message_id).not.toBeNull();
    expect(sent.receipt.duplicate).toBe(false);
    expect(sent.parentId).toBeNull();
    expect(sent.parts.some((part) => part.type === 'text' && part.text.includes('linen shirt'))).toBe(true);

    const firstReply = await waitForReplyTerminal(
      page.request, serviceUrl, headers, sent.receipt.reply_id,
      { timeout: AGENT_REPLY_WAIT_MS, description: 'The first durable reply must settle' },
    );
    expect(firstReply.message.message_id).toBe(sent.receipt.assistant_message_id);
    expect(firstReply.message.reply_id).toBe(sent.receipt.reply_id);

    // A terminal reply's SSE stream is one full `done` snapshot: no event id, no replay.
    const terminalStream = await streamReply(page.request, serviceUrl, headers, sent.receipt.reply_id);
    expect(terminalStream.events).toHaveLength(1);
    expect(terminalStream.events[0].event).toBe('done');
    expect(terminalStream.events[0].view.message.message_id).toBe(sent.receipt.assistant_message_id);

    let history = await readThreadMessages(page.request, serviceUrl, headers, threadId);
    expect(history.messages.map((message) => message.message_id))
      .toEqual([sent.receipt.user_message_id, sent.receipt.assistant_message_id]);
    const firstUser = history.messages[0];
    expect(firstUser.parent_id).toBeNull();
    expect(history.messages[1].parent_id).toBe(firstUser.message_id);
    expect(history.defaultHeadId).toBe(sent.receipt.assistant_message_id);
    expect(messageTextOf(firstUser)).toContain('linen shirt');

    // The same Idempotency-Key and body returns the original receipt and inserts nothing.
    const duplicate = await postUserMessage(page.request, serviceUrl, headers, threadId, {
      idempotencyKey: sent.idempotencyKey,
      parentId: sent.parentId,
      parts: sent.parts,
    });
    expect(duplicate.status).toBe(200);
    expect(duplicate.receipt.duplicate).toBe(true);
    expect(duplicate.receipt.reply_id).toBe(sent.receipt.reply_id);
    history = await readThreadMessages(page.request, serviceUrl, headers, threadId);
    expect(history.messages).toHaveLength(2);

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
    expect(edited.receipt.reply_id).not.toBe(sent.receipt.reply_id);
    const editReply = await waitForReplyTerminal(
      page.request, serviceUrl, headers, edited.receipt.reply_id,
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
    expect(reloaded.receipt.reply_id).not.toBe(editReply.reply_id);
    expect(reloaded.receipt.assistant_message_id).not.toBe(edited.receipt.assistant_message_id);
    const reloadReply = await waitForReplyTerminal(
      page.request, serviceUrl, headers, reloaded.receipt.reply_id,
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
    // ReplyView; a live attempt first sends a nonterminal snapshot, Stop's version bump
    // arrives as an update, and the stream ends with a terminal done. (A reply that has
    // already terminalised before connect is the single-done shape.) The parser rejects
    // event ids and replay sentinels, so no cursor exists to replay from.
    const live = await openLiveReplyStream(
      headers, serviceUrl, stopping.receipt.reply_id, 'The stop candidate reply stream',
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
          .toContain(firstEvent.view.message.status);
      }
      const stopped = await stopReply(page.request, serviceUrl, headers, stopping.receipt.reply_id);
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
        expect(entry.view.reply_id).toBe(stopping.receipt.reply_id);
        expect(entry.view.message.message_id).toBe(stopping.receipt.assistant_message_id);
        if (index > 0) {
          expect(entry.view.message.version, 'full snapshots never go backwards')
            .toBeGreaterThanOrEqual(live.events[index - 1].view.message.version);
        }
      }
      expect(live.events[live.events.length - 1].view.terminal).toBe(true);
    } finally {
      await live.close();
    }
    const settledStop = await waitForReplyTerminal(
      page.request, serviceUrl, headers, stopping.receipt.reply_id,
      { timeout: AGENT_REPLY_WAIT_MS, description: 'The stopped reply must settle' },
    );
    if (settledStop.message.status === 'cancelled') {
      expect(settledStop.message.error_code).toBe('stopped');
      expect(settledStop.message.terminal_at).not.toBeNull();
    }
    const stopAgain = await stopReply(page.request, serviceUrl, headers, stopping.receipt.reply_id);
    expect(stopAgain.status).toBe(200);
    expect(stopAgain.view?.message.status).toBe(settledStop.message.status);

    // Retry is Reload on the assistant target: a new assistant sibling and reply id,
    // never a resumed loop or a rewritten old row.
    const retried = await postReloadMessage(
      page.request, serviceUrl, headers, threadId, stopping.receipt.assistant_message_id, randomUUID(),
    );
    expect(retried.status).toBe(201);
    expect(retried.receipt.user_message_id).toBeNull();
    expect(retried.receipt.reply_id).not.toBe(stopping.receipt.reply_id);
    expect(retried.receipt.assistant_message_id).not.toBe(stopping.receipt.assistant_message_id);
    await waitForReplyTerminal(
      page.request, serviceUrl, headers, retried.receipt.reply_id,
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
// 2. One activated Service action, one real VTO effect, duplicate Allow inert.
// ---------------------------------------------------------------------------------------------

test.describe('Service-owned action Allow executes one try-on effect through the worker @regression @full-stack', () => {
  test.describe.configure({ retries: 0 });
  useAgentChatAttempt();

  test('allows one activated proposal, runs the real worker once and ignores a duplicate Allow', async ({ page }) => {
    test.setTimeout(SCENE_APPROVAL_TIMEOUT_MS);
    const serviceUrl = requireEnvironment('E2E_SERVICE_URL');
    const serviceJson = serviceJsonFor(serviceUrl);
    const agentOrigin = agentOriginOf(serviceUrl);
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
      const sent = await sendBrowserMessage(page, agentOrigin, tryOnOutfitSentence(outfit), 'The approval turn');
      const threadId = sent.receipt.conversation_id;
      const committed = await proposedActionFor(
        page, serviceUrl, headers, threadId, sent.receipt.assistant_message_id, 'The approval action',
      );
      const actionId = committed.action.action_id;
      expect(committed.action.kind).toBe('vto.start');
      expect(committed.action.status).toBe('proposed');
      expect(committed.action.credit_cost).toBe(1);
      expect(committed.action.gate_seq).toBeGreaterThan(0);
      expect(committed.action.expires_at).toEqual(expect.any(String));
      expect(committed.action.selection).toBeTruthy();

      const open = await openActionSummaries(page.request, serviceUrl, headers, [threadId]);
      expect(open.status).toBe(200);
      expect(open.open).toContainEqual(expect.objectContaining({
        conversation_id: threadId,
        action_id: actionId,
        approval_id: committed.part.approval_id,
        kind: 'vto.start',
      }));

      const decision = await decideThroughCard(page, 'Allow', actionId, 'The VTO approval card');
      expect(decision.status).toBe(200);
      expect(decision.view).toBeDefined();
      expect(['confirmed', 'processing', 'succeeded', 'failed']).toContain(decision.view?.status);

      const settled = await waitForAction(
        page.request, serviceUrl, headers, actionId,
        (candidate) => candidate.status === 'succeeded' || candidate.status === 'failed',
        { timeout: AGENT_WORKER_WAIT_MS, description: 'The real VTO worker must settle the approved action' },
      );
      expect(settled.status, 'the real provider-backed VTO generation completes').toBe('succeeded');
      expect(settled.receipt).not.toBeNull();
      const receipt = settled.receipt ?? {};
      expect(typeof receipt.generation_id).toBe('string');
      expect(typeof receipt.image_id, 'the completed generation receipt carries its image id').toBe('string');
      const generationId = receipt.generation_id as string;
      captured.push({ kind: 'outfit_generation', id: generationId });

      const generations = await listGenerations(page, serviceUrl, headers);
      expect(generations.total, 'exactly one generation exists after one Allow').toBe(baselineGenerations + 1);
      expect(generations.generations.find((generation) => generation.id === generationId)?.status).toBe('Complete');
      expect(await dailyCredits(page, serviceUrl, headers), 'exactly one daily credit is charged').toBe(baselineCredits - 1);

      // A duplicate Allow hits the same terminal action row: 200, same receipt, no second effect.
      const duplicate = await decideAction(page.request, serviceUrl, headers, actionId, {
        approval_id: committed.part.approval_id,
        decision: 'allow',
      });
      expect(duplicate.status).toBe(200);
      const duplicateView = parseActionView(duplicate.body, 'The duplicate Allow');
      expect(duplicateView.status).toBe('succeeded');
      expect(duplicateView.receipt).toEqual(settled.receipt);
      expect((await listGenerations(page, serviceUrl, headers)).total).toBe(baselineGenerations + 1);
      expect(await dailyCredits(page, serviceUrl, headers)).toBe(baselineCredits - 1);

      // Deleting the chat retires only open proposals: the completed effect, its receipt,
      // the image and the charge survive and the owner can still read the action row.
      const deleted = await deleteThread(page.request, serviceUrl, headers, threadId);
      expect(deleted.status).toBe(200);
      const deleteAnswer = parseDeleteThreadAnswer(deleted.body, 'DELETE after the approved action');
      expect(deleteAnswer.outcome).toBe('deleted');
      expect(deleteAnswer.thread_id).toBe(threadId);
      const afterDeleteAction = await getAction(page.request, serviceUrl, headers, actionId);
      expect(afterDeleteAction.status).toBe('succeeded');
      expect(afterDeleteAction.receipt).toEqual(settled.receipt);
      expect((await listGenerations(page, serviceUrl, headers)).total).toBe(baselineGenerations + 1);
      expect(await dailyCredits(page, serviceUrl, headers)).toBe(baselineCredits - 1);
      await expectFlatNotFound(
        await page.request.get(agentURLOf(serviceUrl, `/threads/${threadId}/messages`), {
          headers: { ...withAgentClientVersion(headers), Accept: 'application/json' },
        }),
        'the deleted conversation is no longer readable',
      );
      productResult = 'passed';
    } finally {
      await captureAllServiceEffectsBestEffort(page, serviceUrl, headers);
    }
  });
});

// ---------------------------------------------------------------------------------------------
// 3. Deny, then Change selection through a new selection_choice user message.
// ---------------------------------------------------------------------------------------------

test.describe('Service-owned action Deny and Change selection replace the current gate @regression @full-stack', () => {
  test.describe.configure({ retries: 0 });
  useAgentChatAttempt();

  test('denies one proposal, changes selection through a new user message and activates only the new gate', async ({ page }) => {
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
      const first = await sendBrowserMessage(page, agentOrigin, tryOnOutfitSentence(outfit), 'The Deny turn');
      const threadId = first.receipt.conversation_id;
      const firstGate = await proposedActionFor(
        page, serviceUrl, headers, threadId, first.receipt.assistant_message_id, 'The Deny action',
      );

      const denied = await decideThroughCard(page, 'Deny', firstGate.action.action_id, 'The Deny card');
      expect(denied.status).toBe(200);
      expect(denied.view?.status).toBe('declined');
      const deniedAction = await waitForAction(
        page.request, serviceUrl, headers, firstGate.action.action_id,
        (candidate) => candidate.status === 'declined',
        { timeout: AGENT_ACTION_WAIT_MS, description: 'The denied action is terminal declined' },
      );
      expect(deniedAction.decided_at).not.toBeNull();
      expect(deniedAction.terminal_at).not.toBeNull();
      expect((await listGenerations(page, serviceUrl, headers)).total).toBe(baselineGenerations);
      expect(await dailyCredits(page, serviceUrl, headers)).toBe(baselineCredits);

      // A new try-on turn registers a new proposed action with its own identity and sequence.
      const second = await sendBrowserMessage(page, agentOrigin, tryOnOutfitSentence(outfit), 'The change-selection turn');
      expect(second.receipt.conversation_id).toBe(threadId);
      const secondGate = await proposedActionFor(
        page, serviceUrl, headers, threadId, second.receipt.assistant_message_id, 'The second action',
      );
      expect(secondGate.action.action_id).not.toBe(firstGate.action.action_id);
      expect(secondGate.action.approval_id).not.toBe(firstGate.action.approval_id);
      expect(secondGate.action.gate_seq).toBeGreaterThan(firstGate.action.gate_seq);
      expect((await listGenerations(page, serviceUrl, headers)).total).toBe(baselineGenerations);
      expect(await dailyCredits(page, serviceUrl, headers)).toBe(baselineCredits);

      // Change selection is the #529 chooser sending a NEW user message with a
      // selection_choice part; it never revises the existing Service action.
      await serviceActionCard(page, secondGate.action.action_id)
        .getByRole('button', { name: CHANGE_SELECTION_LABEL, exact: true }).click();
      // StartVtoSelectionDialog is a focusable `role="group"` labelled by its heading,
      // not a role="dialog".
      const picker = page.getByRole('group', { name: CHANGE_SELECTION_DIALOG_NAME, exact: true });
      await expect(picker, 'Change selection opens the app-owned accessible picker group').toBeVisible();
      await picker.getByRole('tab', { name: 'Garments', exact: true }).click();
      const choice = picker.locator(`[data-testid="vto-garment-option-${garment.id}"]`).getByRole('checkbox');
      await expect(choice, 'the picker lists the attempt\'s garment').toBeEnabled({ timeout: AGENT_CARD_WAIT_MS });
      await choice.click();
      const selectionWait = page.waitForResponse((response) => {
        if (response.request().method() !== 'POST') return false;
        const url = new URL(response.url());
        return url.origin === agentOrigin && /^\/chat\/threads\/[^/]+\/messages$/.test(url.pathname);
      }, { timeout: AGENT_CARD_WAIT_MS });
      await picker.getByRole('button', { name: UPDATE_SELECTION_LABEL, exact: true }).click();
      const selectionResponse = await selectionWait;
      expect(selectionResponse.status(), 'the chooser sends a new user message admission').toBe(201);
      const selectionReceipt = parseAdmissionReceipt(await selectionResponse.json(), 'The selection_choice admission');
      expect(selectionReceipt.conversation_id).toBe(threadId);
      expect(selectionReceipt.reply_id).not.toBe(second.receipt.reply_id);
      const selectionBody = selectionResponse.request().postDataJSON() as { parent_id?: unknown; parts?: unknown };
      expect(selectionBody.parent_id, 'the selection message is parented under the card assistant message')
        .toBe(secondGate.message.message_id);
      if (!Array.isArray(selectionBody.parts)) throw new Error('The selection_choice admission carries no parts array');
      const sentChoice = selectionChoicePartsOf(selectionBody.parts as readonly UserMessagePart[]);
      expect(sentChoice, 'the picker sends exactly one visible selection_choice part').toHaveLength(1);
      expect(sentChoice[0].kind).toBe('vto.start');
      expect(sentChoice[0].payload).toEqual({ wearable_item_ids: [garment.id] });

      await waitForReplyTerminal(
        page.request, serviceUrl, headers, selectionReceipt.reply_id,
        { timeout: AGENT_REPLY_WAIT_MS, description: 'The changed-selection reply must settle' },
      );
      const history = await readThreadMessages(page.request, serviceUrl, headers, threadId);
      const choiceMessage = history.messages.find((message) => message.message_id === selectionReceipt.user_message_id);
      if (choiceMessage === undefined) throw new Error('The selection_choice user message was not stored');
      expect(selectionChoicePartsOf(choiceMessage.parts)).toEqual([sentChoice[0]]);

      // The old gate was retired before the new reply registered its action.
      const closed = await getAction(page.request, serviceUrl, headers, secondGate.action.action_id);
      expect(closed.status).toBe('cancelled');
      expect(closed.error_code).toBe('superseded_by_selection_change');
      const staleAllow = await decideAction(page.request, serviceUrl, headers, secondGate.action.action_id, {
        approval_id: secondGate.action.approval_id,
        decision: 'allow',
      });
      expect(staleAllow.status, 'the superseded card cannot be allowed').toBe(409);
      expect(errorCodeOf(staleAllow.body)).toBe('action_closed');

      const newGate = await proposedActionFor(
        page, serviceUrl, headers, threadId, selectionReceipt.assistant_message_id, 'The changed-selection action',
      );
      expect(newGate.action.action_id).not.toBe(secondGate.action.action_id);
      expect(newGate.action.approval_id).not.toBe(secondGate.action.approval_id);
      expect(newGate.action.gate_seq).toBeGreaterThan(secondGate.action.gate_seq);
      expect(newGate.action.selection).toMatchObject({ mode: 'items', count: 1 });
      expect((await listGenerations(page, serviceUrl, headers)).total).toBe(baselineGenerations);
      expect(await dailyCredits(page, serviceUrl, headers)).toBe(baselineCredits);

      // Only the new gate is actionable; Allow drives the Service effect with the new selection.
      const newCard = serviceActionCard(page, newGate.action.action_id);
      await expect(newCard.getByRole('button', { name: 'Allow', exact: true }),
        'the new action card exposes Allow').toBeVisible({ timeout: AGENT_CARD_WAIT_MS });
      await expect(page.getByRole('button', { name: 'Allow', exact: true }),
        'only the new action card exposes Allow').toHaveCount(1, { timeout: AGENT_CARD_WAIT_MS });
      const allowed = await decideThroughCard(page, 'Allow', newGate.action.action_id, 'The new gate card');
      expect(allowed.status).toBe(200);
      const settled = await waitForAction(
        page.request, serviceUrl, headers, newGate.action.action_id,
        (candidate) => candidate.status === 'succeeded' || candidate.status === 'failed',
        { timeout: AGENT_WORKER_WAIT_MS, description: 'The changed-selection VTO action must settle' },
      );
      expect(settled.status).toBe('succeeded');
      expect(settled.selection).toMatchObject({ mode: 'items', count: 1 });
      const generationId = settled.receipt?.generation_id;
      if (typeof generationId !== 'string') throw new Error('The changed-selection success receipt has no generation id');
      captured.push({ kind: 'outfit_generation', id: generationId });
      expect((await listGenerations(page, serviceUrl, headers)).total).toBe(baselineGenerations + 1);
      expect(await dailyCredits(page, serviceUrl, headers)).toBe(baselineCredits - 1);
      productResult = 'passed';
    } finally {
      await captureAllServiceEffectsBestEffort(page, serviceUrl, headers);
    }
  });
});

// ---------------------------------------------------------------------------------------------
// 4. Conversation delete retires the open proposal, blocks the stale Allow, cleanup receipts.
// ---------------------------------------------------------------------------------------------

test.describe('Conversation delete retires the open proposal and preserves effects cleanup and receipts @regression @full-stack', () => {
  test.describe.configure({ retries: 0 });
  useAgentChatAttempt();

  test('deletes a conversation with an open proposal, blocks the stale Allow and preserves effects and cleanup receipts', async ({ page }) => {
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
      const sent = await sendBrowserMessage(page, agentOrigin, tryOnOutfitSentence(outfit), 'The delete-turn proposal');
      const threadId = sent.receipt.conversation_id;
      const gate = await proposedActionFor(
        page, serviceUrl, headers, threadId, sent.receipt.assistant_message_id, 'The open action gate',
      );
      const thread: ThreadSummary = await getThread(page.request, serviceUrl, headers, threadId);
      expect(thread.latest_reply?.status, 'the completed reply alone would show no badge').toBe('complete');

      // List label precedence: an activated proposed action outranks the complete reply.
      const chats = page.getByRole('list', { name: 'Chats' });
      const title = thread.title ?? 'New chat';
      await reloadAndOpenStylist(page);
      await expect(chats, 'the conversation list shows the conversation').toContainText(title, { timeout: AGENT_CARD_WAIT_MS });
      await expect(chats, 'the open Service action outranks the complete reply in the row label')
        .toContainText('Waiting for your approval', { timeout: AGENT_CARD_WAIT_MS });

      // Fallback: when open-summaries fails the Client must not assert Waiting; it shows
      // the Agent label and a non-blocking error affordance, then recovers on refresh.
      let failSummaries = true;
      const summarizeRoute = async (route: Route): Promise<void> => {
        if (failSummaries && route.request().method() === 'POST'
          && new URL(route.request().url()).pathname === '/chat/actions/open-summaries') {
          await route.fulfill({
            status: 503,
            contentType: 'application/json',
            body: JSON.stringify({ error: 'service_unavailable' }),
          });
          return;
        }
        await route.continue();
      };
      await page.route('**/chat/actions/open-summaries', summarizeRoute);
      try {
        await reloadAndOpenStylist(page);
        await expect(chats, 'the list still shows the conversation when open-summaries fails').toContainText(title, {
          timeout: AGENT_CARD_WAIT_MS,
        });
        await expect(chats, 'a failed open-summaries must never render a false Waiting label')
          .not.toContainText('Waiting for your approval');
        failSummaries = false;
        await reloadAndOpenStylist(page);
        await expect(chats, 'the next successful list refresh restores Waiting for your approval')
          .toContainText('Waiting for your approval', { timeout: AGENT_CARD_WAIT_MS });
      } finally {
        await page.unroute('**/chat/actions/open-summaries', summarizeRoute);
      }

      // Delete through the official row menu and confirmation Dialog.
      await page.getByRole('button', { name: `Chat actions for ${title}`, exact: true }).click();
      await page.getByRole('menuitem', { name: 'Delete', exact: true }).click();
      const dialog = page.getByRole('dialog');
      await expect(dialog, 'row Delete opens the official confirmation Dialog').toBeVisible();
      const deleteWait = page.waitForResponse(agentResponseMatcher(agentOrigin, {
        method: 'DELETE',
        path: `/chat/threads/${threadId}`,
      }));
      await dialog.getByRole('button', { name: 'Delete chat', exact: true }).click();
      const deleteResponse = await deleteWait;
      expect(deleteResponse.status(), 'the confirmed Delete chat is admitted').toBe(200);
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
        await page.request.get(agentURLOf(serviceUrl, `/replies/${sent.receipt.reply_id}`), { headers: floorHeaders }),
        'GET the deleted thread reply',
      );

      // The deletion retired the open proposed action; the stale card cannot execute.
      const retired = await getAction(page.request, serviceUrl, headers, gate.action.action_id);
      expect(retired.status).toBe('cancelled');
      expect(retired.error_code).toBe('conversation_deleted');
      const staleAllow = await decideAction(page.request, serviceUrl, headers, gate.action.action_id, {
        approval_id: gate.action.approval_id,
        decision: 'allow',
      });
      expect(staleAllow.status, 'a stale Allow after conversation delete is refused').toBe(409);
      expect(errorCodeOf(staleAllow.body)).toBe('action_closed');
      expect(retired.receipt).toBeNull();
      expect((await listGenerations(page, serviceUrl, headers)).total).toBe(baselineGenerations);
      expect(await dailyCredits(page, serviceUrl, headers)).toBe(baselineCredits);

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
      // The footer may read the receipt list when it is opened or when it mounts. Catch
      // the response if the click issues one; otherwise branch on the list the API just
      // returned (the footer has already read its own copy).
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
      // Opening Cleanup issues replaces (unmounts) the `Chats` directory list, so the list
      // absence asserted above comes from the authoritative owner list read, never from a
      // text assertion on an unmounted locator. The footer container stays mounted.
      await expect(page.locator('[data-slot="cleanup-issues-footer"]'), 'the cleanup footer stays mounted')
        .toBeVisible();
      productResult = 'passed';
    } finally {
      await captureAllServiceEffectsBestEffort(page, serviceUrl, headers);
    }
  });
});

// ---------------------------------------------------------------------------------------------
// 5. Allow then cancel: the Service refunds at most once, or the worker success stands.
// ---------------------------------------------------------------------------------------------

test.describe('Service-owned action cancel after Allow refunds at most once @regression @full-stack', () => {
  test.describe.configure({ retries: 0 });
  useAgentChatAttempt();

  test('cancels an allowed VTO action and refunds at most once or records the worker success', async ({ page }) => {
    test.setTimeout(SCENE_APPROVAL_TIMEOUT_MS);
    const serviceUrl = requireEnvironment('E2E_SERVICE_URL');
    const serviceJson = serviceJsonFor(serviceUrl);
    const agentOrigin = agentOriginOf(serviceUrl);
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
      const sent = await sendBrowserMessage(page, agentOrigin, tryOnOutfitSentence(outfit), 'The cancellable turn');
      const threadId = sent.receipt.conversation_id;
      const gate = await proposedActionFor(
        page, serviceUrl, headers, threadId, sent.receipt.assistant_message_id, 'The cancellable action',
      );

      const allowed = await decideAction(page.request, serviceUrl, headers, gate.action.action_id, {
        approval_id: gate.action.approval_id,
        decision: 'allow',
      });
      expect(allowed.status).toBe(200);
      const allowedView = parseActionView(allowed.body, 'The Allow before cancel');
      expect(['confirmed', 'processing', 'succeeded']).toContain(allowedView.status);
      expect(await dailyCredits(page, serviceUrl, headers), 'Allow charges one credit in the same transaction')
        .toBe(baselineCredits - 1);

      // Race the owner cancel against the real SQS worker. The action row lock makes
      // exactly one outcome true: cancelled with one refund, or the worker success stands.
      const cancelled = await cancelAction(page.request, serviceUrl, headers, gate.action.action_id);
      if (cancelled.status === 200) {
        const cancelView = parseActionView(cancelled.body, 'The cancel answer');
        expect(cancelView.status).toBe('cancelled');
        const refunded = await waitForAction(
          page.request, serviceUrl, headers, gate.action.action_id,
          (candidate) => candidate.status === 'cancelled' && candidate.refund !== null,
          { timeout: AGENT_WORKER_WAIT_MS, description: 'The cancelled charged VTO action must record one refund' },
        );
        expect(refunded.refund?.amount).toBe(1);
        expect(refunded.credit_cost).toBe(1);
        expect(await dailyCredits(page, serviceUrl, headers), 'the single charged credit is refunded')
          .toBe(baselineCredits);
        const generations = await listGenerations(page, serviceUrl, headers);
        expect(generations.total).toBe(baselineGenerations + 1);
        const generation = generations.generations.find((candidate) => candidate.status === 'Failed');
        if (generation === undefined) throw new Error('The cancelled VTO action left no Failed generation');
        captured.push({ kind: 'outfit_generation', id: generation.id });
      } else {
        expect(cancelled.status, 'a worker success already terminal refuses cancel').toBe(409);
        expect(errorCodeOf(cancelled.body)).toBe('action_terminal');
        const terminal = await waitForAction(
          page.request, serviceUrl, headers, gate.action.action_id,
          (candidate) => candidate.status === 'succeeded' || candidate.status === 'failed',
          { timeout: AGENT_WORKER_WAIT_MS, description: 'The terminal action after a refused cancel' },
        );
        const generations = await listGenerations(page, serviceUrl, headers);
        expect(generations.total).toBe(baselineGenerations + 1);
        if (terminal.status === 'succeeded') {
          expect(terminal.refund).toBeNull();
          const generationId = terminal.receipt?.generation_id;
          if (typeof generationId !== 'string') throw new Error('The worker success carries no generation id');
          captured.push({ kind: 'outfit_generation', id: generationId });
          expect(generations.generations.find((candidate) => candidate.id === generationId)?.status).toBe('Complete');
          expect(await dailyCredits(page, serviceUrl, headers)).toBe(baselineCredits - 1);
        } else {
          // A worker terminal failure is the other terminal outcome: it refunds the charged
          // credit once and leaves a Failed generation, never a success receipt.
          const refunded = await waitForAction(
            page.request, serviceUrl, headers, gate.action.action_id,
            (candidate) => candidate.status === 'failed' && candidate.refund !== null,
            { timeout: AGENT_WORKER_WAIT_MS, description: 'The failed charged VTO action must refund once' },
          );
          expect(refunded.refund?.amount).toBe(1);
          expect(await dailyCredits(page, serviceUrl, headers)).toBe(baselineCredits);
          const generation = generations.generations.find((candidate) => candidate.status === 'Failed');
          if (generation === undefined) throw new Error('The failed VTO action left no Failed generation');
          captured.push({ kind: 'outfit_generation', id: generation.id });
        }
      }

      // One generation and one terminal action either way; a second cancel is refused.
      expect((await listGenerations(page, serviceUrl, headers)).total).toBe(baselineGenerations + 1);
      const secondCancel = await cancelAction(page.request, serviceUrl, headers, gate.action.action_id);
      expect(secondCancel.status, 'a terminal action cannot be cancelled again').toBe(409);
      expect(errorCodeOf(secondCancel.body)).toBe('action_terminal');
      const finalView = await getAction(page.request, serviceUrl, headers, gate.action.action_id);
      expect(['cancelled', 'succeeded', 'failed']).toContain(finalView.status);
      if (finalView.status === 'cancelled' || finalView.status === 'failed') {
        expect(finalView.refund?.amount).toBe(1);
        expect(await dailyCredits(page, serviceUrl, headers)).toBe(baselineCredits);
      } else {
        expect(finalView.refund).toBeNull();
        expect(await dailyCredits(page, serviceUrl, headers)).toBe(baselineCredits - 1);
      }
      productResult = 'passed';
    } finally {
      await captureAllServiceEffectsBestEffort(page, serviceUrl, headers);
    }
  });
});
