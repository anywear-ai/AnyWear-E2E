import { expect, login, test } from './support/fixtures.js';
import { fileURLToPath } from 'node:url';
import { createHash, randomUUID } from 'node:crypto';
import { ListTasksCommand, type ECSClient } from '@aws-sdk/client-ecs';
import type { Locator, Page, Request, Response } from '@playwright/test';
import { assertE2EExecution } from '../scripts/execution-guard.mjs';
import { requireEnvironment } from './support/account.js';
import { CLIENT_VERSION_HEADERS } from './support/client-version.js';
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
import {
  AGENT_APPROVAL_ROW_WAIT_MS,
  AGENT_CARD_WAIT_MS,
  AGENT_DECISION_WAIT_MS,
  AGENT_GENERATION_DELETABLE_WAIT_MS,
  AGENT_RECOVERY_SETTLED_WAIT_MS,
  AGENT_RUN_TERMINAL_WAIT_MS,
  AGENT_TOOL_FAILURE_WAIT_MS,
  AgentWaitFailure,
  agentOriginOf,
  agentResponseMatcher,
  assertAgentHealthy,
  replayChatTurn,
  runErrorTextsOfKind,
  runEventsOfKind,
  runRecoveredFacts,
  runToolCallIdsOfKind,
  settleCapturedGenerations,
  waitForAgentRunPage,
  waitForAgentRunTerminal,
  waitForPendingApproval,
  waitForRunFinishStatuses,
} from './support/agent-chat.js';
import {
  AGENT_ECS_CLUSTER,
  AGENT_ECS_SERVICE,
  AGENT_TASK_REPLACEMENT_WAIT_MS,
  AGENT_TASK_STOPPED_WAIT_MS,
  AgentTaskRefusal,
  agentEcsClient,
  agentTaskStopReason,
  observeRunningAgentTask,
  readAgentTask,
  stopAgentTask,
  waitForReplacementAgentTask,
  waitForStoppedAgentTask,
} from './support/agent-task.js';

/**
 * The chat agent inside the Beta release gate (#418).
 *
 * Three deployed scenes prove the claims the gate could not make before: an approval executes
 * exactly one effect, an agent task killed mid-run recovers with no second effect, and a tool
 * call the deployed Service refuses ends the run as a recorded tool failure with no effect. They
 * drive the deployed Client (`/stylist`, the `Approval needed` card) and observe the deployed
 * agent through its own public reads (`GET /chat/health`, `GET /chat/runs/{id}/events`,
 * `GET /chat/approvals`) plus the Service's own system of record (`GET /vto/generations`,
 * `GET /outfits`, `GET /users/me`). No CloudWatch grant, no ledger and no committed revision
 * file is involved: the evidence is the gate run and these reads.
 *
 * Why one file with `mode: 'serial'`: the agent service runs `desiredCount: 1`, so the recovery
 * scene takes the whole agent down for about a minute. The destructive stop must never overlap
 * another agent scenario, and no other `@regression` scenario touches `/chat`. Within the file
 * the approval scene runs first, then the kill, then the refused call.
 *
 * Every wait is a bounded `expect.poll` that states the behaviour it outlasts, never a latency
 * assertion. Every missing precondition — an unreadable agent health, an ungranted
 * `ecs:StopTask`, an ambiguous task target, a kill window that closed — is a named refusal or a
 * named failure, never a skip and never a pass: `AnyWear-E2E/AGENTS.md` requires a required CI
 * gate to fail clearly instead of silently skipping.
 */

test.describe.configure({ mode: 'serial' });

const uploadFixture = fileURLToPath(new URL('./fixtures/dummy.png', import.meta.url));

/**
 * The try-on sentence the planner routes to `start_vto`.
 *
 * The routing decision is a regular expression, not the model: `createRegistryPlanner` maps
 * `/试穿|try\s*on|\bvto\b|virtual\s*try/` to `{kind: 'start_vto'}`, and only the answer step calls
 * the model. So the approval is deterministic, and a changed planner contract must fail this
 * scenario naming it rather than turn into a skip.
 */
const TRY_ON_SENTENCE = 'Please try on the outfit I saved.';

/** The card's own words (`AnyWear-Client/src/components/stylist/ApprovalCard.tsx`). */
const APPROVAL_HEADING = 'Approval needed';
const APPROVAL_TOOL = 'start_vto wants to run.';
const APPROVED_SETTLED = 'Approved, waiting for the result';

/**
 * The Client's label for a tool error that followed an approval.
 *
 * `ToolCallCard` renders `Result unknown — check before acting` for that shape, because the wire
 * carries a result error but no receipt. The scene asserts the failure is shown as a tool
 * failure, not as a failed reply: the match is on the label's leading words so the explanatory
 * tail can be reworded without moving the assertion.
 */
const TOOL_FAILURE_LABEL = 'Result unknown';

/** The scene budgets from #418's `### Bounds`; the waits inside each scene are narrower. */
const SCENE_APPROVAL_TIMEOUT_MS = 600_000;
const SCENE_RECOVERY_TIMEOUT_MS = 900_000;
const SCENE_REFUSED_TIMEOUT_MS = 600_000;

/**
 * The bound on the one ECS read a missed kill window attaches (AC 9).
 *
 * It is the same read bound `tests/support/agent-task.ts` uses for its own ECS reads. The read
 * is only reached after the scenario has already recorded its named failure, so it never
 * extends a passing scene.
 */
const MISSED_WINDOW_ECS_READ_TIMEOUT_MS = 30_000;

/** The bound on a run parked `awaiting_grant` advancing after the wake re-posts its turn. */
const GRANT_WAKE_WAIT_MS = 120_000;

interface WardrobeItem {
  id: string;
  name: string | null;
  category: string;
  taggingStatus: string;
  taggingStateVersion: number;
  archivedAt: string | null;
}

/**
 * One outfit as both composition paths' read model reports it.
 *
 * `generationCount` is the outfit's own `outfit_generations` row count, so the attempt states
 * what happened to its one outfit without asking for an endpoint the Client never calls.
 */
interface Outfit {
  id: string;
  name: string | null;
  wearableItems: { id: string }[];
  latestGeneration: { id: string; status: string } | null;
  look: { generationId: string; url: string | null } | null;
  generationCount: number;
}

/** One row of the Service's own VTO history read. */
interface Generation {
  id: string;
  status: string;
  imageId: string | null;
}

interface GenerationList {
  generations: Generation[];
  total: number;
}

/** The room `GET /fitting-rooms` opened; the scenarios create no room. */
interface FittingRoom {
  id: string;
  name: string;
  isDefault: boolean;
  itemCount: number;
}

/** A Service response predicate scoped to one origin, for one method and path. */
type ServiceJson = (criteria: { method: string; path?: string }) => ReturnType<typeof serviceResponseMatcher>;

/** The Service response predicate every waiter in this file uses. */
function serviceJsonFor(serviceUrl: string): ServiceJson {
  const serviceOrigin = serviceOriginOf(serviceUrl);
  return (criteria) => serviceResponseMatcher(serviceOrigin, criteria);
}

/** The attempt's bearer header plus the committed Client floor, for one direct Service read. */
function serviceHeaders(authorization: string | undefined): Record<string, string> {
  if (!authorization) throw new Error('The attempt has no bearer token for its direct Service reads');
  return { ...CLIENT_VERSION_HEADERS, Authorization: authorization };
}

/**
 * The caller's daily credit balance, read straight from the profile endpoint.
 *
 * It is read before the first paid step of every attempt, so a pre-existing debit can never be
 * mistaken for one this attempt made, and read again after, so "one credit" is a delta against
 * the attempt's own baseline.
 */
async function dailyCredits(page: Page, serviceUrl: string, headers: Record<string, string>): Promise<number> {
  const response = await page.request.get(`${serviceUrl}/users/me`, { headers });
  expect(response.status()).toBe(200);
  return Number((await readServiceJson<{ dailyCredits: number }>(response)).dailyCredits);
}

/** The caller's VTO history, through the Service's own read. */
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

/** One outfit's read model, including its own `generationCount`. */
async function readOutfit(
  page: Page,
  serviceUrl: string,
  headers: Record<string, string>,
  outfitId: string,
): Promise<Outfit> {
  const response = await page.request.get(`${serviceUrl}/outfits/${outfitId}`, { headers });
  expect(response.status()).toBe(200);
  return readServiceJson<Outfit>(response);
}

/**
 * Create one garment through the real Client wardrobe flow and wait for auto-tagging to reach
 * terminal `ready`.
 *
 * Auto-tagging names the item, so the item's own terminal body carries the label the Fitting
 * Room's `Wardrobe` area lists; `ready` is also what gives the item the stored image the add
 * path requires. The flow is the same one `tests/vto.spec.ts` drives and stays local to the
 * spec: it is the Client's own surface, and no other file needs it.
 */
async function uploadTaggedGarment(
  page: Page,
  serviceUrl: string,
  serviceJson: ServiceJson,
  headers: Record<string, string>,
): Promise<{ id: string; label: string }> {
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
  const label = latestItem?.name || latestItem?.category || 'wardrobe item';
  return { id: accepted.itemId, label };
}

/**
 * Open the Fitting Room and return the room the page opened.
 *
 * `GET /fitting-rooms` is the creating read, so entering the tab creates no room of the
 * attempt's own; the default room is first in the Service's order and renders the two named
 * areas this scene uses.
 */
async function openFittingRoom(page: Page, serviceJson: ServiceJson): Promise<FittingRoom> {
  const roomsResponse = page.waitForResponse(serviceJson({ method: 'GET', path: '/fitting-rooms' }));
  await page.goto('/fitting-room');
  await expect(page.getByRole('heading', { name: 'Fitting Room', level: 1 })).toBeVisible();
  const response = await roomsResponse;
  expect(response.status()).toBe(200);
  const { fittingRooms } = await readServiceJson<{ fittingRooms: FittingRoom[] }>(response);
  expect(fittingRooms.length).toBeGreaterThanOrEqual(1);
  const [opened] = fittingRooms;
  expect(opened.isDefault).toBe(true);
  await expect(page.getByRole('region', { name: 'To try on' }).getByRole('heading', { name: 'To try on', level: 2 })).toBeVisible();
  return opened;
}

/** The room's `To try on` region: the staged list, its ticks and its removal control. */
function toTryOnArea(page: Page) {
  return page.getByRole('region', { name: 'To try on' });
}

/**
 * Stage one piece in `To try on` and tick it there.
 *
 * Staging is the `Wardrobe` area's own tile (`Add <name> to try on`) and ticks nothing; the
 * tick is the `To try on` area's toggle (`Select <name>`), and the `N / 5` counter says the tick
 * sits inside the per-try-on bound.
 */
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
  await expect(toTryOnArea(page).getByRole('button', { name: `Selected ${label}`, exact: true }))
    .toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('to-try-on-counter')).toHaveText('1 / 5');
}

/**
 * Save one outfit in the Fitting Room without rendering it, and return its read model.
 *
 * The agent needs exactly one owner outfit to resolve, and the save path is the metered-free
 * composition: `Try it on now (1 credit)` off, then `Save outfit` answers the outfit's read
 * model, which must be the never-generated state (`generationCount: 0`, no look) with exactly
 * the one member the attempt uploaded. The scenarios therefore start from one outfit of exactly
 * this member and no generation, which is what makes the later "one effect" a delta the attempt
 * can attribute to itself.
 */
async function saveOneOutfit(
  page: Page,
  serviceJson: ServiceJson,
  garment: { id: string; label: string },
): Promise<Outfit> {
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
  expect(outfit.latestGeneration).toBeNull();
  expect(outfit.look).toBeNull();
  return outfit;
}

/**
 * Open the chat surface the release candidate ships: the top row's `Ask Stylist` entry.
 *
 * The entry is the only way in the design names, so the scene presses it rather than navigating
 * to the route directly; the route assertion is what makes the entry's destination part of the
 * evidence.
 */
async function openStylist(page: Page): Promise<void> {
  const entry = page.getByRole('link', { name: 'Ask Stylist', exact: true });
  await expect(entry).toBeVisible();
  await entry.click();
  await expect(page).toHaveURL((url) => url.pathname === '/stylist');
  await expect(page.getByLabel('Chat message')).toBeVisible();
}

/** One chat turn the attempt sent, and what the stream's acceptance answered. */
interface SentTurn {
  readonly chatStatus: number;
  /** The client request id the Client sent; it is what wakes the same run after a park. */
  readonly clientRequestId: string | undefined;
  readonly conversationId: string | undefined;
}

/**
 * Send one try-on sentence and wait for the stream's acceptance.
 *
 * The `POST /chat` answer is a `text/event-stream`, so the predicate is the agent's own (the
 * Service's JSON predicate would never match it). The client request id is read off the request
 * body: the agent resolves the same id for a replay, and a run parked `awaiting_grant` is woken
 * by re-posting it.
 */
async function sendTryOnTurn(page: Page, agentOrigin: string): Promise<SentTurn> {
  const sent: { clientRequestId?: string; conversationId?: string } = {};
  const recordChatTurn = (request: Request) => {
    if (request.method() !== 'POST') return;
    const url = new URL(request.url());
    if (url.origin !== agentOrigin || url.pathname !== '/chat') return;
    let body: unknown;
    try { body = request.postDataJSON(); } catch { return; }
    if (typeof body !== 'object' || body === null) return;
    const record = body as { id?: unknown; conversationId?: unknown };
    if (typeof record.id === 'string') sent.clientRequestId = record.id;
    if (typeof record.conversationId === 'string') sent.conversationId = record.conversationId;
  };
  page.on('request', recordChatTurn);
  try {
    await page.getByLabel('Chat message').fill(TRY_ON_SENTENCE);
    // The attempt's first paid-capable step: the guard refuses a write outside the protected
    // main Beta dispatch before the turn that can spend a credit is sent. It runs before the
    // response waiter exists, so a refusal cannot leave a waiter behind.
    assertE2EExecution();
    const accepted = page.waitForResponse(agentResponseMatcher(agentOrigin, { method: 'POST', path: '/chat' }));
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    return {
      chatStatus: (await accepted).status(),
      clientRequestId: sent.clientRequestId,
      conversationId: sent.conversationId,
    };
  } finally {
    page.off('request', recordChatTurn);
  }
}

/** The approval card the stream rendered, and the run its approval row names. */
interface RenderedApproval {
  readonly card: Locator;
  readonly approvalId: string;
  readonly runId: string;
}

/**
 * Assert the approval the stream rendered, then resolve the run behind it.
 *
 * The card is produced from the stream (`tool-approval-request`), and the card's
 * `data-approval-id` is the id its decision is addressed to. `GET /chat/approvals` is the
 * owner-facing read that names the run behind that approval, so the run id comes from there and
 * its `tool_name` must be the tool the card named. A card whose id is not listed fails by name:
 * the decision would be unaddressable, and reading the run page would be impossible.
 */
async function readRenderedApproval(
  page: Page,
  serviceUrl: string,
  headers: Record<string, string>,
): Promise<RenderedApproval> {
  const card = page.locator('[data-approval-id]');
  await expect(card, 'the stream must render exactly one approval card').toHaveCount(1, { timeout: AGENT_CARD_WAIT_MS });
  await expect(card).toContainText(APPROVAL_HEADING);
  await expect(card).toContainText(APPROVAL_TOOL);
  await expect(card.getByRole('button', { name: 'Approve', exact: true })).toBeEnabled();
  await expect(card.getByRole('button', { name: 'Deny', exact: true })).toBeEnabled();
  const approvalId = await card.getAttribute('data-approval-id');
  if (approvalId === null || approvalId === '') {
    throw new AgentWaitFailure('The rendered approval card carries no data-approval-id, so no decision is addressable');
  }
  const approval = await waitForPendingApproval(page.request, serviceUrl, headers, approvalId, {
    timeout: AGENT_APPROVAL_ROW_WAIT_MS,
    description: 'The approval the Agent rendered must be listed by the deployed approvals read',
  });
  expect(approval.toolName, 'the listed approval must be the tool the card named').toBe('start_vto');
  return { card, approvalId, runId: approval.runId };
}

/**
 * Press `Approve` and prove the decision was accepted exactly once.
 *
 * The client sends one decision per press and never retries, so the scene records every
 * `POST /chat/approvals/{id}` the page issued and requires exactly one, answered `202`, for the
 * card's own id. The card settling on `Approved, waiting for the result` is the Client's own
 * report that the 202 arrived.
 */
async function approveOnce(
  page: Page,
  agentOrigin: string,
  rendered: RenderedApproval,
): Promise<void> {
  const decisions: { approvalId: string; status: number }[] = [];
  const recordDecision = (response: Response) => {
    if (response.request().method() !== 'POST') return;
    const url = new URL(response.url());
    if (url.origin !== agentOrigin) return;
    const match = /^\/chat\/approvals\/([0-9a-fA-F-]{36})$/.exec(url.pathname);
    if (match === null) return;
    decisions.push({ approvalId: match[1], status: response.status() });
  };
  page.on('response', recordDecision);
  try {
    await rendered.card.getByRole('button', { name: 'Approve', exact: true }).click();
    await expect(rendered.card, 'the card must settle on the accepted decision')
      .toContainText(APPROVED_SETTLED, { timeout: AGENT_DECISION_WAIT_MS });
  } finally {
    page.off('response', recordDecision);
  }
  expect(decisions, 'exactly one decision must be sent, and it must answer 202')
    .toEqual([{ approvalId: rendered.approvalId, status: 202 }]);
}

/**
 * Archive one wardrobe item through the deployed Service and read the archive back.
 *
 * The refused-tool-call scene arranges the degradation this way: the approved outfit's only
 * member becomes unavailable between the card and the decision, so the approved `start_vto`
 * dispatch meets the Service's own typed refusal before any credit is charged. The read-back is
 * the guard that the refusal was caused by the arrangement and not by a malformed request.
 */
async function archiveWardrobeItem(
  page: Page,
  serviceUrl: string,
  headers: Record<string, string>,
  itemId: string,
): Promise<WardrobeItem> {
  const archived = await page.request.post(`${serviceUrl}/wardrobe/items/${itemId}/archive`, { headers, data: {} });
  expect(archived.status(), 'archiving the attempt\'s own member must be accepted').toBe(200);
  const readBack = await page.request.get(`${serviceUrl}/wardrobe/items/${itemId}`, { headers });
  expect(readBack.status()).toBe(200);
  return readServiceJson<WardrobeItem>(readBack);
}

/** One generation's current status, through the Service's own status read. */
async function generationStatus(
  page: Page,
  serviceUrl: string,
  headers: Record<string, string>,
  generationId: string,
): Promise<string> {
  const response = await page.request.get(`${serviceUrl}/vto/generations/${generationId}`, { headers });
  expect(response.status()).toBe(200);
  return (await readServiceJson<{ status: string }>(response)).status;
}

/** The agent service's task ARNs in one desired state, through one bounded `ListTasks` read. */
async function listAgentTaskArns(ecs: ECSClient, desiredStatus: 'RUNNING' | 'STOPPED'): Promise<string[]> {
  const answer = await ecs.send(new ListTasksCommand({
    cluster: AGENT_ECS_CLUSTER,
    serviceName: AGENT_ECS_SERVICE,
    desiredStatus,
  }), { requestTimeout: MISSED_WINDOW_ECS_READ_TIMEOUT_MS });
  return (answer.taskArns ?? []).filter((arn): arn is string => typeof arn === 'string' && arn.length > 0);
}

/**
 * What ECS reports about the agent task, for the named "kill window was missed" failure (AC 9).
 *
 * A run that settles before the drill can stop the task is a named failure, and it must carry
 * the task's `stoppedReason` when there is one. One bounded read answers it: the service's
 * running and stopped tasks, then the first listed one described — a stopped task's own
 * `stoppedReason` and stop instant, or, when no stopped task is observable, the explicit state
 * (the task is still `RUNNING` at `startedAt`, so no `stoppedReason` exists) plus its ARN. It
 * never throws: the scenario has already decided it is red, so a refused or failing ECS read is
 * appended to the named reason rather than replacing it.
 */
async function missedKillWindowEvidence(ecs: ECSClient): Promise<string> {
  try {
    const [runningArns, stoppedArns] = await Promise.all([
      listAgentTaskArns(ecs, 'RUNNING'),
      listAgentTaskArns(ecs, 'STOPPED'),
    ]);
    if (stoppedArns.length > 0) {
      const task = await readAgentTask(ecs, stoppedArns[0]);
      // `ListTasks` does not order the ARNs, so the read names the first returned and, when
      // several are retained, says how many there are instead of claiming this is the latest.
      const scope = stoppedArns.length === 1
        ? 'the stopped task'
        : `one of ${stoppedArns.length} stopped tasks (ECS does not order them)`;
      return `ECS reports ${scope}: ${task.taskArn} (${task.lastStatus ?? 'unread'}, `
        + `stoppedAt ${task.stoppedAt ?? 'unread'}, `
        + `stoppedReason ${task.stoppedReason === null ? 'absent' : JSON.stringify(task.stoppedReason)})`;
    }
    if (runningArns.length > 0) {
      const task = await readAgentTask(ecs, runningArns[0]);
      return `no stopped task is observable: ${task.taskArn} is still ${task.lastStatus ?? 'unread'} `
        + `(startedAt ${task.startedAt ?? 'unread'}), so no stoppedReason exists`;
    }
    return `no task is observable for service ${AGENT_ECS_SERVICE} in cluster ${AGENT_ECS_CLUSTER}, `
      + 'so no stoppedReason exists';
  } catch (error) {
    return 'the ECS read that would attach the stop evidence failed '
      + `(${error instanceof Error ? error.message : String(error)})`;
  }
}

/**
 * One attempt's setup and teardown, registered by every scenario's describe block.
 *
 * Setup order is the cleanup contract's: register the cleanup operation, prove the deployed
 * agent is readable, then sign in and bind the owner subject. Teardown finalizes the attempt's
 * own scope whatever the product assertion reported, and the worker-lease fixture disposes of
 * the identity afterwards.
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
    // The agent must be readable before the conversation exists: an unreachable agent is a
    // named refusal at the precondition, not a conversation that hangs or a skipped scene.
    await assertAgentHealthy(page.request, serviceUrl);
    const authorized = page.waitForRequest(request => new URL(request.url()).pathname === '/users/me'
      && request.headers().authorization !== undefined);
    await login(page, workerAccount);
    authorization = (await authorized).headers().authorization;
    if (!authorization) throw new Error('Sign-in did not capture the bearer session the agent reads require');
    if (!workerAccount.subject) throw new Error('Login did not capture the confirmed Cognito subject');
    await teardown.bindOwner(workerAccount.subject);
  });

  // Playwright requires the first hook argument to destructure fixtures. This teardown needs
  // the page only for the generation reader below.
  test.afterEach(async ({ page }, testInfo) => {
    if (!teardown) return;
    if (productResult === 'skipped') {
      productResult = testInfo.status === testInfo.expectedStatus ? 'skipped' : 'failed';
    }
    for (const { kind, id } of captured) teardown.capture(kind, id);
    // A generation the attempt's tool call created cannot be deleted while it is `Pending` or
    // `Processing` (`DELETE /vto/generations/{id}` answers 409), so the attempt waits for it to
    // become deletable inside its own budget before the deletes run. A generation that never
    // settles is left to the honest record: the delete is refused, the reference reads back
    // `present`, and the separate teardown gate fails instead of silently skipping the resource.
    const generationIds = captured.filter((ref) => ref.kind === 'outfit_generation').map((ref) => ref.id);
    if (generationIds.length > 0 && authorization) {
      const headers = serviceHeaders(authorization);
      const settled = await settleCapturedGenerations(
        generationIds,
        { readStatus: (generationId) => generationStatus(page, requireEnvironment('E2E_SERVICE_URL'), headers, generationId) },
        {
          timeout: AGENT_GENERATION_DELETABLE_WAIT_MS,
          description: 'The generation the approved tool call created must become deletable',
        },
      );
      if (!settled.settled) process.stderr.write(`${settled.reason ?? 'the generation did not settle'}\n`);
    }
    const result = await teardown.finalize(productResult, authorization);
    if (quarantinesScope(result.teardown_result)) {
      expect(result.scope_state, result.quarantine_reason ?? 'teardown quarantined its scope').toBe('quarantined');
      throw new Error(`Teardown gate failed (${result.teardown_result}): ${result.quarantine_reason ?? 'unknown'}`);
    }
  });
}

// One cleanup operation per scenario: each test registers its own attempt scope, so the three
// scenarios in this file never share a scope or a lease generation. A renamed test fails here
// instead of silently reusing another scenario's scope.
const ATTEMPT_SCOPES = new Map([
  ['accepts one approval and executes exactly one effect',
    'agent-chat.spec.ts::approval-executes-one-effect'],
  ['recovers from a killed agent task with no second effect',
    'agent-chat.spec.ts::agent-task-killed-mid-run'],
  ['records a refused tool call with no effect',
    'agent-chat.spec.ts::refused-tool-call-no-effect'],
]);

// The attempt's own state, shared by the three serial scenarios' hooks.
let teardown: DirectTeardown | undefined;
// The bearer header this attempt authenticated with; never persisted.
let authorization: string | undefined;
// The refs captured as they were created, replayed into the attempt's own teardown.
let captured: ResourceRef[] = [];
let productResult: ProductResult = 'skipped';

// A stable numeric lease generation per attempt keeps a retry on a fresh lease fence while
// staying reproducible within one attempt.
const leaseGenerationFor = (seed: string) => (parseInt(createHash('sha256').update(seed).digest('hex').slice(0, 6), 16) % 2_000_000) + 1;

test.describe('Stylist chat approval executes one effect @regression @full-stack', () => {
  // Each attempt spends one real VTO generation and one approval: a failed attempt must not be
  // repeated automatically; a leftover is resolved by the reconcile operation within its bound.
  test.describe.configure({ retries: 0 });
  useAgentChatAttempt();

  test('accepts one approval and executes exactly one effect', async ({ page }) => {
    // The bound covers the approval card, the decision, the run's terminal status and the
    // teardown's own generation wait; it is a ceiling on the platform's convergence, not a
    // latency SLA.
    test.setTimeout(SCENE_APPROVAL_TIMEOUT_MS);

    const serviceUrl = requireEnvironment('E2E_SERVICE_URL');
    const serviceJson = serviceJsonFor(serviceUrl);
    const agentOrigin = agentOriginOf(serviceUrl);
    const headers = serviceHeaders(authorization);

    // Confirm the baseline before the first paid side effect: the scenario asserts exactly one
    // debit from this value, so a pre-existing debit cannot be mistaken for its own.
    const baselineCredits = await dailyCredits(page, serviceUrl, headers);
    expect(Number.isInteger(baselineCredits)).toBe(true);
    expect(baselineCredits).toBeGreaterThan(0);

    // One garment, then one saved outfit of exactly that member and no generation: the agent
    // has exactly one owner outfit to resolve, and the later generation count is a delta.
    const garment = await uploadTaggedGarment(page, serviceUrl, serviceJson, headers);
    captured.push({ kind: 'wardrobe_item', id: garment.id });
    const outfit = await saveOneOutfit(page, serviceJson, garment);
    captured.push({ kind: 'outfit', id: outfit.id });

    await openStylist(page);
    const turn = await sendTryOnTurn(page, agentOrigin);
    expect(turn.chatStatus, 'the chat turn must be accepted as a stream').toBe(200);
    expect(turn.clientRequestId, 'the Client must send a client request id for its turn').toBeTruthy();

    const rendered = await readRenderedApproval(page, serviceUrl, headers);
    await approveOnce(page, agentOrigin, rendered);

    const run = await waitForAgentRunTerminal(page.request, serviceUrl, headers, rendered.runId, {
      timeout: AGENT_RUN_TERMINAL_WAIT_MS,
      description: 'The approved run must reach a terminal status',
    });
    // The attempt's generation list is read, and every observed row captured, before any
    // assertion can throw: on a red result the teardown must still dispose of the rows and their
    // objects, and a finish-shape failure must not leave them behind.
    const generations = await listGenerations(page, serviceUrl, headers);
    for (const generation of generations.generations) captured.push({ kind: 'outfit_generation', id: generation.id });
    expect(run.status, 'an approved tool call that succeeded ends the run as a success').toBe('succeeded');
    // The approval interrupts the stream, so the run's own event page carries two `finish`
    // frames: the park's `waiting_approval`, then the resumed tail's terminal `succeeded`. The
    // resumed drive writes the terminal row before the bridge appends its `finish` chunk, so a
    // page read at the instant the run turns terminal can miss that last event; the statuses are
    // therefore read through a bounded poll, not from this snapshot. Its returned page is the
    // one whose `error` frames are asserted below.
    const finished = await waitForRunFinishStatuses(
      page.request,
      serviceUrl,
      headers,
      rendered.runId,
      ['waiting_approval', 'succeeded'],
      { description: 'The approval stream must publish its park and terminal finish frames' },
    );
    expect(runEventsOfKind(finished, 'error'), 'a succeeded run carries no error frame').toHaveLength(0);

    // Exactly one effect, read from the Service's own system of record: one generation row for
    // the attempt, one credit below the attempt's baseline, and one row on the attempt's own
    // outfit. Never two.
    expect(generations.total, 'the approved tool call executes exactly one effect').toBe(1);
    expect(generations.generations).toHaveLength(1);
    expect(await dailyCredits(page, serviceUrl, headers), 'exactly one credit is spent by the attempt')
      .toBe(baselineCredits - 1);
    const outfitAfter = await readOutfit(page, serviceUrl, headers, outfit.id);
    expect(outfitAfter.generationCount, 'the attempt\'s one outfit gains exactly one generation row').toBe(1);
    expect(outfitAfter.wearableItems.map((item) => item.id)).toEqual([garment.id]);

    // The product assertion stands on its own; teardown runs separately in afterEach.
    productResult = 'passed';
  });
});

test.describe('Agent task killed mid-run recovers with no second effect @regression @full-stack', () => {
  // A killed agent task plus a real VTO generation per attempt: no automatic retry.
  test.describe.configure({ retries: 0 });
  useAgentChatAttempt();

  test('recovers from a killed agent task with no second effect', async ({ page }) => {
    // The bound covers the approval, the kill window, the lease's remaining 60 s, the 15 s
    // sweep, one drive, the replacement task and the teardown's own generation wait.
    test.setTimeout(SCENE_RECOVERY_TIMEOUT_MS);

    const serviceUrl = requireEnvironment('E2E_SERVICE_URL');
    const serviceJson = serviceJsonFor(serviceUrl);
    const agentOrigin = agentOriginOf(serviceUrl);
    const headers = serviceHeaders(authorization);
    const runScope = requireEnvironment('E2E_CLEANUP_RUN_SCOPE');
    const stopReason = agentTaskStopReason(runScope);

    // Every red path between the stop and the one-row assertions must have the attempt's
    // generation rows registered, or the teardown finalizes without them and can report `passed`
    // while the rows and their S3 objects remain. A row is recorded once; a capture read that
    // fails is swallowed so the named failure being raised is still the message.
    const recordGenerations = (rows: readonly { readonly id: string }[]): void => {
      for (const generation of rows) {
        if (!captured.some((ref) => ref.kind === 'outfit_generation' && ref.id === generation.id)) {
          captured.push({ kind: 'outfit_generation', id: generation.id });
        }
      }
    };
    const captureGenerations = async (): Promise<void> => {
      try {
        recordGenerations((await listGenerations(page, serviceUrl, headers)).generations);
      } catch {
        // The named failure is what the attempt reports; a capture read failure must not mask it.
      }
    };

    const baselineCredits = await dailyCredits(page, serviceUrl, headers);
    expect(Number.isInteger(baselineCredits)).toBe(true);
    expect(baselineCredits).toBeGreaterThan(0);

    const garment = await uploadTaggedGarment(page, serviceUrl, serviceJson, headers);
    captured.push({ kind: 'wardrobe_item', id: garment.id });
    const outfit = await saveOneOutfit(page, serviceJson, garment);
    captured.push({ kind: 'outfit', id: outfit.id });

    await openStylist(page);
    const turn = await sendTryOnTurn(page, agentOrigin);
    expect(turn.chatStatus, 'the chat turn must be accepted as a stream').toBe(200);

    const rendered = await readRenderedApproval(page, serviceUrl, headers);

    // The task is observed while the run is parked, before the decision: discovery must not sit
    // inside the kill window, or the resumed drive can finish before the stop lands.
    const ecs = agentEcsClient();
    const observation = await observeRunningAgentTask(ecs);
    expect(observation.lastStatus).toBe('RUNNING');
    expect(observation.startedAt).toBeTruthy();

    await approveOnce(page, agentOrigin, rendered);

    // The stop goes out immediately after the 202, on the task observed while the run was
    // parked — no re-listing, so the stop cannot lose a race with discovery.
    await stopAgentTask(ecs, observation, stopReason);
    const stopped = await waitForStoppedAgentTask(ecs, observation, stopReason, {
      timeout: AGENT_TASK_STOPPED_WAIT_MS,
      description: 'The drill\'s task must reach STOPPED with the drill\'s reason',
    });
    // The run may already own the effect (a kill that lands after the tool call), and the
    // stoppedReason assertion and the recovery wait below can both fail.
    await captureGenerations();
    expect(stopped.stoppedReason ?? '', 'the stopped task carries the drill\'s own reason').toContain(stopReason);

    // From the stop, the legitimate recovery is the first eligible sweep after lease expiry: at
    // most 60 s of remaining lease + 15 s to the next pass + one drive, asserted at 180 s. A run
    // that settles with no `run_recovered` fact means the drive finished before the stop landed;
    // the poll throws that named "kill window was missed" failure at its first observation, with
    // the task's stop evidence attached, instead of waiting out the bound.
    const settled = await waitForAgentRunPage(page.request, serviceUrl, headers, rendered.runId, async (candidate) => {
      const recovered = runRecoveredFacts(candidate);
      if (recovered.length > 1) {
        await captureGenerations();
        throw new AgentWaitFailure(
          `The killed run ${rendered.runId} carries ${recovered.length} run_recovered facts; exactly one recovery is expected`,
        );
      }
      if (recovered.length === 1 && (candidate.terminal || candidate.status === 'awaiting_grant')) return true;
      if (candidate.terminal || (candidate.status !== 'running' && candidate.status !== 'waiting_children')) {
        await captureGenerations();
        throw new AgentWaitFailure(
          `The kill window was missed: the run settled ${candidate.status} before the stop produced a recovery. `
          + await missedKillWindowEvidence(ecs),
        );
      }
      return false;
    }, {
      timeout: AGENT_RECOVERY_SETTLED_WAIT_MS,
      intervals: [1_000, 2_000, 5_000],
      description: 'The killed run must settle from the recovery scan',
    });
    // The settled run can own the effect, and the assertions below — including the replacement
    // check and the wake path — must not leave it unregistered on a red result.
    await captureGenerations();
    const recovered = runRecoveredFacts(settled);
    expect(recovered, 'the recovery scan claims the expired lease exactly once').toHaveLength(1);
    expect(['running', 'waiting_children'], 'the claimed lease held a live run, so the stop landed inside it')
      .toContain(recovered[0].previousStatus);
    // The requirement's status class is exactly "terminal or `awaiting_grant`": every settled
    // status is written by one statement that clears the lease in the same row, so this is also
    // the proof that no lease lingers. It is deliberately not narrowed to a success status — the
    // recovery claim is carried by the single `run_recovered` fact above, this released lease and
    // the unchanged one effect below, not by the run's choice of terminal outcome.
    expect(settled.status === 'awaiting_grant' || settled.terminal, 'the settled run holds no lease')
      .toBe(true);

    // The fault was a task death the service healed from, not the agent being taken out of
    // service: ECS must run a replacement task. This is checked before any wake, because the
    // wake's re-post needs the replacement task serving the service.
    const replacement = await waitForReplacementAgentTask(ecs, observation.taskArn, {
      timeout: AGENT_TASK_REPLACEMENT_WAIT_MS,
      description: 'The agent service must show a replacement RUNNING task',
    });
    expect(replacement.taskArn, 'the replacement is a different task').not.toBe(observation.taskArn);
    expect(replacement.lastStatus).toBe('RUNNING');

    // One effect, unchanged across the recovery: the Service's own reads are the system of
    // record, not the agent's receipts or a frame count. The effect may not exist yet: the
    // corrected window allows the kill to land before the tool call, and a no-token recovered
    // drive parks `awaiting_grant` before dispatch, so the wake below executes the first effect.
    // Either outcome reads and captures every observed row before asserting, so a red result is
    // still disposable.
    if (settled.status === 'awaiting_grant') {
      // A run that parks for a fresh user token is woken by re-posting the same client request
      // id, and the wake re-targets the non-committed receipt under the new run token, so the
      // attempt still executes exactly one effect.
      if (!turn.clientRequestId) {
        throw new AgentTaskRefusal(
          'The recovered run parked awaiting_grant but the attempt did not capture the client request id the Client '
          + 'sent, so the run cannot be woken through its own replay path',
        );
      }
      const clientRequestId = turn.clientRequestId;
      // The wake can commit the first effect before any of its assertions run, so the attempt's
      // rows are registered when the wake returns and again if it fails; the status assertion
      // follows the capture.
      const advanced = await (async () => {
        try {
          const wakeStatus = await replayChatTurn(page.request, serviceUrl, headers, {
            id: clientRequestId,
            ...(turn.conversationId === undefined ? {} : { conversationId: turn.conversationId }),
            messages: [{ role: 'user', content: TRY_ON_SENTENCE }],
          }, AGENT_RUN_TERMINAL_WAIT_MS);
          expect(wakeStatus, 'the wake must be accepted as the run\'s own replay stream').toBe(200);
          return await waitForAgentRunPage(page.request, serviceUrl, headers, rendered.runId,
            (candidate) => candidate.terminal, {
              timeout: GRANT_WAKE_WAIT_MS,
              description: 'The parked run must advance after the wake re-posts its turn',
            });
        } finally {
          await captureGenerations();
        }
      })();
      expect(['succeeded', 'succeeded_with_tool_errors'], 'the woken run ends as a recorded success')
        .toContain(advanced.status);
      const afterWake = await listGenerations(page, serviceUrl, headers);
      recordGenerations(afterWake.generations);
      expect(afterWake.total, 'the attempt executes exactly one effect across the recovery and the wake').toBe(1);
      expect(afterWake.generations).toHaveLength(1);
      expect(await dailyCredits(page, serviceUrl, headers), 'the attempt spends exactly one credit across the wake')
        .toBe(baselineCredits - 1);
      const outfitAfterWake = await readOutfit(page, serviceUrl, headers, outfit.id);
      expect(outfitAfterWake.generationCount, 'the outfit carries exactly one generation row across the wake').toBe(1);
    } else {
      const generations = await listGenerations(page, serviceUrl, headers);
      // Capture every observed row before the assertion: the red result must be cleaned up too.
      recordGenerations(generations.generations);
      expect(generations.total, 'the recovery executes no second effect').toBe(1);
      expect(generations.generations).toHaveLength(1);
      expect(await dailyCredits(page, serviceUrl, headers), 'one credit, debit counted once')
        .toBe(baselineCredits - 1);
      const outfitAfter = await readOutfit(page, serviceUrl, headers, outfit.id);
      expect(outfitAfter.generationCount, 'the outfit\'s generation count is unchanged by the recovery').toBe(1);
    }

    // The product assertion stands on its own; teardown runs separately in afterEach.
    productResult = 'passed';
  });
});

test.describe('Stylist chat survives a refused tool call with no effect @regression @full-stack', () => {
  // One VTO-capable turn and one approval per attempt; no automatic retry.
  test.describe.configure({ retries: 0 });
  useAgentChatAttempt();

  test('records a refused tool call with no effect', async ({ page }) => {
    // The bound covers the approval card, the arrangement, the decision, the refusal, the run's
    // terminal status and the teardown. The refusal is a 4xx that the agent does not retry, so
    // no retry window is asserted.
    test.setTimeout(SCENE_REFUSED_TIMEOUT_MS);

    const serviceUrl = requireEnvironment('E2E_SERVICE_URL');
    const serviceJson = serviceJsonFor(serviceUrl);
    const agentOrigin = agentOriginOf(serviceUrl);
    const headers = serviceHeaders(authorization);

    const baselineCredits = await dailyCredits(page, serviceUrl, headers);
    expect(Number.isInteger(baselineCredits)).toBe(true);

    const garment = await uploadTaggedGarment(page, serviceUrl, serviceJson, headers);
    captured.push({ kind: 'wardrobe_item', id: garment.id });
    const outfit = await saveOneOutfit(page, serviceJson, garment);
    captured.push({ kind: 'outfit', id: outfit.id });

    // Every chat response of this attempt is recorded, so "no 5xx" is asserted over the whole
    // scene rather than over the one step that happens to be checked. The recorder is scoped to
    // the agent's own `/chat` paths on the shared origin, so an unrelated Service read on that
    // same origin cannot make the assertion red.
    const agentResponses: { method: string; path: string; status: number }[] = [];
    const recordAgentResponse = (response: Response) => {
      const url = new URL(response.url());
      if (url.origin !== agentOrigin) return;
      if (url.pathname !== '/chat' && !url.pathname.startsWith('/chat/')) return;
      agentResponses.push({ method: response.request().method(), path: url.pathname, status: response.status() });
    };
    page.on('response', recordAgentResponse);
    try {
      await openStylist(page);
      const turn = await sendTryOnTurn(page, agentOrigin);
      expect(turn.chatStatus, 'the chat turn must be accepted as a stream').toBe(200);

      const rendered = await readRenderedApproval(page, serviceUrl, headers);

      // The arrangement, between the card and the decision: archive the approved outfit's only
      // available member and read the archive back. The agent resolves the outfit at **dispatch
      // time** — after the approval, through `GET /outfits` and then `{outfit_id}` — so the
      // approved call meets an outfit with no available member and the Service's own Mode A path
      // refuses it with its typed 400 (`Outfit has no available wearable items`) before any credit
      // is charged. The read-back is the guard that the refusal was caused by this arrangement
      // and not by a malformed body. The scene asserts that the refusal arrived, not why: the
      // Service-answer status text on the tool error proves the Service answered, not why it
      // refused.
      const archived = await archiveWardrobeItem(page, serviceUrl, headers, garment.id);
      expect(archived.id).toBe(garment.id);
      expect(archived.archivedAt, 'the member must read back archived before the decision').not.toBeNull();
      const outfitBeforeDecision = await readOutfit(page, serviceUrl, headers, outfit.id);
      expect(outfitBeforeDecision.wearableItems.map((item) => item.id), 'the outfit holds the archived member only')
        .toEqual([garment.id]);
      expect(outfitBeforeDecision.generationCount, 'the outfit has no generation before the decision').toBe(0);

      await approveOnce(page, agentOrigin, rendered);

      // The refusal is observed within 15 s of the decision: a 4xx short-circuits the agent's
      // retry, so no retry window is asserted.
      await waitForAgentRunPage(page.request, serviceUrl, headers, rendered.runId,
        (candidate) => runEventsOfKind(candidate, 'tool-output-error').length === 1, {
          timeout: AGENT_TOOL_FAILURE_WAIT_MS,
          description: 'The refused tool call must be recorded as a tool error on the run\'s own stream',
        });

      const run = await waitForAgentRunTerminal(page.request, serviceUrl, headers, rendered.runId, {
        timeout: AGENT_RUN_TERMINAL_WAIT_MS,
        description: 'The run with a refused tool call must reach a terminal status',
      });
      // Capture any observed generation row before a stream assertion can throw, for the same
      // reason as the approval scene: a red result must still be disposed of by the teardown.
      // The arrangement expects none.
      const generations = await listGenerations(page, serviceUrl, headers);
      for (const generation of generations.generations) captured.push({ kind: 'outfit_generation', id: generation.id });
      expect(run.status, 'a refused tool call ends the run as a recorded tool failure, not as a failure')
        .toBe('succeeded_with_tool_errors');
      expect(runEventsOfKind(run, 'tool-output-error'), 'the stream carries exactly one tool error').toHaveLength(1);
      // The tool error must be the deployed Service's own answer, not the Agent's own pre-flight
      // path: the outfit is resolved at dispatch time, so nothing resolved would surface as
      // `no_saved_outfit` and never reach the Service. `ServiceCallError` builds the Service's
      // answer as exactly `the Service answered <status>`, so that shape is what proves the
      // refusal came from a tool call the deployed Service answered.
      const toolErrorTexts = runErrorTextsOfKind(run, 'tool-output-error');
      expect(toolErrorTexts, 'the one tool error carries the text the Agent wrote for it').toHaveLength(1);
      expect(toolErrorTexts[0], 'the tool error is the deployed Service\'s own refusal')
        .toMatch(/^the Service answered 4\d{2}$/);
      expect(toolErrorTexts[0], 'the refusal is not the Agent\'s no-saved-outfit answer, which never reaches the Service')
        .not.toContain('no saved outfit');
      // The approval interrupts the stream, so the refused run's event page also carries two
      // `finish` frames: the park's `waiting_approval`, then the resumed tail's terminal
      // `succeeded_with_tool_errors`. As in the approval scene the terminal row is written before
      // the bridge appends its `finish` chunk, so the statuses are read through a bounded poll.
      const finished = await waitForRunFinishStatuses(
        page.request,
        serviceUrl,
        headers,
        rendered.runId,
        ['waiting_approval', 'succeeded_with_tool_errors'],
        { description: 'The refused stream must publish its park and terminal finish frames' },
      );
      expect(runEventsOfKind(finished, 'error'), 'the refused tool call is not rendered as a failed stream').toHaveLength(0);

      // The Client's own surface: the tool card of the same call shows the failure, and no
      // danger banner claims the reply failed.
      const toolCard = page.locator('[data-tool-call-id]');
      await expect(toolCard, 'the tool call renders one card').toHaveCount(1);
      await expect(toolCard).toContainText('start_vto');
      await expect(toolCard).toContainText(TOOL_FAILURE_LABEL);
      expect(await toolCard.getAttribute('data-tool-call-id'), 'the card is the tool call the stream failed')
        .toBe(runToolCallIdsOfKind(run, 'tool-output-error')[0]);
      await expect(page.getByRole('alert'), 'no danger banner stands in for the recorded tool failure').toHaveCount(0);

      // No effect: the attempt's read shows no generation row, no credit movement and no row on
      // its own outfit.
      expect(generations.total, 'the refused tool call executes no effect').toBe(0);
      expect(generations.generations).toHaveLength(0);
      expect(await dailyCredits(page, serviceUrl, headers), 'the refused attempt spends no credit')
        .toBe(baselineCredits);
      const outfitAfter = await readOutfit(page, serviceUrl, headers, outfit.id);
      expect(outfitAfter.generationCount, 'the refusal writes no generation row for the outfit').toBe(0);

      // Every chat write and read of the attempt answered 2xx, and the three agent calls the
      // scene depends on happened exactly the way the design states them.
      const nonSuccess = agentResponses.filter((entry) => entry.status < 200 || entry.status >= 300);
      expect(nonSuccess, 'every chat response of the attempt must be 2xx').toEqual([]);
      expect(agentResponses.filter((entry) => entry.method === 'POST' && entry.path === '/chat'),
        'one chat turn, accepted as a stream').toHaveLength(1);
      expect(agentResponses.filter((entry) => entry.method === 'POST' && entry.path.startsWith('/chat/approvals/')),
        'one decision, accepted exactly once').toHaveLength(1);
      expect(agentResponses.filter((entry) => entry.method === 'GET' && entry.path.startsWith('/chat/runs/')).length,
        'the Client re-reads the run it decided').toBeGreaterThanOrEqual(1);
    } finally {
      page.off('response', recordAgentResponse);
    }

    // The product assertion stands on its own; teardown runs separately in afterEach.
    productResult = 'passed';
  });
});
