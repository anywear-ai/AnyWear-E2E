import { expect, login, test } from './support/fixtures.js';
import { fileURLToPath } from 'node:url';
import { createHash, randomUUID } from 'node:crypto';
import { ListTasksCommand, type ECSClient } from '@aws-sdk/client-ecs';
import type { Locator, Page, Response } from '@playwright/test';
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
  AGENT_IDLE_WINDOW_MS,
  AGENT_KEEPALIVE_OBSERVE_MS,
  AGENT_READ_TIMEOUT_MS,
  AGENT_RECOVERY_SETTLED_WAIT_MS,
  AGENT_RUN_TERMINAL_WAIT_MS,
  AGENT_TOOL_FAILURE_WAIT_MS,
  APPROVAL_INTERRUPT_REASON,
  APPROVAL_RESPONSE_SCHEMA,
  AUTHORIZATION_INTERRUPT_REASON,
  AgentWaitFailure,
  AgentWireFailure,
  agentOriginOf,
  agentResponseMatcher,
  agentURLOf,
  assertAgentHealthy,
  attemptOfRunId,
  chatStreamOf,
  durableRunIdOfRunId,
  interruptsOf,
  observeJournalKeepalives,
  outcomeTypeOf,
  postDeletedApprovalDecision,
  postRunAgentInput,
  protocolRunsOf,
  readAgentRunPage,
  readChatStreamBody,
  resumeOfRunInput,
  scanInvocations,
  settleCapturedGenerations,
  snapshotMessagesOf,
  statusOfTerminator,
  subagentFactsOf,
  subagentsOpenAtTerminator,
  threadIdOfRunInput,
  toolResultErrorOf,
  waitForAgentRunPage,
  waitForPendingApproval,
  wireEventsOf,
  type AguiEvent,
  type ChatStream,
  type KeepaliveObservation,
  type ProtocolRun,
  type WireInterrupt,
} from './support/agent-chat.js';
import {
  AGENT_ECS_CLUSTER,
  AGENT_ECS_SERVICE,
  AGENT_TASK_REPLACEMENT_WAIT_MS,
  AGENT_TASK_STOPPED_WAIT_MS,
  agentEcsClient,
  agentTaskStopReason,
  observeRunningAgentTask,
  readAgentTask,
  stopAgentTask,
  waitForReplacementAgentTask,
  waitForStoppedAgentTask,
} from './support/agent-task.js';

/**
 * The chat agent inside the Beta release gate, on the AG-UI wire (#460).
 *
 * Three deployed scenes prove the claims the gate makes about the stylist chat surface: one
 * approval executes exactly one effect, an agent task killed mid-run recovers with no second
 * effect, and a tool call the deployed Service refuses ends the run as a recorded tool failure
 * with no effect. They drive the deployed Client (`/stylist`: the official assistant-ui `Thread`
 * with its `Message input`/`Send message` composer, and the official `ToolFallback` approval
 * gate with its `Allow`/`Deny` controls and, once the continuation settles, its `Used tool`
 * result) and observe the deployed agent through its own public reads (`GET /chat/health`,
 * `GET /chat/runs/{id}/events`, `GET /chat/approvals`) plus the Service's own system of record
 * (`GET /vto/generations`, `GET /outfits`, `GET /users/me`). No CloudWatch grant, no ledger and
 * no committed revision file is involved: the evidence is the gate run and these reads.
 *
 * **What the wire is.** The agent emits AG-UI 1.0 events (`AnyWear-Meta` ADR-0045 §1): a
 * protocol run opens with `RUN_STARTED`, closes with `RUN_FINISHED` or `RUN_ERROR`, and carries
 * its journal position in `metadata.anywear.seq`. There is no `id: <seq>` frame field and no
 * `data: [DONE]`; a parked run's protocol run closes with `RUN_FINISHED` whose outcome is the
 * interrupt, and the continuation is a **new protocol run on the same `threadId`** carrying
 * `RunAgentInput.resume[]` (§5). `POST /chat/approvals/{id}` does not exist. While a stream is
 * open the bridge writes the transport comment `: anywear-keepalive` every 15 s, inside
 * CloudFront's and the ALB's 60 s idle windows (§6).
 *
 * **The seven proofs, and where each is asserted.**
 *
 * 1. *One AG-UI run* — the approval scene reads the raw `POST /chat` body the browser received
 *    and requires `RUN_STARTED` first, one terminator last, strictly increasing
 *    `metadata.anywear.seq`, no `id:` field and no `[DONE]` payload.
 * 2. *One interrupt answered by `resume[]`* — the same scene requires the park's `RUN_FINISHED`
 *    to carry `outcome.type === 'interrupt'` with `interrupts[]` naming the public approval id,
 *    then requires the Client's continuation to be a `RunAgentInput` whose `resume[]` covers
 *    that id on the same `threadId`; the deleted `POST /chat/approvals/{id}` is proved absent by
 *    a direct read that must answer `404`, and the page is proved never to post to it.
 * 3. *One real specialist invocation and balanced closed invocations* — the approval scene
 *    sends one wardrobe question, whose journal page must carry a balanced subagent triple for
 *    one `subagentRunId` (the durable `chat.child_runs.id`). The root model owns tool choice
 *    under `deepagents-v1` (ADR-0047), so a try-on turn may also consult `wardrobe_scout` before
 *    `start_vto`; its closed invocations must only balance their subagent facts and leave none
 *    open at a protocol run's terminator.
 * 4. *A keepalive inside the 60 s idle windows* — the approval scene holds the parked run's
 *    journal open as an SSE tail and requires a `: anywear-keepalive` comment inside the window.
 * 5. *A warm reattach by `metadata.anywear.seq`* — the approval scene reconnects at the position
 *    it last applied and requires nothing to replay at it and the exact suffix to replay before
 *    it, so a reattach cannot duplicate a part; the rebuilt transcript is then counted against
 *    the journal's own message snapshot.
 * 6. *A cold rebuild from `after_seq=0`* — the approval scene reloads the page while the run is
 *    parked and requires the Client's own reads (`after_seq=0` plus `GET /chat/approvals`), the
 *    parked run repainted, and its covered resume offered.
 * 7. *One approval producing exactly one effect* — the approval scene reads the Service's own
 *    rows: one generation, one credit movement, one generation on the attempt's outfit.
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
 * The try-on sentence the root model chooses `start_vto` for under `deepagents-v1`.
 *
 * Tool choice is model-owned (ADR-0047): the root model chooses `start_vto` or `task` from its
 * model-facing contract, and no regular expression routes this sentence. The observable outcome
 * is still the product requirement proved below: the root model's choice of `start_vto` ends the
 * protocol run in the one real approval park, whose interrupt names exactly one pending
 * `start_vto` approval rendered by the official `ToolFallback`.
 */
const TRY_ON_SENTENCE = 'Please try on the outfit I saved.';

/**
 * The wardrobe question the root model delegates to the declared specialist under `deepagents-v1`.
 *
 * With model-owned tool choice the root model has `task` and `start_vto`; its model-facing
 * contract directs a wardrobe-detail question to `task` (`wardrobe_scout`). This wardrobe turn is
 * the scene's specialist proof: a real `SUBAGENT_STARTED`/`SUBAGENT_FINISHED` pair for the
 * wardrobe specialist. A try-on turn may legitimately make the same consultation before choosing
 * `start_vto`, so try-on runs are held only to balanced closed subagent facts.
 */
const WARDROBE_QUESTION = 'What should I wear for a rainy date?';

/** The wardrobe specialist the target runtime declares, and the child run it projects. */
const WARDROBE_SCOUT = 'wardrobe_scout';

/**
 * The official assistant-ui labels and slots the scenes drive.
 *
 * The official `Thread` composer is `Message input` / `Send message`; the official
 * `ToolFallback` owns the Path A approval gate with its `Allow`/`Deny` controls and the
 * completed `Used tool` state. The transient `Allowed` receipt is not asserted here: the
 * official runtime replaces it once the resumed run starts (T1/D24), and Client tests
 * cover that transition deterministically. Those slots carry no application test hook,
 * so a gate is bound by the wire interrupt id and `GET /chat/approvals` — never by a
 * product attribute.
 */
const MESSAGE_INPUT_LABEL = 'Message input';
const SEND_MESSAGE_LABEL = 'Send message';
const APPROVAL_TOOL = 'start_vto';
const APPROVAL_PROMPT = `approval required for ${APPROVAL_TOOL}`;
const ALLOW_LABEL = 'Allow';
const DENY_LABEL = 'Deny';
const TOOL_FALLBACK_ROOT = '[data-slot="tool-fallback-root"]';
const TOOL_FALLBACK_TRIGGER_LABEL = '[data-slot="tool-fallback-trigger-label"]';
const TOOL_FALLBACK_APPROVAL = '[data-slot="tool-fallback-approval"]';
const TOOL_FALLBACK_RESULT = '[data-slot="tool-fallback-result"]';
const ASSISTANT_MESSAGE = '[data-slot="aui_assistant-message-root"][data-role="assistant"]';

/**
 * The scene budgets; the waits inside each scene are narrower.
 *
 * The approval scene carries the whole life cycle — park, journal tail, reload, cold rebuild,
 * resume and terminal — so its ceiling is wider than the other two. It is a ceiling on the
 * platform's convergence, not a latency SLA.
 */
const SCENE_APPROVAL_TIMEOUT_MS = 900_000;
const SCENE_RECOVERY_TIMEOUT_MS = 900_000;
const SCENE_REFUSED_TIMEOUT_MS = 600_000;

/**
 * The bound on the one ECS read a missed kill window attaches.
 *
 * It is the same read bound `tests/support/agent-task.ts` uses for its own ECS reads. The read
 * is only reached after the scenario has already recorded its named failure, so it never
 * extends a passing scene.
 */
const MISSED_WINDOW_ECS_READ_TIMEOUT_MS = 30_000;

/** The bound on a run parked `awaiting_grant` advancing after the wake resumes it. */
const GRANT_WAKE_WAIT_MS = 120_000;

/** The bound on the Client's own rebuild reads after a reload; two cached GETs, not a stream. */
const REBUILD_READ_WAIT_MS = 60_000;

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

/** The official Thread composer's textarea: `Message input` (`thread.aui.tsx`). */
function messageInput(page: Page): Locator {
  return page.getByRole('textbox', { name: MESSAGE_INPUT_LABEL, exact: true });
}

/** The official Thread composer's send control: `Send message` (`thread.aui.tsx`). */
function sendMessage(page: Page): Locator {
  return page.getByRole('button', { name: SEND_MESSAGE_LABEL, exact: true });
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
  await expect(messageInput(page)).toBeVisible();
}

/** One request the deployed page made to the agent origin. */
interface AgentRequest {
  readonly method: string;
  readonly path: string;
  readonly url: string;
}

/** One response the deployed page received from the agent origin. */
interface AgentResponseRecord {
  readonly method: string;
  readonly path: string;
  readonly status: number;
}

/** What the page said to the agent, and what the agent answered, for one attempt. */
interface AgentTraffic {
  readonly requests: AgentRequest[];
  readonly responses: AgentResponseRecord[];
  stop(): void;
}

/**
 * Record every agent request and response the deployed page makes to the chat surface.
 *
 * It is how the scene proves three things the wire contract states and no single read shows:
 * that nothing posts to the retired `POST /chat/approvals/{id}`, that the page's own cold
 * rebuild read the journal from `after_seq=0` and reconciled `GET /chat/approvals`, and that
 * every chat answer of a refusal scene was 2xx. Only the agent's `/chat` and `/chat/*` paths are
 * recorded: the Client is served from the same distribution, so a document or asset load is not
 * chat traffic. The recorder is detached in a `finally`, so a failing scene leaves no listener
 * behind.
 */
function recordAgentTraffic(page: Page, agentOrigin: string): AgentTraffic {
  const requests: AgentRequest[] = [];
  const responses: AgentResponseRecord[] = [];
  const ofAgentsChat = (url: string): URL | undefined => {
    const parsed = new URL(url);
    if (parsed.origin !== agentOrigin) return undefined;
    if (parsed.pathname !== '/chat' && !parsed.pathname.startsWith('/chat/')) return undefined;
    return parsed;
  };
  const onRequest = (request: { method(): string; url(): string }): void => {
    const url = ofAgentsChat(request.url());
    if (url === undefined) return;
    requests.push({ method: request.method(), path: url.pathname, url: request.url() });
  };
  const onResponse = (response: Response): void => {
    const url = ofAgentsChat(response.url());
    if (url === undefined) return;
    responses.push({ method: response.request().method(), path: url.pathname, status: response.status() });
  };
  page.on('request', onRequest);
  page.on('response', onResponse);
  return {
    requests,
    responses,
    stop: () => {
      page.off('request', onRequest);
      page.off('response', onResponse);
    },
  };
}

/** One `POST /chat` the Client sent, and the stream it answered. */
interface ChatTurn {
  readonly status: number;
  /** The raw `text/event-stream` body, unparsed, so the framing itself is evidence. */
  readonly body: string;
  readonly stream: ChatStream;
  /** The `RunAgentInput` the Client sent, as JSON. */
  readonly requestBody: unknown;
}

/** The JSON body one browser request carried, or `undefined` when it carried none. */
function requestBodyOf(response: Response): unknown {
  try {
    return response.request().postDataJSON();
  } catch {
    return undefined;
  }
}

/** How many `POST /chat` turns this attempt has captured; reset by each attempt's `beforeEach`. */
let chatTurnCaptureNumber = 0;

function errorMessageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function recordOf(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Attach one in-memory diagnostic without letting a lost artifact mask the scenario's own result.
 *
 * Playwright 1.62.0's JSON reporter serializes every in-memory attachment body as base64 in
 * `results[].attachments[]`. The gate run sets `E2E_REPORT_PATH` to
 * `test-results/beta-e2e-report.json`, which `playwright.config.ts` writes through its JSON
 * reporter and `beta-e2e.yml` uploads in `beta-e2e-diagnostics-*`; the bodies therefore publish
 * through the existing diagnostics artifact with no workflow change.
 */
async function attachDiagnostic(name: string, body: string, contentType: string): Promise<string | undefined> {
  try {
    await test.info().attach(name, { body, contentType });
    return undefined;
  } catch (error) {
    return errorMessageOf(error);
  }
}

/** Attach one JSON diagnostic; see `attachDiagnostic` for where its body is published. */
async function attachJsonDiagnostic(name: string, value: unknown): Promise<string | undefined> {
  let body: string;
  try {
    body = JSON.stringify(value, null, 2) ?? 'null';
  } catch (error) {
    return `the diagnostic value could not be serialized: ${errorMessageOf(error)}`;
  }
  return attachDiagnostic(name, body, 'application/json');
}

/** One capture read: the URL, its HTTP status, and the response fields or raw text it produced. */
interface CaptureRead {
  readonly url: string;
  readonly httpStatus: number | null;
  readonly evidence: Record<string, unknown>;
  readonly failure?: string;
}

/**
 * Best-effort JSON GET for a turn's diagnostics. It never throws: a transport failure, non-200
 * status or unreadable body becomes a `failure` the capture record carries beside the evidence.
 */
async function captureJsonRead(
  request: Page['request'],
  url: string,
  headers: Record<string, string>,
): Promise<CaptureRead> {
  let httpStatus: number | null = null;
  try {
    const response = await request.get(url, {
      headers: { ...headers, Accept: 'application/json' },
      timeout: AGENT_READ_TIMEOUT_MS,
    });
    httpStatus = response.status();
    const text = await response.text();
    let parsed: unknown;
    let parseFailure: string | undefined;
    try {
      parsed = JSON.parse(text);
    } catch (error) {
      parseFailure = errorMessageOf(error);
    }
    if (recordOf(parsed)) {
      const failure = httpStatus === 200 && parseFailure === undefined
        ? undefined
        : `GET ${url} answered HTTP ${httpStatus}${parseFailure === undefined ? '' : ` with unreadable JSON (${parseFailure})`}`;
      return {
        url,
        httpStatus,
        evidence: { url, httpStatus, ...parsed },
        ...(failure === undefined ? {} : { failure }),
      };
    }
    return {
      url,
      httpStatus,
      evidence: { url, httpStatus, body: text },
      failure: parseFailure === undefined
        ? `GET ${url} answered HTTP ${httpStatus} with a non-object JSON body`
        : `GET ${url} answered HTTP ${httpStatus} with unreadable JSON (${parseFailure})`,
    };
  } catch (error) {
    const failure = `GET ${url} could not be read: ${errorMessageOf(error)}`;
    return { url, httpStatus, evidence: { url, httpStatus, error: failure }, failure };
  }
}

/** One turn's `POST /chat` facts that the diagnostic attachments restate. */
interface TurnCaptureInput {
  readonly turn: number;
  readonly description: string;
  readonly status: number;
  readonly rawRequest: string | undefined;
  readonly requestBody: unknown;
  readonly body: string;
}

/**
 * Attach everything a failed try-on turn needs before any assertion can run: the raw
 * `RunAgentInput` request, the raw `POST /chat` SSE response body, the identity derived from
 * `RUN_STARTED`, the JSON `GET /chat/runs/{id}/events` page (HTTP status, `status`, `terminal`,
 * `events`) and the JSON `GET /chat/approvals` response (HTTP status and body), plus a capture
 * record naming every read or attachment that failed.
 *
 * Each read and attachment is best-effort and this function never throws, so a capture failure
 * is recorded rather than masking the scenario's original assertion.
 */
async function attachTurnDiagnostics(
  request: Page['request'],
  serviceUrl: string,
  headers: Record<string, string>,
  input: TurnCaptureInput,
  stream: ChatStream | undefined,
  parseError: unknown,
): Promise<void> {
  const prefix = `chat turn ${input.turn} (${input.description})`;
  const captureErrors: string[] = [];
  const note = (label: string, failure: string | undefined): void => {
    if (failure !== undefined) captureErrors.push(`${label}: ${failure}`);
  };
  try {
    note('RunAgentInput request', await attachDiagnostic(
      `${prefix} - RunAgentInput request`,
      input.rawRequest ?? JSON.stringify(input.requestBody ?? null, null, 2),
      'application/json',
    ));
    note('POST /chat SSE response body', await attachDiagnostic(
      `${prefix} - POST /chat SSE response body`,
      input.body,
      'text/plain',
    ));
    if (parseError !== undefined) captureErrors.push(`SSE response parse: ${errorMessageOf(parseError)}`);

    let identity: ProtocolIdentity | undefined;
    let identityFailure: string | undefined;
    if (stream === undefined) {
      identityFailure = 'no parsed events are available';
    } else {
      try {
        identity = protocolIdentityOf(stream, input.description);
      } catch (error) {
        identityFailure = errorMessageOf(error);
      }
    }
    const runStarted = stream?.events.find((event) => event.type === 'RUN_STARTED');
    note('RUN_STARTED identity', await attachJsonDiagnostic(`${prefix} - RUN_STARTED identity`, {
      derivedFrom: 'RUN_STARTED',
      durableRunId: identity?.durableRunId ?? null,
      threadId: identity?.threadId ?? null,
      attempt: identity?.attempt ?? null,
      runId: identity?.runId ?? null,
      runStarted: runStarted?.payload ?? null,
      ...(identityFailure === undefined ? {} : { error: identityFailure }),
    }));
    if (identityFailure !== undefined) captureErrors.push(`RUN_STARTED identity: ${identityFailure}`);

    const reads: { runEvents?: Record<string, unknown>; approvals?: Record<string, unknown> } = {};
    if (identity !== undefined) {
      const runEventsUrl = agentURLOf(serviceUrl, `/runs/${encodeURIComponent(identity.durableRunId)}/events?after_seq=0`);
      const runEvents = await captureJsonRead(request, runEventsUrl, headers);
      reads.runEvents = {
        url: runEvents.url,
        httpStatus: runEvents.httpStatus,
        ...(runEvents.failure === undefined ? {} : { failure: runEvents.failure }),
      };
      if (runEvents.failure !== undefined) captureErrors.push(`run events page: ${runEvents.failure}`);
      note('run events page attach', await attachJsonDiagnostic(
        `${prefix} - GET /chat/runs/{id}/events page`,
        runEvents.evidence,
      ));

      const approvals = await captureJsonRead(request, agentURLOf(serviceUrl, '/approvals'), headers);
      reads.approvals = {
        url: approvals.url,
        httpStatus: approvals.httpStatus,
        ...(approvals.failure === undefined ? {} : { failure: approvals.failure }),
      };
      if (approvals.failure !== undefined) captureErrors.push(`approvals read: ${approvals.failure}`);
      note('approvals read attach', await attachJsonDiagnostic(
        `${prefix} - GET /chat/approvals response`,
        approvals.evidence,
      ));
    } else {
      captureErrors.push('run events page and approvals read skipped: the RUN_STARTED identity is unavailable');
    }

    const recordFailure = await attachJsonDiagnostic(`${prefix} - capture record`, {
      turn: input.turn,
      description: input.description,
      httpStatus: input.status,
      requestBody: input.requestBody ?? null,
      identity: identity === undefined
        ? null
        : {
          durableRunId: identity.durableRunId,
          threadId: identity.threadId,
          attempt: identity.attempt,
          runId: identity.runId,
        },
      reads,
      captureErrors,
    });
    if (recordFailure !== undefined) {
      process.stderr.write(`Diagnostics capture record attach failed for ${prefix}: ${recordFailure}\n`);
    }
  } catch (error) {
    // Capture is best-effort and must never mask the caller's original failure. Record the
    // capture failure itself once, then let the caller's own error propagate.
    const captureFailure = `diagnostics capture failed: ${errorMessageOf(error)}`;
    const recordFailure = await attachJsonDiagnostic(`${prefix} - capture record`, {
      turn: input.turn,
      description: input.description,
      httpStatus: input.status,
      requestBody: input.requestBody ?? null,
      captureErrors: [...captureErrors, captureFailure],
    });
    process.stderr.write(`${captureFailure}${recordFailure === undefined ? '' : `; record attach failed: ${recordFailure}`}\n`);
  }
}

/**
 * Perform one action that sends `POST /chat`, and read the stream the agent answered.
 *
 * The waiter is registered before the action, so the stream it captures is the one the action
 * caused and a second run can never satisfy it. A non-200 answer is a named failure carrying
 * the body the agent refused with, because a refused turn is a product or gate condition, never
 * a scene that silently observes nothing.
 *
 * Before the turn is returned, or before any named failure is thrown, the raw request, the raw
 * response body (or refusal body), the `RUN_STARTED` identity, the run's events page, the
 * approvals read and a capture record are attached as test diagnostics. All capture is
 * best-effort: a failed read or attachment is recorded and never masks the scenario's failure.
 */
async function chatTurnFrom(
  page: Page,
  agentOrigin: string,
  serviceUrl: string,
  headers: Record<string, string>,
  action: () => Promise<void>,
  description: string,
): Promise<ChatTurn> {
  const turn = ++chatTurnCaptureNumber;
  const prefix = `chat turn ${turn} (${description})`;
  const accepted = page.waitForResponse(agentResponseMatcher(agentOrigin, { method: 'POST', path: '/chat' }));
  await action();
  const response = await accepted;
  let rawRequest: string | undefined;
  try {
    rawRequest = response.request().postData() ?? undefined;
  } catch {
    rawRequest = undefined;
  }
  const requestBody = requestBodyOf(response);
  const status = response.status();
  if (status !== 200) {
    let refusal: string;
    let refusalError: string | undefined;
    try {
      refusal = await response.text();
    } catch (error) {
      refusal = '(the refusal body could not be read)';
      refusalError = errorMessageOf(error);
    }
    try {
      const captureErrors: string[] = [];
      const requestFailure = await attachDiagnostic(
        `${prefix} - RunAgentInput request`,
        rawRequest ?? JSON.stringify(requestBody ?? null, null, 2),
        'application/json',
      );
      if (requestFailure !== undefined) captureErrors.push(`RunAgentInput request: ${requestFailure}`);
      const refusalFailure = await attachDiagnostic(`${prefix} - POST /chat refusal body`, refusal, 'text/plain');
      if (refusalFailure !== undefined) captureErrors.push(`POST /chat refusal body: ${refusalFailure}`);
      if (refusalError !== undefined) captureErrors.push(`refusal body read: ${refusalError}`);
      const recordFailure = await attachJsonDiagnostic(`${prefix} - capture record`, {
        turn,
        description,
        httpStatus: status,
        requestBody: requestBody ?? null,
        refusalBody: refusal,
        captureErrors,
      });
      if (recordFailure !== undefined) {
        process.stderr.write(`Diagnostics capture record attach failed for ${prefix}: ${recordFailure}\n`);
      }
    } catch (error) {
      process.stderr.write(`Diagnostics capture failed for ${prefix}: ${errorMessageOf(error)}\n`);
    }
    throw new AgentWaitFailure(
      `${description}: POST /chat answered HTTP ${status} instead of a stream (body ${refusal.slice(0, 400)})`,
    );
  }
  let body: string;
  try {
    body = await readChatStreamBody(response, description);
  } catch (error) {
    try {
      const captureErrors: string[] = [];
      const requestFailure = await attachDiagnostic(
        `${prefix} - RunAgentInput request`,
        rawRequest ?? JSON.stringify(requestBody ?? null, null, 2),
        'application/json',
      );
      if (requestFailure !== undefined) captureErrors.push(`RunAgentInput request: ${requestFailure}`);
      captureErrors.push(`POST /chat stream body: ${errorMessageOf(error)}`);
      const recordFailure = await attachJsonDiagnostic(`${prefix} - capture record`, {
        turn,
        description,
        httpStatus: status,
        requestBody: requestBody ?? null,
        captureErrors,
      });
      if (recordFailure !== undefined) {
        process.stderr.write(`Diagnostics capture record attach failed for ${prefix}: ${recordFailure}\n`);
      }
    } catch (captureError) {
      process.stderr.write(`Diagnostics capture failed for ${prefix}: ${errorMessageOf(captureError)}\n`);
    }
    throw error;
  }
  let stream: ChatStream | undefined;
  let parseError: unknown;
  try {
    stream = chatStreamOf(body);
  } catch (error) {
    parseError = error;
  }
  await attachTurnDiagnostics(page.request, serviceUrl, headers, {
    turn,
    description,
    status,
    rawRequest,
    requestBody,
    body,
  }, stream, parseError);
  if (parseError !== undefined) throw parseError;
  if (stream === undefined) {
    throw new AgentWireFailure(`${description}: POST /chat returned no parsed AG-UI stream`);
  }
  return { status, body, stream, requestBody };
}

/** The protocol identity one stream's `RUN_STARTED` states. */
interface ProtocolIdentity {
  /** AG-UI `threadId`: `chat.runs.conversation_id` (ADR-0045 §4). */
  readonly threadId: string;
  /** AG-UI `runId`: `${durableRunId}#${attempt}`. */
  readonly runId: string;
  /** The durable `chat.runs.id`, which the journal read addresses. */
  readonly durableRunId: string;
  /** The durable `chat.runs.attempt` this invocation is. */
  readonly attempt: number;
}

function textOf(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/**
 * The protocol identity one stream opened with.
 *
 * The three identities are read from the wire rather than assumed: `threadId` is the
 * conversation, `runId` is one *invocation* (`${durableRunId}#${attempt}`), and the durable run
 * the journal read addresses is the first half of it.
 */
function protocolIdentityOf(stream: ChatStream, description: string): ProtocolIdentity {
  const started = stream.events[0];
  if (started === undefined || started.type !== 'RUN_STARTED') {
    throw new AgentWireFailure(`${description}: the stream does not open with RUN_STARTED`);
  }
  const threadId = textOf(started.payload.threadId);
  const runId = textOf(started.payload.runId);
  const attempt = runId === undefined ? undefined : attemptOfRunId(runId);
  const durableRunId = runId === undefined ? undefined : durableRunIdOfRunId(runId);
  if (threadId === undefined || runId === undefined || attempt === undefined || durableRunId === undefined) {
    throw new AgentWireFailure(
      `${description}: the stream's RUN_STARTED does not state a threadId and a ${'`<durableRunId>#<attempt>`'} runId `
      + `(threadId ${JSON.stringify(started.payload.threadId)}, runId ${JSON.stringify(started.payload.runId)})`,
    );
  }
  return { threadId, runId, durableRunId, attempt };
}

/**
 * Assert proof 1 for one `POST /chat` stream: it is one AG-UI run and nothing else.
 *
 * The framing claims are read off the raw body, not reconstructed from a parsed page: no frame
 * may carry an `id:` field (the deleted frame identity, whose position now travels in
 * `metadata.anywear.seq`), no data frame may be `[DONE]` (the retired terminal token), the run
 * opens with `RUN_STARTED` and ends with its one terminator, and every event's position strictly
 * increases.
 */
function expectWellFormedAguiStream(stream: ChatStream, description: string): void {
  expect(
    stream.dataPayloads.filter((payload) => payload.trim() === '[DONE]'),
    `${description}: no data frame may carry the retired terminal token [DONE]`,
  ).toEqual([]);
  expect(stream.fieldNames, `${description}: no SSE frame may carry a deleted id field`).not.toContain('id');
  const types = stream.events.map((event) => event.type);
  expect(types[0], `${description}: the protocol run opens with RUN_STARTED`).toBe('RUN_STARTED');
  expect(types[types.length - 1], `${description}: the protocol run ends with an AG-UI terminator`)
    .toMatch(/^RUN_(FINISHED|ERROR)$/);
  expect(types.filter((type) => type === 'RUN_STARTED'), `${description}: one protocol run opens once`).toHaveLength(1);
  expect(
    types.filter((type) => type === 'RUN_FINISHED' || type === 'RUN_ERROR'),
    `${description}: one protocol run closes once`,
  ).toHaveLength(1);
  for (let index = 1; index < stream.events.length; index += 1) {
    expect(
      stream.events[index].seq,
      `${description}: metadata.anywear.seq must strictly increase (seq ${stream.events[index].seq} after ${stream.events[index - 1].seq})`,
    ).toBeGreaterThan(stream.events[index - 1].seq);
  }
}

/** The park one stream states: its interrupting finish, the interrupts it names and its identity. */
interface ParkedStream {
  readonly identity: ProtocolIdentity;
  readonly interrupts: readonly WireInterrupt[];
}

/**
 * Assert proof 2's wire half: the run parked, and its finish names every open approval.
 *
 * A park is not a dropped stream: the protocol run ends with `RUN_FINISHED`, and its outcome is
 * the interrupt whose `interrupts[]` names each open approval by the **public** id that
 * `GET /chat/approvals` returns and that `resume[]` must answer (ADR-0045 §4/§5). Path A makes
 * each gate the AG-UI `tool_call` gate: a unique public id, a non-empty unique `toolCallId`
 * bound to a `TOOL_CALL_START`/`TOOL_CALL_END` the run rendered, the tool's prompt, an ISO
 * expiry and the one shared S1 `responseSchema` the official seam answers.
 */
function expectInterruptingPark(stream: ChatStream, description: string): ParkedStream {
  const identity = protocolIdentityOf(stream, description);
  const terminator = stream.events[stream.events.length - 1];
  expect(terminator.type, `${description}: a park ends its protocol run with RUN_FINISHED`).toBe('RUN_FINISHED');
  expect(outcomeTypeOf(terminator), `${description}: the finish outcome is the interrupt, not a success`).toBe('interrupt');
  const interrupts = interruptsOf(terminator);
  expect(interrupts.length, `${description}: the interrupting finish names at least one open interrupt`).toBeGreaterThanOrEqual(1);
  const approvalIds = interrupts.map((interrupt) => interrupt.id);
  expect(new Set(approvalIds).size, `${description}: every gate in the batch names its own public approval id`)
    .toBe(approvalIds.length);

  const toolCallIds: string[] = [];
  for (const interrupt of interrupts) {
    expect(interrupt.reason, `${description}: an approval park uses the AG-UI tool_call reason`).toBe(APPROVAL_INTERRUPT_REASON);
    const toolCallId = interrupt.toolCallId;
    if (toolCallId === null || toolCallId === '') {
      throw new AgentWireFailure(`${description}: an approval gate names no toolCallId, so no rendered call can own it`);
    }
    toolCallIds.push(toolCallId);
    expect(interrupt.message, `${description}: the gate states the prompt for the tool it gates`).toBe(APPROVAL_PROMPT);
    expect(interrupt.responseSchema, `${description}: the gate publishes the seam-safe S1 response schema`)
      .toEqual(APPROVAL_RESPONSE_SCHEMA);
    expect(
      Number.isFinite(interrupt.expiresAt === null ? Number.NaN : Date.parse(interrupt.expiresAt)),
      `${description}: the interrupt states an ISO expiry the official runtime checks`,
    ).toBe(true);
    const starts = stream.events.filter((event) => (
      event.type === 'TOOL_CALL_START' && event.payload.toolCallId === toolCallId
    ));
    expect(starts, `${description}: the gate is bound to exactly one TOOL_CALL_START for its toolCallId`).toHaveLength(1);
    expect(starts[0].payload.toolCallName, `${description}: the gated call is the start_vto tool call`).toBe(APPROVAL_TOOL);
    const ends = stream.events.filter((event) => (
      event.type === 'TOOL_CALL_END' && event.payload.toolCallId === toolCallId
    ));
    expect(ends, `${description}: the gate is bound to exactly one TOOL_CALL_END for its toolCallId`).toHaveLength(1);
  }
  expect(new Set(toolCallIds).size, `${description}: every gate in the batch names a unique rendered tool call`)
    .toBe(toolCallIds.length);
  return { identity, interrupts };
}

/**
 * The tool-call ids a parked `MESSAGES_SNAPSHOT` carries (D25).
 *
 * The snapshot is the only transcript copy a rebuilt Client paints from, so a gated call must
 * be present there in AG-UI's own `toolCalls[].id` shape for the official `ToolFallback` to
 * bind the gate and offer it again after a reload. The Agent writes no assistant-ui metadata.
 */
function snapshotToolCallIdsOf(events: readonly AguiEvent[]): string[] {
  const ids: string[] = [];
  for (const message of snapshotMessagesOf(events)) {
    if (typeof message !== 'object' || message === null) continue;
    const toolCalls = (message as { toolCalls?: unknown }).toolCalls;
    if (!Array.isArray(toolCalls)) continue;
    for (const call of toolCalls) {
      if (typeof call !== 'object' || call === null) continue;
      const id = textOf((call as { id?: unknown }).id);
      if (id !== undefined) ids.push(id);
    }
  }
  return ids;
}

/** The official approval gate the stream rendered, and the run its approvals row names. */
interface RenderedApproval {
  readonly gate: Locator;
  readonly approvalId: string;
  readonly runId: string;
}

/**
 * The one official approval gate the parked run rendered, and the official `ToolFallback` that
 * owns it.
 *
 * Under `deepagents-v1` the try-on run may legitimately carry other completed tool calls (for
 * example the specialist's `query_wardrobe`) beside `start_vto`, so a page-wide "only one
 * ToolFallback" count is not a product invariant. The single official approval slot is: one
 * `[data-slot="tool-fallback-approval"]` showing the interrupt's `approval required for start_vto`
 * prompt, inside the `ToolFallback` whose trigger names `start_vto`. The official components have
 * no product DOM hook for the wire `toolCallId`; the interrupt's prompt here, the wire
 * `TOOL_CALL_START` name asserted for that id, and the approvals read naming the same public id
 * and `toolName: start_vto` are the binding.
 */
async function renderedStartVtoGate(
  page: Page,
  description: string,
): Promise<{ readonly tool: Locator; readonly gate: Locator }> {
  const gates = page.locator(TOOL_FALLBACK_APPROVAL);
  await expect(gates, `${description}: exactly one official approval gate is rendered`)
    .toHaveCount(1, { timeout: AGENT_CARD_WAIT_MS });
  const gate = gates.first();
  await expect(gate).toBeVisible();
  await expect(gate, `${description}: the official approval gate states the prompt the interrupt carried`)
    .toContainText(APPROVAL_PROMPT);
  const tool = page.locator(TOOL_FALLBACK_ROOT).filter({ has: page.locator(TOOL_FALLBACK_APPROVAL) });
  await expect(tool, `${description}: the approval gate sits in one official ToolFallback`)
    .toHaveCount(1, { timeout: AGENT_CARD_WAIT_MS });
  await expect(tool.locator(TOOL_FALLBACK_TRIGGER_LABEL), `${description}: the approval ToolFallback names the gated start_vto tool`)
    .toContainText(APPROVAL_TOOL);
  await expect(gate.getByRole('button', { name: ALLOW_LABEL, exact: true })).toBeEnabled();
  await expect(gate.getByRole('button', { name: DENY_LABEL, exact: true })).toBeEnabled();
  return { tool, gate };
}

/**
 * The official `ToolFallback` for the run's settled (`Used`) or refused `start_vto` call.
 *
 * A try-on run may carry other tool calls and therefore other `ToolFallback`s and `ToolGroup`s.
 * Completed groups collapse and unmount their panels, so every official tool-group trigger is
 * expanded first; the `start_vto` fallback is then located by the trigger label that names the
 * tool, never by assuming it is the page's or its group's only call. The wire assertions scoped
 * to the interrupt's `toolCallId` and the approval row's public id and `toolName: start_vto` are
 * what bind that rendered call to the parked approval; the official DOM exposes no such id.
 */
async function completedStartVtoFallback(page: Page, description: string): Promise<Locator> {
  const fallbacks = page.locator(TOOL_FALLBACK_ROOT).filter({
    has: page.locator(TOOL_FALLBACK_TRIGGER_LABEL).filter({ hasText: APPROVAL_TOOL }),
  });
  await expect.poll(async () => {
    const triggers = page.locator('[data-slot="tool-group-trigger"]');
    const count = await triggers.count();
    for (let index = 0; index < count; index += 1) {
      const trigger = triggers.nth(index);
      if ((await trigger.isVisible()) && (await trigger.getAttribute('aria-expanded')) !== 'true') {
        await trigger.click();
      }
    }
    return fallbacks.count();
  }, { timeout: AGENT_DECISION_WAIT_MS, intervals: [250, 500, 1_000] }).toBeGreaterThanOrEqual(1);
  await expect(fallbacks, `${description}: exactly one start_vto ToolFallback is rendered`).toHaveCount(1);
  await expect(fallbacks).toBeVisible();
  return fallbacks;
}

/** Assert the official chat surface displays no `"The reply failed."` danger banner. */
async function expectNoDangerBanner(page: Page, description: string): Promise<void> {
  await expect(
    page.getByRole('alert').filter({ hasText: 'The reply failed.' }),
    `${description}: no "The reply failed." danger banner may be displayed`,
  ).toHaveCount(0);
}

/**
 * Assert the official `ToolFallback` approval gate the stream rendered, then resolve the
 * approval row behind the public interrupt id the stream already named.
 *
 * A Path A interrupt carries no product DOM hook: the gate is the official
 * `[data-slot="tool-fallback-approval"]` on the `ToolFallback` that names `start_vto`, showing the
 * interrupt's prompt with `Allow`/`Deny`. Other completed tool calls or groups may share the
 * transcript. The gate's identity is the `RUN_FINISHED` interrupt id, which
 * `GET /chat/approvals` must still list (pending-only) with the run the stream parked and the tool
 * `start_vto` the gate prompts for. An id that is not listed fails by name: the decision would be
 * unaddressable and the journal read impossible.
 */
async function readRenderedApproval(
  page: Page,
  serviceUrl: string,
  headers: Record<string, string>,
  interrupts: readonly WireInterrupt[],
): Promise<RenderedApproval> {
  expect(interrupts, 'the scenario renders one approval gate').toHaveLength(1);
  const [interrupt] = interrupts;
  const { gate } = await renderedStartVtoGate(page, 'The parked try-on turn');
  // The official components expose no product test hook; the wire ids are the binding.
  await expect(page.locator('[data-approval-id], [data-tool-call-id], [data-message-role]')).toHaveCount(0);
  const approval = await waitForPendingApproval(page.request, serviceUrl, headers, interrupt.id, {
    timeout: AGENT_APPROVAL_ROW_WAIT_MS,
    description: 'The approval the Agent rendered must be listed by the deployed approvals read',
  });
  expect(approval.toolName, 'the listed approval must be the tool the official gate prompts for').toBe(APPROVAL_TOOL);
  expect(approval.id, 'the listed approval is the public interrupt id the stream named').toBe(interrupt.id);
  return { gate, approvalId: interrupt.id, runId: approval.runId };
}

/**
 * Press `Allow` on the official gate and read the continuation it dispatched.
 *
 * The official runtime sends one covered `resume[]` for the whole batch after every gate is
 * answered and never retries. Its settled `Allowed` receipt is transient: the runtime no longer
 * displays it once the resumed run starts (T1/D24), so this file does not require it. The
 * wire resume is asserted by the caller, and the final tool result / `Used tool` state of the
 * official `ToolFallback` is what remains visible after the continuation settles.
 */
async function pressAllow(
  page: Page,
  agentOrigin: string,
  serviceUrl: string,
  headers: Record<string, string>,
  gate: Locator,
  description: string,
): Promise<ChatTurn> {
  return chatTurnFrom(
    page,
    agentOrigin,
    serviceUrl,
    headers,
    async () => {
      await gate.getByRole('button', { name: ALLOW_LABEL, exact: true }).click();
    },
    description,
  );
}

/**
 * Assert proof 2's ingress half: the continuation is a covered `resume[]` on the same thread.
 *
 * ADR-0045 §5 makes `RunAgentInput.resume[]` the only public decision ingress and requires every
 * open interrupt to be answered by `interruptId`. So the continuation must name the parked
 * run's own `threadId`, and its one `resume[]` must cover exactly the ids the park named in the
 * batch. A Path A approval answer is `status: "resolved"` with the S1
 * `{approved: boolean, reason?: string}` payload; a denial is resolved with `approved: false`,
 * never `cancelled`. A cancellation carries no approval payload and is a different act
 * (abandonment), so it fails here.
 */
function expectCoveredResume(
  turn: ChatTurn,
  threadId: string,
  interrupts: readonly WireInterrupt[],
  description: string,
): readonly { readonly interruptId: string; readonly status: string; readonly payload?: unknown }[] {
  expect(
    threadIdOfRunInput(turn.requestBody),
    `${description}: the continuation must be a RunAgentInput on the parked run's own thread`,
  ).toBe(threadId);
  const resume = resumeOfRunInput(turn.requestBody);
  if (resume === undefined) {
    throw new AgentWireFailure(
      `${description}: the continuation carries no RunAgentInput.resume[], which is the only public decision ingress`,
    );
  }
  const answered = resume.map((entry) => entry.interruptId).sort();
  const open = interrupts.map((interrupt) => interrupt.id).sort();
  expect(answered, `${description}: one resume must answer every open interrupt in the batch by its public id`).toEqual(open);
  for (const entry of resume) {
    expect(entry.status, `${description}: an approval answer is resolved, never cancelled`).toBe('resolved');
    const payload = entry.payload;
    if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
      throw new AgentWireFailure(`${description}: the approval answer carries no S1 payload object`);
    }
    const record = payload as Record<string, unknown>;
    expect(
      Object.keys(record).every((key) => key === 'approved' || key === 'reason'),
      `${description}: the approval payload only carries the S1 fields (approved, optional reason)`,
    ).toBe(true);
    expect(typeof record.approved, `${description}: the approval payload carries the S1 approved boolean`).toBe('boolean');
    if (record.reason !== undefined) {
      expect(typeof record.reason, `${description}: the optional approval reason is a string`).toBe('string');
    }
  }
  return resume;
}

/**
 * Assert the answer one `Allow` press dispatched for the single gate this file's deployed
 * scenes render: one resolved entry carrying exactly S1's `{approved: true}`.
 */
function expectAllowResume(
  turn: ChatTurn,
  threadId: string,
  interrupts: readonly WireInterrupt[],
  description: string,
): readonly { readonly interruptId: string; readonly status: string; readonly payload?: unknown }[] {
  const answered = expectCoveredResume(turn, threadId, interrupts, description);
  expect(answered, `${description}: one Allow press answers the single parked gate`).toHaveLength(1);
  expect(answered[0].payload, `${description}: Allow sends the S1 approved:true payload`).toEqual({ approved: true });
  return answered;
}

/**
 * Assert proof 3's specialist proof: the wardrobe question realises one specialist invocation,
 * one balanced subagent triple, and nothing left open.
 *
 * `subagentRunId` is the durable `chat.child_runs.id` (ADR-0045 §8), so one specialist produces
 * one id across every closed invocation of the run; every `SUBAGENT_STARTED` is closed by its
 * `SUBAGENT_FINISHED`/`SUBAGENT_ERROR`, and no subagent is open at any protocol run's
 * terminator. Only closed invocations are in scope, because a killed invocation has no
 * terminator to be open at — which is exactly why the recovery scene asserts this over the
 * invocations that did close.
 *
 * This is asserted on the approval scene's wardrobe question, the turn that proves the real
 * specialist invocation. A try-on turn may also consult `wardrobe_scout` before `start_vto`;
 * `expectClosedSubagentsBalanced` is the invariant those runs keep.
 */
function expectSubagentProjection(runs: readonly ProtocolRun[], description: string): void {
  const events = runs.flatMap((run) => run.events);
  const facts = subagentFactsOf(events);
  const started = facts.filter((fact) => fact.type === 'SUBAGENT_STARTED');
  const closed = facts.filter((fact) => fact.type !== 'SUBAGENT_STARTED');
  expect(started.length, `${description}: the specialist invocation projects a SUBAGENT_STARTED`).toBeGreaterThanOrEqual(1);
  expect(closed.length, `${description}: every started subagent is closed exactly once`).toBe(started.length);
  for (const fact of started) {
    expect(fact.name, `${description}: the started subagent is the declared specialist`).toBe(WARDROBE_SCOUT);
  }
  expect(
    new Set(facts.map((fact) => fact.subagentRunId)).size,
    `${description}: subagentRunId is the durable chat.child_runs.id, so one child keeps one id across invocations`,
  ).toBe(1);
  for (const run of runs) {
    expect(
      subagentsOpenAtTerminator(run),
      `${description}: no subagent may be left open at the terminator of ${run.runId}`,
    ).toEqual([]);
  }
}

/**
 * Assert proof 3's closed-invocation invariant for try-on runs.
 *
 * Under `deepagents-v1` the root model owns tool choice (ADR-0047), so a try-on run may
 * legitimately consult `wardrobe_scout` (through `task`) before calling `start_vto`, and its
 * journal may carry a balanced `SUBAGENT_STARTED`/`SUBAGENT_FINISHED`/`SUBAGENT_ERROR` pair. What
 * remains required is that every closed invocation balances its started and closed subagent facts
 * and leaves no subagent open at its terminator. The real specialist invocation is proved on the
 * wardrobe turn by `expectSubagentProjection`.
 */
function expectClosedSubagentsBalanced(runs: readonly ProtocolRun[], description: string): void {
  const facts = subagentFactsOf(runs.flatMap((run) => run.events));
  const started = facts.filter((fact) => fact.type === 'SUBAGENT_STARTED');
  const closed = facts.filter((fact) => fact.type !== 'SUBAGENT_STARTED');
  expect(
    closed.length,
    `${description}: every started subagent in the closed invocations is closed exactly once`,
  ).toBe(started.length);
  for (const run of runs) {
    expect(
      subagentsOpenAtTerminator(run),
      `${description}: no subagent may be left open at the terminator of ${run.runId}`,
    ).toEqual([]);
  }
}

/**
 * Assert proof 4: a keepalive arrived inside the platform's 60 s idle window.
 *
 * CloudFront's origin read timeout and the ALB's idle timeout are both 60 s, so a parked run's
 * journal tail must receive a `: anywear-keepalive` comment inside that window, and consecutive
 * keepalives must stay inside it. The observation is the read's own arrival instants: an SSE
 * comment is transport, never a protocol event.
 */
function expectKeepalive(observation: KeepaliveObservation, description: string): void {
  expect(
    observation.keepaliveAtMs.length,
    `${description}: the open stream must carry a ': anywear-keepalive' comment inside the ${AGENT_IDLE_WINDOW_MS} ms idle window`,
  ).toBeGreaterThanOrEqual(1);
  expect(
    observation.keepaliveAtMs[0],
    `${description}: the first keepalive must beat the ${AGENT_IDLE_WINDOW_MS} ms idle window`,
  ).toBeLessThan(AGENT_IDLE_WINDOW_MS);
  for (let index = 1; index < observation.keepaliveAtMs.length; index += 1) {
    expect(
      observation.keepaliveAtMs[index] - observation.keepaliveAtMs[index - 1],
      `${description}: consecutive keepalives must stay inside the ${AGENT_IDLE_WINDOW_MS} ms idle window`,
    ).toBeLessThan(AGENT_IDLE_WINDOW_MS);
  }
}

/**
 * Assert proof 5: a reconnect at the applied `metadata.anywear.seq` replays nothing twice.
 *
 * This is the read the Client's adapter makes for a warm reattach — `GET
 * /chat/runs/{id}/events?after_seq=<applied>` — so the assertion is made on the same cursor the
 * surface holds. At the applied position the page must hold nothing more committed (nothing to
 * replay, which is what makes a duplicate part impossible), and from an earlier position it
 * must replay exactly the suffix, in order. The union of what was applied and what was replayed
 * therefore carries every position exactly once.
 */
async function expectWarmReattach(
  request: Page['request'],
  serviceUrl: string,
  headers: Record<string, string>,
  runId: string,
  applied: readonly AguiEvent[],
  description: string,
): Promise<void> {
  const cursor = applied[applied.length - 1].seq;
  const atCursor = await readAgentRunPage(request, serviceUrl, runId, headers, cursor);
  expect(
    atCursor.events,
    `${description}: a reconnect at the position the surface applied replays no event, so no part can be duplicated`,
  ).toEqual([]);
  expect(atCursor.lastSeq, `${description}: the page states the position it holds`).toBeGreaterThanOrEqual(cursor);
  expect(atCursor.terminal, `${description}: a parked run is not terminal, so the journal stays open for it`).toBe(false);

  const firstSeq = applied[0].seq;
  const tail = wireEventsOf(await readAgentRunPage(request, serviceUrl, runId, headers, firstSeq));
  expect(tail.length, `${description}: a reconnect before the applied position replays exactly the suffix`).toBe(applied.length - 1);
  for (let index = 0; index < tail.length; index += 1) {
    expect(tail[index].seq, `${description}: the replayed suffix is positioned by the journal seq`).toBe(applied[index + 1].seq);
    expect(tail[index].type, `${description}: the replayed suffix carries the same events in the same order`).toBe(applied[index + 1].type);
  }
  const merged = [applied[0].seq, ...tail.map((event) => event.seq)];
  expect(new Set(merged).size, `${description}: no position is replayed twice`).toBe(merged.length);
  expect(merged, `${description}: the merged read is the applied stream itself`).toEqual(applied.map((event) => event.seq));
}

/**
 * Archive one wardrobe item through the deployed Service and read the archive back.
 *
 * The refused-tool-call scene arranges the degradation this way: the approved outfit's only
 * member becomes unavailable between the gate and the decision, so the approved `start_vto`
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
 * What ECS reports about the agent task, for the named "kill window was missed" failure.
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
    chatTurnCaptureNumber = 0;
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

test.describe('Stylist chat approval executes one effect over one AG-UI run @regression @full-stack', () => {
  // Each attempt spends one real VTO generation and one approval: a failed attempt must not be
  // repeated automatically; a leftover is resolved by the reconcile operation within its bound.
  test.describe.configure({ retries: 0 });
  useAgentChatAttempt();

  test('accepts one approval and executes exactly one effect', async ({ page }) => {
    // The bound covers the park, the journal tail's keepalive window, the reload and its cold
    // rebuild, the continuation, the run's terminal status and the teardown's own generation
    // wait; it is a ceiling on the platform's convergence, not a latency SLA.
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
    const traffic = recordAgentTraffic(page, agentOrigin);
    try {
      // ---- The specialist: one wardrobe question, one balanced subagent pair. --------------
      // Tool choice is model-owned under `deepagents-v1` (ADR-0047): the root model has `task`
      // and `start_vto`, and its model-facing contract sends a wardrobe-detail question through
      // `task` to `wardrobe_scout`. This wardrobe turn is the scene's specialist proof, where
      // proof 3 asserts the real specialist invocation and its balanced subagent pair. A try-on
      // turn may also consult `wardrobe_scout` before `start_vto`, so those runs are checked
      // only for balanced closed subagent facts.
      const wardrobe = await chatTurnFrom(
        page,
        agentOrigin,
        serviceUrl,
        headers,
        async () => {
          await messageInput(page).fill(WARDROBE_QUESTION);
          // The guard also precedes this chat turn: no agent run starts outside the protected
          // main Beta dispatch. It runs before the response waiter exists, so a refusal cannot
          // leave a waiter behind.
          assertE2EExecution();
          await sendMessage(page).click();
        },
        'The wardrobe turn the attempt sent',
      );
      expect(wardrobe.status, 'the wardrobe turn must be accepted as a stream').toBe(200);
      // The stream's own `RUN_STARTED` names the durable run whose journal proves the pair, so
      // the read below addresses the run this turn created rather than a second one.
      const wardrobeIdentity = protocolIdentityOf(wardrobe.stream, 'The wardrobe protocol run');
      const wardrobePage = await waitForAgentRunPage(page.request, serviceUrl, headers, wardrobeIdentity.durableRunId,
        (candidate) => candidate.terminal && candidate.events.length > 0, {
          timeout: AGENT_RUN_TERMINAL_WAIT_MS,
          description: 'The wardrobe run must reach its terminal status',
        });
      const wardrobeEvents = wireEventsOf(wardrobePage);
      const wardrobeRuns = protocolRunsOf(wardrobeIdentity.durableRunId, wardrobeEvents);
      expect(wardrobeRuns, 'the wardrobe turn holds exactly one protocol run').toHaveLength(1);
      // Proof 3: the wardrobe question's real specialist invocation projects one
      // `SUBAGENT_STARTED`/`SUBAGENT_FINISHED` pair, and the child run it names is the durable
      // `chat.child_runs.id`.
      expectSubagentProjection(wardrobeRuns, 'The wardrobe protocol run');

      // ---- The park: one protocol run, closed by an interrupting finish. --------------------
      const park = await chatTurnFrom(
        page,
        agentOrigin,
        serviceUrl,
        headers,
        async () => {
          await messageInput(page).fill(TRY_ON_SENTENCE);
          // The attempt's first paid-capable step: the guard refuses a write outside the
          // protected main Beta dispatch before the turn that can spend a credit is sent. It
          // runs before the response waiter exists, so a refusal cannot leave a waiter behind.
          assertE2EExecution();
          await sendMessage(page).click();
        },
        'The chat turn the attempt sent',
      );
      expect(park.status, 'the chat turn must be accepted as a stream').toBe(200);
      // Proof 1: the stream is one AG-UI run, `RUN_STARTED` … terminator, with no `id: <seq>`
      // frame and no `[DONE]`.
      expectWellFormedAguiStream(park.stream, 'The parked protocol run');
      // Proof 2a: the protocol run ends with `RUN_FINISHED` whose outcome is the interrupt,
      // and `interrupts[]` names the public approval id.
      const parked = expectInterruptingPark(park.stream, 'The parked protocol run');
      const interrupt = parked.interrupts[0];
      expect(parked.interrupts, 'the park names exactly one open approval').toHaveLength(1);

      const rendered = await readRenderedApproval(page, serviceUrl, headers, parked.interrupts);
      await expectNoDangerBanner(page, 'The parked try-on turn');
      // The approvals row the wire interrupt id named is the run the stream parked: one
      // identity, carried by the wire and the pending-only read, not by a product DOM hook.
      expect(rendered.runId, 'the approvals row names the run the stream started')
        .toBe(parked.identity.durableRunId);

      // ---- The journal: the same rail, and balanced closed try-on invocations. ------------
      const parkedPage = await waitForAgentRunPage(page.request, serviceUrl, headers, rendered.runId,
        (candidate) => !candidate.terminal && candidate.events.length > 0, {
          timeout: AGENT_APPROVAL_ROW_WAIT_MS,
          description: 'The parked run must be readable through its own journal',
        });
      const parkedEvents = wireEventsOf(parkedPage);
      const parkedRuns = protocolRunsOf(rendered.runId, parkedEvents);
      expect(parkedRuns, 'the parked run holds exactly one protocol run so far').toHaveLength(1);
      expect(parkedRuns[0].threadId, 'the journal names the same AG-UI thread the stream did')
        .toBe(parked.identity.threadId);
      expect(parkedRuns[0].attempt, 'the journal names the same invocation the stream did')
        .toBe(parked.identity.attempt);
      // The journal is the same events the stream carried, in the same order: the replay a
      // reattach reads is the answer the person already saw.
      expect(parkedEvents.map((event) => event.type), 'the journal replays the streamed events in order')
        .toEqual(park.stream.events.map((event) => event.type));
      expect(
        parkedEvents.map((event) => event.seq),
        'every event carries its own journal position in metadata.anywear.seq',
      ).toEqual(park.stream.events.map((event) => event.seq));
      // Proof 3 for this closed try-on invocation: under model-owned tool choice it may have
      // consulted `wardrobe_scout` before `start_vto`; whatever subagent facts it carries must be
      // balanced, with none left open at the terminator. The real specialist invocation is the
      // wardrobe turn above.
      expectClosedSubagentsBalanced(parkedRuns, 'The try-on protocol run');
      // D25: the parked snapshot carries the gated call, protocol-faithful, so the Client can
      // paint the official gate from it again after the reload below (no UI metadata is stored
      // by the Agent; the Client attaches that on its local copy). The snapshot may also carry
      // other tool calls; the inclusion is scoped to the interrupt's own toolCallId.
      expect(snapshotToolCallIdsOf(parkedEvents), 'the parked snapshot carries the gated start_vto tool call')
        .toContain(interrupt.toolCallId);

      // ---- The journal's transport: keepalive and warm reattach. --------------------------
      // Proof 4: the stream is still open while the run is parked, and the bridge must keep it
      // inside the platform's 60 s idle windows with a transport comment.
      const keepalives = await observeJournalKeepalives({
        url: agentURLOf(serviceUrl, `/runs/${encodeURIComponent(rendered.runId)}/events?after_seq=${parkedEvents[parkedEvents.length - 1].seq}`),
        headers,
        observeMs: AGENT_KEEPALIVE_OBSERVE_MS,
        wantKeepalives: 2,
      });
      expectKeepalive(keepalives, 'The parked run\'s journal tail');
      expect(keepalives.events, 'a keepalive is transport, not a replayed protocol event').toEqual([]);
      expect(keepalives.ended, 'a parked run keeps its journal open until it is resumed').toBe(false);

      // Proof 5: a reconnect at the position the surface applied replays nothing twice.
      await expectWarmReattach(
        page.request,
        serviceUrl,
        headers,
        rendered.runId,
        parkedEvents,
        'The warm reattach',
      );

      // ---- The cold rebuild: `after_seq=0` plus the approvals read, then a covered resume. --
      const beforeReload = traffic.requests.length;
      await page.reload();
      await expect(messageInput(page)).toBeVisible();
      const journalRead = (request: AgentRequest) => request.method === 'GET'
        && request.path === `/chat/runs/${rendered.runId}/events`;
      await expect.poll(
        () => traffic.requests.slice(beforeReload).filter(journalRead).length,
        { timeout: REBUILD_READ_WAIT_MS, intervals: [250, 500, 1_000] },
      ).toBeGreaterThanOrEqual(1);
      // The approvals read is issued after the journal stream completes, so this snapshot must
      // wait for that request: the journal request appears first, and slicing on that signal
      // alone reads the traffic before the reconcile is issued.
      await expect.poll(
        () => traffic.requests.slice(beforeReload)
          .filter((request) => request.method === 'GET' && request.path === '/chat/approvals').length,
        { timeout: REBUILD_READ_WAIT_MS, intervals: [250, 500, 1_000] },
      ).toBeGreaterThanOrEqual(1);
      const rebuildTraffic = traffic.requests.slice(beforeReload);
      // Proof 6a: the rebuild restarts the journal from zero, because no transcript is
      // persisted locally, and reconciles the pending approvals for its resume coverage.
      expect(
        rebuildTraffic.filter(journalRead).map((request) => new URL(request.url).searchParams.get('after_seq')),
        'the cold rebuild reads the journal from after_seq=0',
      ).toContain('0');
      expect(
        rebuildTraffic.filter((request) => request.method === 'GET' && request.path === '/chat/approvals').length,
        'the cold rebuild reconciles the pending approvals read',
      ).toBeGreaterThanOrEqual(1);
      // Proof 6b: the parked run is repainted, and its official ToolFallback gate is offered
      // again — the surface asks the same question because the journal is the only copy of the
      // answer. The rebuilt gate carries no data attribute: its identity is still the wire
      // interrupt id, which the outbound resume below must name.
      const rebuilt = await renderedStartVtoGate(page, 'The cold rebuild');
      const rebuiltGate = rebuilt.gate;
      // No duplicated part: the rebuilt transcript renders no more assistant messages than the
      // journal's own message snapshot carries. A repaint that applied the stream twice would
      // render twice as many.
      const snapshot = snapshotMessagesOf(parkedEvents);
      expect(
        await page.locator(ASSISTANT_MESSAGE).count(),
        'the repainted transcript renders no more assistant messages than the journal snapshot carries',
      ).toBeLessThanOrEqual(snapshot.length);

      // ---- The continuation: one covered `resume[]` on the same thread. --------------------
      // Proof 2b: the rebuilt gate's Allow press is a covered `RunAgentInput.resume[]` on the
      // parked run's own `threadId`, and the old decision route is never used.
      const resume = await pressAllow(
        page,
        agentOrigin,
        serviceUrl,
        headers,
        rebuiltGate,
        'The continuation the rebuilt gate dispatched',
      );
      expect(resume.status, 'the continuation must be accepted as a stream').toBe(200);
      expectWellFormedAguiStream(resume.stream, 'The continuation protocol run');
      const [answer] = expectAllowResume(
        resume,
        parked.identity.threadId,
        parked.interrupts,
        'The continuation',
      );
      expect(answer.interruptId, 'the resume answers the interrupt the wire named, without a DOM hook').toBe(interrupt.id);
      const continuedIdentity = protocolIdentityOf(resume.stream, 'The continuation protocol run');
      expect(continuedIdentity.threadId, 'the continuation reuses the parked run\'s thread').toBe(parked.identity.threadId);
      expect(continuedIdentity.durableRunId, 'the continuation continues the same durable run').toBe(rendered.runId);
      expect(continuedIdentity.attempt, 'one resume invocation bumps the durable attempt exactly once')
        .toBe(parked.identity.attempt + 1);
      const continuedTerminator = resume.stream.events[resume.stream.events.length - 1];
      expect(continuedTerminator.type, 'an approved continuation closes its protocol run with a terminator')
        .toBe('RUN_FINISHED');
      expect(outcomeTypeOf(continuedTerminator), 'a continued run that finishes states the success outcome').toBe('success');
      // The resumed run is no longer action-pending, so the official DefaultToolGroup collapses
      // and its panel — including the ToolFallback — unmounts. The try-on run may also have
      // completed tool calls from a permitted specialist lookup, so expand every official tool
      // group through its own trigger and bind the completed call by its start_vto trigger label,
      // not by assuming it is the page's only ToolFallback or its group's only tool call.
      const usedToolCall = await completedStartVtoFallback(page, 'The approved continuation');
      const usedGroup = page.locator('[data-slot="tool-group-root"]').filter({ has: usedToolCall });
      await expect(usedGroup, 'the completed start_vto call belongs to one official ToolGroup').toHaveCount(1);
      const approvalMessage = page.locator(ASSISTANT_MESSAGE).filter({ has: usedToolCall });
      await expect(approvalMessage, 'the completed start_vto call is rendered in one assistant message').toHaveCount(1);
      const usedGroupTrigger = usedGroup.locator('[data-slot="tool-group-trigger"]');
      await expect(usedGroupTrigger, 'the owning ToolGroup states a positive tool-call count')
        .toContainText(/[1-9][0-9]* tool calls?/);
      const usedToolTrigger = usedToolCall.locator(TOOL_FALLBACK_TRIGGER_LABEL);
      await expect(usedToolTrigger, 'the completed tool call states the official Used tool label')
        .toContainText('Used tool');
      await expect(usedToolTrigger).toContainText(APPROVAL_TOOL);
      const usedFallbackTrigger = usedToolCall.locator('[data-slot="tool-fallback-trigger"]');
      if (await usedFallbackTrigger.getAttribute('aria-expanded') !== 'true') {
        await usedFallbackTrigger.click();
      }

      // ---- The terminal run, and the effect it produced. ----------------------------------
      const run = await waitForAgentRunPage(page.request, serviceUrl, headers, rendered.runId,
        (candidate) => candidate.terminal && candidate.events.length > 0
          && candidate.events[candidate.events.length - 1].kind === 'RUN_FINISHED', {
          timeout: AGENT_RUN_TERMINAL_WAIT_MS,
          description: 'The approved run must reach its terminal status with its terminator committed',
        });
      // The attempt's generation list is read, and every observed row captured, before any
      // assertion can throw: on a red result the teardown must still dispose of the rows and
      // their objects, and a wire-shape failure must not leave them behind.
      const generations = await listGenerations(page, serviceUrl, headers);
      for (const generation of generations.generations) captured.push({ kind: 'outfit_generation', id: generation.id });
      expect(run.status, 'an approved tool call that succeeded ends the run as a success').toBe('succeeded');

      const terminalEvents = wireEventsOf(run);
      const terminalRuns = protocolRunsOf(rendered.runId, terminalEvents);
      expect(terminalRuns, 'one park and one continuation are exactly two protocol runs').toHaveLength(2);
      expect(terminalRuns[0].terminator.type, 'the parked protocol run ended with a finish').toBe('RUN_FINISHED');
      expect(outcomeTypeOf(terminalRuns[0].terminator), 'the parked protocol run ended on the interrupt').toBe('interrupt');
      expect(terminalRuns[1].terminator.type, 'the continuation ended with its own finish').toBe('RUN_FINISHED');
      expect(outcomeTypeOf(terminalRuns[1].terminator), 'the continuation closed the run successfully').toBe('success');
      expect(
        terminalEvents.filter((event) => event.type === 'RUN_ERROR'),
        'a succeeded run carries no RUN_ERROR frame',
      ).toHaveLength(0);
      // The approved call's own result is the generation handle the Agent recorded; the
      // reopened official ToolFallback must render that result, not just its label.
      const approvedResults = terminalEvents.filter((event) => (
        event.type === 'TOOL_CALL_RESULT' && event.payload.toolCallId === interrupt.toolCallId
      ));
      expect(approvedResults, 'the approved call records exactly one tool result').toHaveLength(1);
      expect(toolResultErrorOf(approvedResults[0]), 'the approved tool result is not an error').toBeUndefined();
      const approvedContent = approvedResults[0].payload.content;
      if (typeof approvedContent !== 'string') {
        throw new AgentWireFailure('the approved tool result carries no JSON content string');
      }
      const approvedValue = JSON.parse(approvedContent) as { generationId?: unknown };
      expect(typeof approvedValue.generationId, 'the approved tool result names the generation it created').toBe('string');
      const approvedGenerationId = approvedValue.generationId as string;
      expect(approvedGenerationId, 'the approved tool result states a non-empty generation handle').not.toBe('');
      await expect(usedToolCall.locator(TOOL_FALLBACK_RESULT), 'the reopened fallback carries the approved result')
        .toContainText(approvedGenerationId, { timeout: AGENT_DECISION_WAIT_MS });
      await expectNoDangerBanner(page, 'The approved try-on continuation');
      // Proof 3 over the whole try-on run: the closed parked and resumed invocations may carry a
      // balanced `wardrobe_scout` pair from a permitted lookup before `start_vto`; they must
      // balance their subagent facts and leave none open at their terminators.
      expectClosedSubagentsBalanced(terminalRuns, 'The try-on run');
      // Proof 2c: nothing ever posted to the deleted decision route, and it answers 404.
      expect(
        traffic.requests.filter((request) => request.method === 'POST' && request.path.startsWith('/chat/approvals/')),
        'nothing may post to the deleted POST /chat/approvals/{id}',
      ).toEqual([]);
      const deleted = await postDeletedApprovalDecision(page.request, serviceUrl, headers, rendered.approvalId);
      expect(deleted.status, 'POST /chat/approvals/{id} must not exist: resume[] is the only decision ingress').toBe(404);

      // Proof 7: exactly one effect, read from the Service's own system of record: one
      // generation row for the attempt, one credit below the attempt's baseline, and one row on
      // the attempt's own outfit. Never two.
      expect(generations.total, 'the approved tool call executes exactly one effect').toBe(1);
      expect(generations.generations).toHaveLength(1);
      expect(await dailyCredits(page, serviceUrl, headers), 'exactly one credit is spent by the attempt')
        .toBe(baselineCredits - 1);
      const outfitAfter = await readOutfit(page, serviceUrl, headers, outfit.id);
      expect(outfitAfter.generationCount, 'the attempt\'s one outfit gains exactly one generation row').toBe(1);
      expect(outfitAfter.wearableItems.map((item) => item.id)).toEqual([garment.id]);

      // The product assertion stands on its own; teardown runs separately in afterEach.
      productResult = 'passed';
    } finally {
      traffic.stop();
    }
  });
});

test.describe('Agent task killed mid-run recovers with no second effect @full-stack', () => {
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
    const park = await chatTurnFrom(
      page,
      agentOrigin,
      serviceUrl,
      headers,
      async () => {
        await messageInput(page).fill(TRY_ON_SENTENCE);
        assertE2EExecution();
        await sendMessage(page).click();
      },
      'The chat turn the drill sent',
    );
    expect(park.status, 'the chat turn must be accepted as a stream').toBe(200);
    expectWellFormedAguiStream(park.stream, 'The drill\'s parked protocol run');
    const parked = expectInterruptingPark(park.stream, 'The drill\'s parked protocol run');

    const rendered = await readRenderedApproval(page, serviceUrl, headers, parked.interrupts);
    await expectNoDangerBanner(page, 'The drill\'s parked try-on turn');

    // The task is observed while the run is parked, before the decision: discovery must not sit
    // inside the kill window, or the resumed drive can finish before the stop lands.
    const ecs = agentEcsClient();
    const observation = await observeRunningAgentTask(ecs);
    expect(observation.lastStatus).toBe('RUNNING');
    expect(observation.startedAt).toBeTruthy();

    const resume = await pressAllow(page, agentOrigin, serviceUrl, headers, rendered.gate, 'The drill\'s continuation');
    expect(resume.status, 'the continuation must be accepted as a stream').toBe(200);
    expectAllowResume(resume, parked.identity.threadId, parked.interrupts, 'The drill\'s continuation');
    const resumeIdentity = protocolIdentityOf(resume.stream, 'The drill\'s continuation');

    // The stop goes out immediately after the continuation is accepted, on the task observed
    // while the run was parked — no re-listing, so the stop cannot lose a race with discovery.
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
    // most 60 s of remaining lease + 15 s to the next pass + one drive, asserted at 180 s. The
    // sweep's claim is observable on the wire because every invocation's protocol run id is
    // `${durableRunId}#${attempt}` and the claim bumps the attempt (`chat.runs.attempt` is bumped
    // by every invocation, so a re-driven run opens a terminator at a higher attempt). A run that
    // settles without a higher-attempt invoke means the drive finished before the stop landed;
    // the poll throws that named "kill window was missed" failure at its first observation, with
    // the task's stop evidence attached, instead of waiting out the bound.
    const settled = await waitForAgentRunPage(page.request, serviceUrl, headers, rendered.runId, async (candidate) => {
      const scan = scanInvocations(candidate.runId, wireEventsOf(candidate));
      const recovered = scan.closed.filter((invocation) => invocation.attempt > resumeIdentity.attempt);
      const stillOpen = scan.open.filter((invocation) => invocation.attempt > resumeIdentity.attempt);
      if (recovered.length > 1) {
        await captureGenerations();
        throw new AgentWaitFailure(
          `The killed run ${rendered.runId} carries ${recovered.length} recovered invocations (attempts `
          + `${recovered.map((invocation) => invocation.attempt).join(', ')}); exactly one recovery is expected`,
        );
      }
      if (recovered.length === 1 && stillOpen.length === 0) return true;
      if (candidate.terminal) {
        await captureGenerations();
        const lastAttempt = scan.closed[scan.closed.length - 1]?.attempt ?? 'unread';
        throw new AgentWaitFailure(
          `The kill window was missed: the run settled ${candidate.status} at attempt ${lastAttempt} `
          + 'before the stop produced a recovery. ' + await missedKillWindowEvidence(ecs),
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
    const settledScan = scanInvocations(rendered.runId, wireEventsOf(settled));
    const recoveredRuns = settledScan.closed.filter((invocation) => invocation.attempt > resumeIdentity.attempt);
    expect(recoveredRuns, 'the recovery scan claims the expired lease exactly once').toHaveLength(1);
    const recovered = recoveredRuns[0];
    const recoveredTerminator = recovered.terminator;
    expect(recovered.attempt, 'one recovery claim bumps the durable attempt exactly once')
      .toBe(resumeIdentity.attempt + 1);
    // This drill sends a try-on sentence too, and under model-owned tool choice it may consult
    // `wardrobe_scout` before `start_vto`. The closed invocations must therefore balance their
    // subagent facts and leave none open at their terminators. The killed invocation is
    // deliberately out of scope: it answered nobody, which is the fault the drill injects and the
    // recovery scan exists to heal. The real specialist invocation is proved on the approval
    // scene's wardrobe turn.
    expectClosedSubagentsBalanced(settledScan.closed, 'The recovered try-on run');

    // The fault was a task death the service healed from, not the agent being taken out of
    // service: ECS must run a replacement task. This is checked before any wake, because the
    // wake's run input needs the replacement task serving the service.
    const replacement = await waitForReplacementAgentTask(ecs, observation.taskArn, {
      timeout: AGENT_TASK_REPLACEMENT_WAIT_MS,
      description: 'The agent service must show a replacement RUNNING task',
    });
    expect(replacement.taskArn, 'the replacement is a different task').not.toBe(observation.taskArn);
    expect(replacement.lastStatus).toBe('RUNNING');

    // One effect, unchanged across the recovery: the Service's own reads are the system of
    // record, not the agent's receipts or a frame count. The effect may not exist yet: the
    // corrected window allows the kill to land before the tool call, and the sweeper holds no
    // user token, so a recovered drive that needs the Service parks `awaiting_grant` through the
    // one ingress ADR-0045 §5 keeps: a covered `resume[]` on the same thread. Either outcome
    // reads and captures every observed row before asserting, so a red result is still
    // disposable.
    const recoveredInterrupts = recoveredTerminator.type === 'RUN_FINISHED'
      ? interruptsOf(recoveredTerminator)
      : [];
    if (recoveredInterrupts.length > 0) {
      // A run that parks for a fresh user token is woken by a new protocol run on the same
      // thread whose `resume[]` answers the authorization interrupt, and the wake re-targets the
      // non-committed receipt under the new run token, so the attempt still executes one effect.
      expect(outcomeTypeOf(recoveredTerminator), 'a recovered park closes its protocol run with the interrupt outcome')
        .toBe('interrupt');
      const grants = recoveredInterrupts.filter((interrupt) => interrupt.reason === AUTHORIZATION_INTERRUPT_REASON);
      expect(grants, 'a token-less recovery parks on the authorization interrupt, not on a fresh approval')
        .toHaveLength(recoveredInterrupts.length);
      // The wake can commit the first effect before any of its assertions run, so the attempt's
      // rows are registered when the wake returns and again if it fails; the status assertion
      // follows the capture.
      const advanced = await (async () => {
        try {
          const wakeStatus = await postRunAgentInput(page.request, serviceUrl, headers, {
            threadId: parked.identity.threadId,
            messages: [{ role: 'user', content: TRY_ON_SENTENCE }],
            resume: grants.map((interrupt) => ({
              interruptId: interrupt.id,
              status: 'resolved',
              payload: {},
            })),
          }, AGENT_RUN_TERMINAL_WAIT_MS);
          expect(wakeStatus, 'the wake must be accepted as a new protocol run on the same thread').toBe(200);
          return await waitForAgentRunPage(page.request, serviceUrl, headers, rendered.runId,
            (candidate) => candidate.terminal, {
              timeout: GRANT_WAKE_WAIT_MS,
              description: 'The parked run must advance after the wake resumes its grant interrupt',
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

test.describe('Stylist chat records a refused tool call with no effect @regression @full-stack', () => {
  // One VTO-capable turn and one approval per attempt; no automatic retry.
  test.describe.configure({ retries: 0 });
  useAgentChatAttempt();

  test('records a refused tool call with no effect', async ({ page }) => {
    // The bound covers the approval gate, the arrangement, the decision, the refusal, the run's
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

    await openStylist(page);
    // Every chat response of this attempt is recorded, so "no 5xx" is asserted over the whole
    // scene rather than over the one step that happens to be checked. The recorder is scoped to
    // the agent's own `/chat` paths on the shared origin, so an unrelated Service read on that
    // same origin cannot make the assertion red.
    const traffic = recordAgentTraffic(page, agentOrigin);
    try {
      const park = await chatTurnFrom(
        page,
        agentOrigin,
        serviceUrl,
        headers,
        async () => {
          await messageInput(page).fill(TRY_ON_SENTENCE);
          assertE2EExecution();
          await sendMessage(page).click();
        },
        'The refused scene\'s chat turn',
      );
      expect(park.status, 'the chat turn must be accepted as a stream').toBe(200);
      expectWellFormedAguiStream(park.stream, 'The refused scene\'s parked protocol run');
      const parked = expectInterruptingPark(park.stream, 'The refused scene\'s parked protocol run');
      expect(parked.interrupts, 'the refused park names exactly one open approval').toHaveLength(1);
      const interrupt = parked.interrupts[0];

      const rendered = await readRenderedApproval(page, serviceUrl, headers, parked.interrupts);

      // The arrangement, between the gate and the decision: archive the approved outfit's only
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

      const resume = await pressAllow(
        page,
        agentOrigin,
        serviceUrl,
        headers,
        rendered.gate,
        'The refused scene\'s continuation',
      );
      expect(resume.status, 'the continuation must be accepted as a stream').toBe(200);
      expectWellFormedAguiStream(resume.stream, 'The refused scene\'s continuation protocol run');
      expectAllowResume(resume, parked.identity.threadId, parked.interrupts, 'The refused scene\'s continuation');

      // The refusal is observed within 15 s of the decision: a 4xx short-circuits the agent's
      // retry, so no retry window is asserted. On the AG-UI wire a tool error is a
      // `TOOL_CALL_RESULT` whose bounded content carries `{"error":"…"}` — there is no separate
      // tool-error event and no `RUN_ERROR`.
      const refused = await waitForAgentRunPage(page.request, serviceUrl, headers, rendered.runId,
        (candidate) => wireEventsOf(candidate).filter((event) => (
          event.type === 'TOOL_CALL_RESULT'
          && event.payload.toolCallId === interrupt.toolCallId
          && toolResultErrorOf(event) !== undefined
        )).length === 1, {
          timeout: AGENT_TOOL_FAILURE_WAIT_MS,
          description: 'The refused start_vto call must be recorded as one tool result on the run\'s own stream',
        });

      const run = await waitForAgentRunPage(page.request, serviceUrl, headers, rendered.runId,
        (candidate) => candidate.terminal && candidate.events.length > 0
          && candidate.events[candidate.events.length - 1].kind === 'RUN_FINISHED', {
          timeout: AGENT_RUN_TERMINAL_WAIT_MS,
          description: 'The run with a refused tool call must reach a terminal status with its terminator committed',
        });
      // Capture any observed generation row before a wire assertion can throw, for the same
      // reason as the approval scene: a red result must still be disposed of by the teardown.
      // The arrangement expects none.
      const generations = await listGenerations(page, serviceUrl, headers);
      for (const generation of generations.generations) captured.push({ kind: 'outfit_generation', id: generation.id });
      expect(run.status, 'a refused tool call ends the run as a recorded tool failure, not as a failure')
        .toBe('succeeded_with_tool_errors');

      const terminalEvents = wireEventsOf(run);
      const terminalRuns = protocolRunsOf(rendered.runId, terminalEvents);
      expect(terminalRuns, 'one park and one continuation are exactly two protocol runs').toHaveLength(2);
      expect(
        terminalRuns.map((candidate) => statusOfTerminator(candidate.terminator)),
        'the refusal scene publishes its park and then its terminal tool-error status',
      ).toEqual(['waiting_approval', 'succeeded_with_tool_errors']);
      expect(
        terminalEvents.filter((event) => event.type === 'RUN_ERROR'),
        'the refused tool call is not rendered as a failed stream',
      ).toHaveLength(0);
      // The refused scene sends a try-on sentence as well. Under model-owned tool choice its
      // closed invocations may carry a balanced `wardrobe_scout` pair from a permitted lookup
      // before `start_vto`; they must balance their subagent facts and leave none open at their
      // terminators. The real specialist invocation is proved on the approval scene's wardrobe
      // turn, not here.
      expectClosedSubagentsBalanced(terminalRuns, 'The refused try-on run');

      // The tool error must be the deployed Service's own answer, not the Agent's own pre-flight
      // path: the outfit is resolved at dispatch time, so nothing resolved would surface as
      // `no_saved_outfit` and never reach the Service. `ServiceCallError` builds the Service's
      // answer as exactly `the Service answered <status>`, so that shape is what proves the
      // refusal came from a tool call the deployed Service answered.
      const refusalEvents = wireEventsOf(refused).filter((event) => (
        event.type === 'TOOL_CALL_RESULT'
        && event.payload.toolCallId === interrupt.toolCallId
        && toolResultErrorOf(event) !== undefined
      ));
      expect(refusalEvents, 'the start_vto call carries exactly one refused tool result').toHaveLength(1);
      const toolError = toolResultErrorOf(refusalEvents[0]) ?? '';
      expect(toolError, 'the tool error is the deployed Service\'s own refusal').toMatch(/^the Service answered 4\d{2}$/);
      expect(toolError, 'the refusal is not the Agent\'s no-saved-outfit answer, which never reaches the Service')
        .not.toContain('no saved outfit');
      const refusalCallId = textOf(refusalEvents[0].payload.toolCallId);
      expect(refusalCallId, 'the refused result belongs to the toolCallId the park interrupt gated')
        .toBe(interrupt.toolCallId);
      const refusedResults = terminalEvents.filter((event) => (
        event.type === 'TOOL_CALL_RESULT' && event.payload.toolCallId === interrupt.toolCallId
      ));
      expect(refusedResults, 'the parked start_vto call has exactly one tool result').toHaveLength(1);
      expect(refusedResults[0].payload.toolCallId, 'the one result keeps the interrupt\'s toolCallId')
        .toBe(refusalCallId);

      // The Client's own official surface: the refused call is the one start_vto ToolFallback,
      // and its group may stand beside other tool calls from a permitted specialist lookup.
      // There is no product DOM hook for the call id; the wire ids above and the interrupt's
      // approval row bind the rendered start_vto call.
      const refusedStarts = terminalEvents.filter((event) => (
        event.type === 'TOOL_CALL_START' && event.payload.toolCallId === interrupt.toolCallId
      ));
      expect(refusedStarts, 'the refused start_vto call renders one TOOL_CALL_START').toHaveLength(1);
      expect(refusedStarts[0].payload.toolCallName, 'the started call is start_vto').toBe(APPROVAL_TOOL);
      const toolCall = await completedStartVtoFallback(page, 'The refused try-on turn');
      const toolGroup = page.locator('[data-slot="tool-group-root"]').filter({ has: toolCall });
      await expect(toolGroup, 'the refused tool call renders in one official ToolGroup').toHaveCount(1);
      const toolGroupTrigger = toolGroup.locator('[data-slot="tool-group-trigger"]');
      await expect(toolGroupTrigger, 'the owning ToolGroup states a positive tool-call count')
        .toContainText(/[1-9][0-9]* tool calls?/);
      const toolTrigger = toolCall.locator(TOOL_FALLBACK_TRIGGER_LABEL);
      await expect(toolTrigger, 'the completed call states the official Used tool label').toContainText('Used tool');
      await expect(toolTrigger).toContainText(APPROVAL_TOOL);
      // Expanding a collapsed tool group remounts its ToolFallback closed; open the fallback's
      // own trigger before asserting the result it renders for the refused call.
      const resultTrigger = toolCall.locator('[data-slot="tool-fallback-trigger"]');
      if (await resultTrigger.getAttribute('aria-expanded') !== 'true') {
        await resultTrigger.click();
      }
      await expect(toolCall.locator(TOOL_FALLBACK_RESULT), 'the rendered call carries the Service\'s refusal text')
        .toContainText(toolError, { timeout: AGENT_DECISION_WAIT_MS });
      await expect(page.getByRole('alert'), 'no danger banner stands in for the recorded tool failure').toHaveCount(0);

      // No effect: the attempt's read shows no generation row, no credit movement and no row on
      // its own outfit.
      expect(generations.total, 'the refused tool call executes no effect').toBe(0);
      expect(generations.generations).toHaveLength(0);
      expect(await dailyCredits(page, serviceUrl, headers), 'the refused attempt spends no credit')
        .toBe(baselineCredits);
      const outfitAfter = await readOutfit(page, serviceUrl, headers, outfit.id);
      expect(outfitAfter.generationCount, 'the refusal writes no generation row for the outfit').toBe(0);

      // Every chat write and read of the attempt answered 2xx, and the two agent calls the scene
      // depends on happened exactly the way the design states them: one turn, and one continuation
      // carrying `resume[]`.
      const nonSuccess = traffic.responses.filter((entry) => entry.status < 200 || entry.status >= 300);
      expect(nonSuccess, 'every chat response of the attempt must be 2xx').toEqual([]);
      expect(traffic.responses.filter((entry) => entry.method === 'POST' && entry.path === '/chat'),
        'one turn and one continuation, both accepted as a stream').toHaveLength(2);
      expect(traffic.requests.filter((entry) => entry.method === 'POST' && entry.path.startsWith('/chat/approvals/')),
        'nothing may post to the deleted POST /chat/approvals/{id}').toEqual([]);
      // No journal read is expected after this decision. The scene decides on a live park, so the
      // Client submits `resume[]` through the runtime and applies the continuation stream; a
      // journal read is the reconnect and cold-rebuild behaviour (`stylist_chat_frontend.md`
      // §6.1 warm reattach and cold rebuild), not a post-decision one.

      // The deleted route answers 404 in this scene too: the ingress a refusal scene must not
      // depend on is gone for every scenario, not only the one that asserts it first.
      const deleted = await postDeletedApprovalDecision(page.request, serviceUrl, headers, rendered.approvalId);
      expect(deleted.status, 'POST /chat/approvals/{id} must not exist').toBe(404);

      // The product assertion stands on its own; teardown runs separately in afterEach.
      productResult = 'passed';
    } finally {
      traffic.stop();
    }
  });
});
