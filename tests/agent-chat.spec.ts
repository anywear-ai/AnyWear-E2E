import { expect, login, test } from './support/fixtures.js';
import { fileURLToPath } from 'node:url';
import { createHash, randomUUID } from 'node:crypto';
import { ListTasksCommand, type ECSClient } from '@aws-sdk/client-ecs';
import type { APIResponse, BrowserContext, Locator, Page, Response } from '@playwright/test';
import { assertE2EExecution } from '../scripts/execution-guard.mjs';
import { requireEnvironment } from './support/account.js';
import { CLIENT_VERSION_HEADERS } from './support/client-version.js';
import {
  DirectTeardown,
  quarantinesScope,
  type ProductResult,
  type ResourceRef,
} from './support/cleanup-operation.js';
import { closeAttemptBusinessCleanup } from './support/attempt-cleanup-registry.js';
import {
  readServiceJson,
  serviceOriginOf,
  serviceResponseMatcher,
} from './support/service-json-response.mjs';
import { openFittingRoomDetail } from './support/fitting-room.js';
import {
  expectDurableUserImagePart,
  historyActivityOf,
  imageActivitiesOf,
  imageUrlRequestCount,
  imageUrlsAnswerOf,
  journalUserImagePartsOf,
  newestWireUserMessage,
  newestWireUserImages,
  readAgentImageCapabilities,
  readThreadHistory,
  recordImageUrlsTraffic,
  renderedChatMessages,
  signedUrlOwners,
  toolCallArgumentsOf,
  userImagePartsOfMessage,
  userMessageTextOf,
  type ImageUrlsExchange,
  type ImageUrlsTraffic,
  type RenderedChatMessage,
} from './support/agent-chat-images.js';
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
  PENDING_ASSISTANT_REPLY_SLOT,
  START_VTO_APPROVAL_POLICY,
  START_VTO_CREDIT_COST,
  TRY_ON_SELECTION_MIN_CLIENT_VERSION,
  TRY_ON_SELECTION_VERSION,
  AgentWaitFailure,
  AgentWireFailure,
  agentOriginOf,
  agentResponseMatcher,
  agentURLOf,
  assertAgentHealthy,
  attemptOfRunId,
  chatStreamOf,
  durableRunIdOfRunId,
  expectedAssistantTranscript,
  interruptsOf,
  observeJournalKeepalives,
  outcomeTypeOf,
  postDeletedApprovalDecision,
  postRunAgentInputRefusal,
  postRunAgentInput,
  postRunAgentInputTurn,
  postSelectionRevision,
  protocolRunsOf,
  readAgentRunPage,
  readAgentTryOnSelectionCapability,
  readPendingApprovals,
  renderedAssistantTranscript,
  readChatStreamBody,
  resumeOfRunInput,
  scanInvocations,
  selectionRevisionPath,
  settleCapturedGenerations,
  singleBranchAdmissionOf,
  snapshotMessagesOf,
  startVtoGarmentSummary,
  startVtoGarmentDisplayName,
  startVtoOutfitDisplayName,
  startVtoOutfitSummary,
  statusOfTerminator,
  subagentFactsOf,
  subagentsOpenAtTerminator,
  threadIdOfRunInput,
  toolResultErrorOf,
  toolResultPayloadOf,
  waitForAgentRunPage,
  waitForPendingApproval,
  wireEventsOf,
  type AguiEvent,
  type ChatStream,
  type KeepaliveObservation,
  type ProtocolRun,
  type StartVtoApprovalSummary,
  type WireInterrupt,
} from './support/agent-chat.js';
import { newestRootVisibleReplyWireId } from './support/retry-anchor.js';
import {
  completedEditTranscriptRevision,
  successfulRetryTranscriptRevision,
} from './support/transcript-revision.js';
import {
  StopCancelContractViolation,
  StopLifecycleContractViolation,
  classifyPreStopTerminalSuccess,
  clientRunIdFromRunAgentInput,
  stopCancelControlViolations,
  stopCancelJournalViolations,
  stopCancelSettledViolations,
  stopRaceDecision,
  type StopCancelControlEvidence,
  type StopCancelDecision,
  type StopControlObservation,
  type StopRaceDecision,
} from './support/stop-cancel-outcome.js';
import {
  durableRunIdFromPartialStream,
  raceStopAttempt,
  type StopAttemptRaceOutcome,
  type StopCompletedStreamProof,
  type StopObservedStreamState,
} from './support/stop-attempt-race.js';
import { assistantHistoryPresentsRetiredReply } from './support/retired-assistant-reply.js';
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
import {
  assistantReplyRoot,
  DELEGATED_CARD_LABEL,
  delegatedRootReplyText,
  delegatedTaskCard,
  delegatedTaskCardHeader,
  delegatedTaskCards,
  expectCancelledDelegatedWire,
  expectCompletedDelegatedWire,
  expectRootWardrobeImages,
  historyDescriptorsOf,
  historyReplyText,
  observedTaskCardStates,
  observeTaskCardStates,
  renderedRootReplies,
  renderedTopLevelReplyCount,
  type RootReplyFigure,
} from './support/agent-delegated.js';
import { committedReplyShowsExpectedText } from './support/committed-reply-visibility.js';
import { rootFigureLoadState } from './support/root-figure-load.js';
import { showWardrobeImagePrompt } from './support/show-wardrobe-prompt.js';
import { findForbiddenPendingApprovalCopy } from './support/pending-approval-copy.js';
import {
  wardrobeImageCaption,
  wardrobeImageName,
  wardrobeItemLabel,
} from './support/wardrobe-item-name.js';

/**
 * The chat agent inside the Beta release gate, on the AG-UI wire (#460).
 *
 * The deployed scenes prove the deterministic claims the gate makes about the stylist chat
 * surface: one approval executes exactly one effect, a denied try-on executes no effect, an
 * approved attempt that returns a tool error has no effect, an agent task killed mid-run
 * recovers with no second effect, a tool call the deployed Service refuses ends the run as a
 * recorded tool failure with no effect, and images travel in both directions through the
 * official composer, the approval-gated wardrobe copy, the wardrobe-image activity and the
 * conversation-wide history. The four #527 scenes capture the real model's pending prose, parked
 * snapshot/gate facts and complete final committed root reply as JSON wording evidence for the
 * OPEN Acceptance wording review; no Development oracle classifies that wording.
 * They drive the deployed Client's summoned Stylist layer over the Workbench (the official
 * assistant-ui `Thread` with its `Message input`/`Send message` composer, and the official
 * `ToolFallback` approval gate with its `Allow`/`Deny` controls and, once the continuation
 * settles, its `Used tool` result) and observe the deployed agent through its own public reads (`GET /chat/health`,
 * `GET /chat/runs/{id}/events`, `GET /chat/approvals`) plus the Service's own system of record
 * (`GET /vto/generations`, `GET /outfits`, `GET /users/me`). No CloudWatch grant, no ledger and
 * no committed revision file is involved: the evidence is the gate run and these reads.
 *
 * **The #517 entry and transcript.** Every scene enters through the fixed floating `Ask Stylist`
 * launcher on a signed-in Workbench route; `openStylist` waits for the named Stylist region and
 * composer while asserting the URL, browser history length and document stay unchanged, and the
 * top-row chat link is absent. A reload starts with the layer closed, so
 * `reloadAndOpenStylist` reloads the same Workbench URL and re-summons the layer, whose
 * per-subject store restores the selection. Under #528 the session transcript is one linear
 * chain: earlier-user Edit remains (including the earlier text-only prompt), only the newest
 * committed reply offers Retry, and no arbitrary-reply Refresh/Reload, branch picker/count,
 * view-original/undo/rollback reveal or Export control is accepted. Option B renders every
 * text-only prompt once and interleaved in order after reload; the three #528 scenarios prove
 * the destructive Edit cut, newest-leaf Retry success, its Deny rollback and the Stop outcome
 * branches, plus the
 * fresh-account cutover boundary. The final scene covers the server-backed conversation list,
 * inline Rename, the official Delete chat Dialog and asset survival across two signed-in
 * browser contexts.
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
 * 6. *A cold rebuild from `after_seq=0`* — the approval scene reloads the Workbench and
 *    re-summons the layer while the run is parked and requires the Client's own reads
 *    (`after_seq=0` plus `GET /chat/approvals`), the parked run repainted, and its covered
 *    resume offered.
 * 7. *One approval producing exactly one effect* — the approval scene reads the Service's own
 *    rows: one generation, one credit movement, one generation on the attempt's outfit.
 *
 * Why one file with `mode: 'serial'`: the agent service runs `desiredCount: 1`, so the recovery
 * scene takes the whole agent down for about a minute. The destructive stop must never overlap
 * another agent scenario, and no other `@regression` scenario touches `/chat`. Within the file
 * the approval scene runs first, then the kill, then the refused call and the three #527
 * real-model wording-evidence scenes, then the image-chat scene, the delegated-reply scenes,
 * the active-Stop scene, the destructive Edit / newest-leaf Retry scenes, the
 * conversation-session scene and the three #529 explicit try-on selection scenes.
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
 * model-facing contract, and no regular expression routes this sentence. Under #529 a try-on
 * tool call needs an explicit selector, so the prompt names the exact saved Outfit the scene
 * seeded instead of relying on a bare or newest-default reference. The observable outcome is
 * still the root model's choice of `start_vto`, which ends the protocol run in the one real
 * approval park whose interrupt carries the server-derived summary rendered beside the official
 * `ToolFallback`.
 */
function tryOnOutfitSentence(outfit: Outfit): string {
  return `Please try on my saved Outfit "${startVtoOutfitDisplayName(outfit.name)}".`;
}

/**
 * The two earlier misleading assistant paragraphs the reported Beta conversation carried as
 * canonical history (#527).
 *
 * They are seeded verbatim as the opening transcript of a brand-new AG-UI thread through the
 * public `POST /chat` `RunAgentInput.messages`; the deployed Agent admits that transcript on a
 * new thread without any private database write. The real model then receives both paragraphs
 * beside the real approved `start_vto` result, which is the imitation loop a clean conversation
 * cannot exercise.
 */
const CONTAMINATED_HISTORY = [
  { role: 'user', content: 'Try on my saved outfit.' },
  {
    role: 'assistant',
    content: "Yes — I've opened the try-on for your newest saved outfit. You'll see an **Allow / Deny** prompt; nothing is generated or charged until you choose **Allow**. Just approve it and the try-on will run.",
  },
  { role: 'user', content: 'Try on my saved outfit again.' },
  {
    role: 'assistant',
    content: "Yes — the try-on is open and waiting on your approval. You'll see an **Allow / Deny** prompt for your newest saved outfit; nothing is generated or charged until you tap **Allow**.",
  },
] as const;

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
/**
 * The fixed #527 policy sentence every explicit-selection `start_vto` summary ends with.
 *
 * Under #529 the interrupt's `message` is the Agent's server-derived selection summary (exact
 * names/count/credit wording) that appends this sentence; it is no longer the whole message.
 * Every other approval-gated tool keeps the generic `approval required for <tool>` message
 * (`ADD_WARDROBE_IMAGE_TOOL` below).
 */
const APPROVAL_PROMPT = START_VTO_APPROVAL_POLICY;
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

/** The exact Path A gate message for a tool: `start_vto` has its own policy copy. */
function approvalPromptFor(tool: string): string {
  return tool === APPROVAL_TOOL ? APPROVAL_PROMPT : `approval required for ${tool}`;
}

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

/** One gallery image on the Service's wardrobe item read. */
interface WardrobeImageEntry {
  imageId: string;
  isPrimary: boolean;
  view: string | null;
}

/** The wardrobe item read model the deployed Service returns for one captured item. */
interface WardrobeItemDetail extends WardrobeItem {
  images: WardrobeImageEntry[];
}

/** One member row of the Service's outfit read model, including its display facts. */
interface OutfitMember {
  id: string;
  name: string | null;
  category: string;
  archivedAt: string | null;
  images: unknown[];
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
  wearableItems: OutfitMember[];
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

/** One tagged garment the attempt uploaded, with the raw name the Agent's summary reads. */
interface TaggedGarment {
  readonly id: string;
  /** The visible wardrobe label (`name || category || 'wardrobe item'`). */
  readonly label: string;
  readonly name: string | null;
  readonly category: string | null;
}

/**
 * The Agent's exact saved-Outfit summary for a Service outfit read model.
 *
 * The facts come from the same owner-scoped read the Agent consumes; the expected message is
 * derived here independently instead of being read back from the deployed output it checks.
 */
function outfitTryOnSummary(outfit: Outfit): StartVtoApprovalSummary {
  return startVtoOutfitSummary(outfit.name, outfit.wearableItems.map((member) => ({
    id: member.id,
    name: member.name,
    category: member.category,
    archived: member.archivedAt !== null,
    hasImage: Array.isArray(member.images) && member.images.length > 0,
  })));
}

/** The Agent's exact ordered direct-garment summary for the attempt's own tagged garments. */
function garmentTryOnSummary(garments: readonly TaggedGarment[]): StartVtoApprovalSummary {
  return startVtoGarmentSummary(garments.map((garment) => ({
    id: garment.id,
    name: garment.name,
    category: garment.category,
    archived: false,
    hasImage: true,
  })));
}

/**
 * The bearer headers of a current Client (at the Agent's explicit-selection floor).
 *
 * Direct `POST /chat` resumes carry the same `X-AnyWear-Client-Version` header the browser
 * sends. The committed Service floor stays what direct Service reads present; an explicit
 * selection `approved:true` is refused below the Agent's per-gate minimum.
 */
function agentSelectionHeaders(
  headers: Record<string, string>,
  minClientVersion = TRY_ON_SELECTION_MIN_CLIENT_VERSION,
): Record<string, string> {
  return { ...headers, 'X-AnyWear-Client-Version': String(minClientVersion) };
}

/**
 * Create one garment through the real Client wardrobe flow and wait for auto-tagging to reach
 * terminal `ready`.
 *
 * Auto-tagging may finish `ready` with a null name (the Service stores `name || null`), so the
 * label the Fitting Room's `Wardrobe` area lists falls back to `name || category || 'wardrobe
 * item'`, exactly as the shared prompt/accessible-name label does. `ready` is also what gives
 * the item the stored image the add path requires. The flow is the same one `tests/vto.spec.ts`
 * drives and stays local to the spec: it is the Client's own surface, and no other file needs it.
 */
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
  const label = wardrobeItemLabel(latestItem?.name, latestItem?.category);
  return {
    id: accepted.itemId,
    label,
    name: latestItem?.name ?? null,
    category: latestItem?.category ?? null,
  };
}

/**
 * Open the delivered two-layer Fitting Room and return the room it was opened for.
 *
 * The shared helper drives the Fitting Rooms landing, its room switcher and `Start try-on`
 * into the room-name-first detail, where it asserts the room context label, all five steps
 * and the `Wardrobe` / `To try on` regions. `GET /fitting-rooms` is the creating read, so
 * entering the landing creates no room of the attempt's own.
 *
 * This wrapper keeps the default-room assertion of this file: the default room is first in
 * the Service's order.
 */
async function openFittingRoom(page: Page, serviceJson: ServiceJson): Promise<FittingRoom> {
  const opened = await openFittingRoomDetail(page, serviceJson);
  expect(opened.isDefault).toBe(true);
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
 * Assert the #528 single-branch transcript exposes no withdrawn branch or refresh surface.
 *
 * Earlier-user Edit is now the delivered control and is deliberately not asserted absent here;
 * the reply-level replacement is newest-only Retry (asserted where a committed reply exists).
 * Refresh/Reload, branch Previous/Next, More/Export and the branch picker are removed from the
 * whole conversation view. The picker assertion is document-wide, not merely layer-scoped, so a
 * portal or sibling node cannot hide a branch count outside the named region.
 */
async function expectSingleBranchReplyControls(page: Page, description: string): Promise<void> {
  const layer = stylistLayer(page);
  for (const name of ['Refresh', 'Reload', 'Previous', 'Next', 'More']) {
    await expect(
      layer.getByRole('button', { name, exact: true }),
      `${description}: the single-branch summoned layer exposes no ${name} reply control`,
    ).toHaveCount(0);
  }
  await expect(
    layer.getByText('Export as Markdown', { exact: true }),
    `${description}: the single-branch summoned layer exposes no Export action`,
  ).toHaveCount(0);
  await expect(
    page.locator('.aui-branch-picker-root'),
    `${description}: no BranchPicker exists anywhere in the page, portal or pending view`,
  ).toHaveCount(0);
}

/**
 * Assert only the newest committed assistant reply offers the message-level Retry action.
 *
 * This is the #528 replacement for the withdrawn arbitrary-reply Refresh expectation: an older
 * reply has no Retry action at all (not even on hover/focus), while the last committed reply
 * offers the action at rest. The method is only called once a committed terminal reply exists;
 * during an active, parked or unresolved run the controls are asserted unavailable instead.
 */
async function expectNewestRetryOnly(page: Page, description: string): Promise<void> {
  const replies = await renderedRootReplies(page);
  expect(replies.length, `${description}: there is a committed reply to own the Retry action`)
    .toBeGreaterThan(0);
  for (let index = 0; index < replies.length - 1; index += 1) {
    await expect(
      assistantReplyRoot(page, index).getByRole('button', { name: 'Retry', exact: true }),
      `${description}: older reply ${index} exposes no Retry action`,
    ).toHaveCount(0);
  }
  await expect(
    assistantReplyRoot(page, replies.length - 1).getByRole('button', { name: 'Retry', exact: true }),
    `${description}: the newest committed reply offers Retry`,
  ).toBeVisible({ timeout: AGENT_CARD_WAIT_MS });
}

/**
 * Wait for #528's visible terminal-settlement boundary before expanding completed tools.
 *
 * RUN_FINISHED arms revisionPending (hiding Retry) and schedules coldRebuild -> applyRead ->
 * readThreadHistory -> buildConversationHistory -> replaceCanonicalThread. readThreadHistory
 * clears revisionPending before the thread replacement, but these approval/refusal replies are
 * text-only: hydrateMessageImages has no image ids to fetch, so the rebuild completes in
 * microtasks and replaceCanonicalThread's flushSync resets the thread in the same turn. A later
 * browser task can observe the newest reply's visible Retry only after that reset has discarded
 * the component-local tool-group state. Retry is gated by operations.retry and every guard
 * (including revisionPending); do not replace this visible boundary with a sleep or wire wait.
 */
async function waitForTerminalCanonicalSettle(page: Page, description: string): Promise<void> {
  await expect.poll(async () => {
    const replies = await renderedRootReplies(page);
    return replies.length > 0 && replies[replies.length - 1].retryButtons === 1;
  }, { timeout: AGENT_CARD_WAIT_MS, intervals: [100, 250, 500, 1_000] }).toBe(true);
  await expectNewestRetryOnly(page, description);
}

/**
 * Assert the approved desktop `autohide="not-last"` action-bar reveal in the summoned layer.
 *
 * At rest only the latest assistant reply's Copy action exists. An earlier reply reveals its
 * own Copy action while the pointer is over that reply or keyboard focus is inside its
 * focusable message root, and hides it again when the pointer/focus leaves. The withdrawn
 * branch/refresh controls must stay absent in every revealed state, and only the newest
 * committed reply may expose Retry.
 */
async function expectDesktopReplyCopyReveal(page: Page, description: string): Promise<void> {
  const readCopyButtons = async (): Promise<readonly number[]> => (
    await renderedRootReplies(page)
  ).map((reply) => reply.copyButtons);
  const replyCount = (await renderedRootReplies(page)).length;
  expect(replyCount, `${description}: the transcript has earlier and latest replies to check`)
    .toBeGreaterThan(1);
  const atRest = [...Array.from({ length: replyCount - 1 }, () => 0), 1];
  // Park the pointer over the composer so a stale hover cannot satisfy the at-rest read.
  await messageInput(page).hover();
  await expect.poll(readCopyButtons, {
    timeout: AGENT_CARD_WAIT_MS,
    intervals: [100, 250, 500, 1_000],
  }).toEqual(atRest);
  await expectSingleBranchReplyControls(page, `${description} at rest`);
  await expectNewestRetryOnly(page, `${description} at rest`);
  await expect(
    assistantReplyRoot(page, replyCount - 1).getByRole('button', { name: 'Copy', exact: true }),
    `${description}: the latest reply's Copy action is visible at rest`,
  ).toBeVisible({ timeout: AGENT_CARD_WAIT_MS });

  for (let index = 0; index < replyCount - 1; index += 1) {
    const root = assistantReplyRoot(page, index);
    const revealed = atRest.slice();
    revealed[index] = 1;
    await root.hover();
    await expect.poll(readCopyButtons, {
      timeout: AGENT_CARD_WAIT_MS,
      intervals: [100, 250, 500, 1_000],
    }).toEqual(revealed);
    await expect(
      root.getByRole('button', { name: 'Copy', exact: true }),
      `${description}: hovering earlier reply ${index} reveals its own Copy action`,
    ).toBeVisible({ timeout: AGENT_CARD_WAIT_MS });
    await expectSingleBranchReplyControls(page, `${description} with reply ${index} hovered`);
    await expectNewestRetryOnly(page, `${description} with reply ${index} hovered`);
    await messageInput(page).hover();
    await expect.poll(readCopyButtons, {
      timeout: AGENT_CARD_WAIT_MS,
      intervals: [100, 250, 500, 1_000],
    }).toEqual(atRest);

    await root.focus();
    await expect(root, `${description}: earlier reply ${index} message root accepts desktop focus`).toBeFocused();
    await expect.poll(readCopyButtons, {
      timeout: AGENT_CARD_WAIT_MS,
      intervals: [100, 250, 500, 1_000],
    }).toEqual(revealed);
    await expect(
      root.getByRole('button', { name: 'Copy', exact: true }),
      `${description}: keyboard focus inside earlier reply ${index} reveals its own Copy action`,
    ).toBeVisible({ timeout: AGENT_CARD_WAIT_MS });
    await expectSingleBranchReplyControls(page, `${description} with reply ${index} keyboard-focused`);
    await expectNewestRetryOnly(page, `${description} with reply ${index} keyboard-focused`);
    await messageInput(page).hover();
    await messageInput(page).focus();
    await expect.poll(readCopyButtons, {
      timeout: AGENT_CARD_WAIT_MS,
      intervals: [100, 250, 500, 1_000],
    }).toEqual(atRest);
  }
  await expectSingleBranchReplyControls(page, `${description} after focus left the earlier replies`);
  await expectNewestRetryOnly(page, `${description} after focus left the earlier replies`);
}

/**
 * The summoned #517 Stylist layer: a named app-shell `section` over the unchanged Workbench.
 *
 * The capability-enabled Client mounts the layer host in the signed-in shell. The delivered
 * `/stylist` page and the top-row `Ask Stylist` link are absent in that target; the fixed
 * floating `Ask Stylist` launcher is the entry.
 */
function stylistLayer(page: Page): Locator {
  return page.getByRole('region', { name: 'Stylist', exact: true });
}

/**
 * Open the #517/#528 summoned Stylist surface: the fixed floating `Ask Stylist`
 * launcher on a signed-in Workbench route.
 *
 * The scene presses the launcher rather than navigating to a route: the target has no `/stylist`
 * page and no per-conversation URL. The Workbench URL, browser history length and a
 * same-document marker are recorded before the click and required unchanged after the layer
 * appears, so a route change, reload or remount cannot pass as a summon.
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
  await expect(
    page.getByRole('link', { name: 'Ask Stylist', exact: true }),
    'the #517 target removes the delivered top-row Ask Stylist link',
  ).toHaveCount(0, { timeout });
  const launcher = page.getByRole('button', { name: 'Ask Stylist', exact: true });
  await expect(launcher, 'the floating Ask Stylist launcher is rendered on the signed-in Workbench route')
    .toBeVisible({ timeout });
  await launcher.click();
  const layer = stylistLayer(page);
  await expect(layer, 'summoning opens the named Stylist layer over the Workbench').toBeVisible({ timeout });
  await expect(layer.getByRole('heading', { name: 'Stylist', level: 2 }), 'the summoned layer names itself Stylist')
    .toBeVisible({ timeout });
  await expect(messageInput(page), 'the summoned layer shows the official Thread composer').toBeVisible({ timeout });
  await expect(page, 'summoning never changes the Workbench route to /stylist or another path')
    .toHaveURL((url) => url.pathname === beforeUrl.pathname);
  await expect.poll(async () => await page.evaluate(() => {
    const holder = window as unknown as { __anywearE2EStylistSummonMarker?: string };
    return { href: location.href, historyLength: history.length, marker: holder.__anywearE2EStylistSummonMarker };
  }), { timeout, intervals: [100, 250, 500] }).toEqual({
    href: before.href,
    historyLength: before.historyLength,
    marker: before.href,
  });
  await expect(
    page.locator('[data-slot="stylist-launcher"]'),
    'the launcher is replaced by the summoned layer rather than staying beside it',
  ).toHaveCount(0);
}

/**
 * Reload the unchanged Workbench document and summon the layer again.
 *
 * The target keeps the layer's open/closed state in app-shell memory only: a reload always
 * starts closed while the per-subject store restores the selected conversation. The scenario
 * therefore reloads on the same Workbench route and re-opens the launcher; the rebuild is the
 * summoned layer's own history/journal/approvals reads, never a `/stylist` cold route.
 */
async function reloadAndOpenStylist(page: Page, timeout = AGENT_CARD_WAIT_MS): Promise<void> {
  const before = page.url();
  await page.reload();
  await expect(page, 'a reload stays on the same Workbench route').toHaveURL(before);
  await expect(stylistLayer(page), 'a reload starts with the Stylist layer closed').toBeHidden({ timeout });
  await openStylist(page, timeout);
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
 * bound to a `TOOL_CALL_START`/`TOOL_CALL_END` the run rendered, the gate message, an ISO
 * expiry and the one shared S1 `responseSchema` the official seam answers. Under #529 the
 * explicit-selection `start_vto` gate message is the Agent's server-derived summary, which
 * includes the fixed #527 policy copy; every other tool keeps `approval required for <tool>`.
 */
function expectInterruptingPark(
  stream: ChatStream,
  description: string,
  expectedTool: string = APPROVAL_TOOL,
  expectedMessage?: string,
): ParkedStream {
  if (expectedTool === APPROVAL_TOOL && expectedMessage === undefined) {
    throw new AgentWireFailure(
      `${description}: an explicit-selection start_vto gate must name the exact server-derived summary it expects`,
    );
  }
  const gateMessage = expectedMessage ?? approvalPromptFor(expectedTool);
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
    expect(interrupt.message, `${description}: the gate states the prompt for the tool it gates`)
      .toBe(gateMessage);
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
    expect(starts[0].payload.toolCallName, `${description}: the gated call is the ${expectedTool} tool call`).toBe(expectedTool);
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
 * `[data-slot="tool-fallback-approval"]` showing the interrupt's exact `start_vto` policy copy,
 * inside the `ToolFallback` whose trigger names `start_vto`. The official components have
 * no product DOM hook for the wire `toolCallId`; the interrupt's prompt here, the wire
 * `TOOL_CALL_START` name asserted for that id, and the approvals read naming the same public id
 * and `toolName: start_vto` are the binding.
 */
async function renderedStartVtoGate(
  page: Page,
  description: string,
  expectedMessage: string = APPROVAL_PROMPT,
): Promise<{ readonly tool: Locator; readonly gate: Locator }> {
  const gates = page.locator(TOOL_FALLBACK_APPROVAL);
  await expect(gates, `${description}: exactly one official approval gate is rendered`)
    .toHaveCount(1, { timeout: AGENT_CARD_WAIT_MS });
  const gate = gates.first();
  await expect(gate).toBeVisible();
  await expect(gate, `${description}: the official approval gate states the prompt the interrupt carried`)
    .toContainText(expectedMessage);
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
 * Assert one committed root reply at `replyIndex` is actually visible with root-scoped text
 * equal to `expectedText`.
 *
 * The text comes from `renderedRootReplies` (the official committed `aui_assistant-message-root`
 * `.aui-md` extraction, which excludes nested task/tool/reasoning/image content), so an inline
 * image caption or task label between root text parts cannot break the comparison the way
 * whole-body `innerText` did. Visibility is Playwright's own `locator.isVisible()` on that root
 * plus a root-scoped `.aui-md` text node that `checkVisibility()` reports rendered, so a
 * missing or hidden DOM reply cannot pass.
 */
async function expectVisibleCommittedReply(
  page: Page,
  replyIndex: number,
  expectedText: string,
  description: string,
): Promise<void> {
  const replies = await renderedRootReplies(page);
  const reply = replies[replyIndex];
  const root = assistantReplyRoot(page, replyIndex);
  const rootVisible = reply !== undefined && await root.isVisible();
  const rootTextVisible = rootVisible && await root.evaluate((node) => {
    const content = node.querySelector('[data-slot="aui_assistant-message-content"]');
    if (content === null) return false;
    const nested = '[data-slot="stylist-task"], [data-slot="reasoning-root"], '
      + '[data-slot="tool-fallback-root"], [data-slot="tool-group-root"], '
      + '[data-slot="anywear-image-activity"]';
    return Array.from(content.querySelectorAll('.aui-md')).some((part) => (
      part.closest(nested) === null
      && part instanceof HTMLElement
      && part.innerText.trim().length > 0
      && (typeof part.checkVisibility === 'function'
        ? part.checkVisibility()
        : part.getClientRects().length > 0)
    ));
  });
  const evidence = reply === undefined
    ? undefined
    : { text: reply.text, rootVisible, rootTextVisible };
  expect(
    committedReplyShowsExpectedText(evidence, expectedText),
    `${description}: the committed reply is actually visible with root-scoped text `
    + `"${expectedText}" (rootVisible=${rootVisible}, rootTextVisible=${rootTextVisible}, `
    + `root text=${JSON.stringify(reply?.text ?? null)})`,
  ).toBe(true);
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
 * Callers first wait for `waitForTerminalCanonicalSettle` so they open the reconstructed
 * completed disclosure, not component-local state that the canonical thread reset discards.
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
  expectedMessage: string = APPROVAL_PROMPT,
): Promise<RenderedApproval> {
  expect(interrupts, 'the scenario renders one approval gate').toHaveLength(1);
  const [interrupt] = interrupts;
  const { gate } = await renderedStartVtoGate(page, 'The parked try-on turn', expectedMessage);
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
 * Press `Deny` on the official gate and read the continuation it dispatched.
 *
 * `Deny` is the same official `resume[]` ingress as `Allow`: one resolved answer with the S1
 * `{approved:false}` payload, never `cancelled`. The caller asserts the covered resume and
 * every zero-effect fact; this helper only drives the real button on the rendered gate.
 */
async function pressDeny(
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
      await gate.getByRole('button', { name: DENY_LABEL, exact: true }).click();
    },
    description,
  );
}

/**
 * Assert only that a post-decision reply carries none of the listed still-pending approval
 * phrases. This is a forbidden-copy guard, not a truthfulness, success or reply-outcome classifier.
 */
function expectNoForbiddenPendingApprovalCopy(text: string, description: string): void {
  const hits = findForbiddenPendingApprovalCopy(text);
  expect(
    hits,
    `${description}: the reply must not contain the listed still-pending approval wording `
    + `(observed ${JSON.stringify(hits)} in ${JSON.stringify(text)})`,
  ).toEqual([]);
}

/**
 * The parked reply's assistant prose in the summoned layer's single linear transcript.
 *
 * The delivered #517/#528 session composition renders the parked reply as the assistant
 * message that owns the official `ToolFallback` gate; it has no #508 one-slot pending marker.
 * The official Markdown text is read from that reply while excluding the gate, tool group,
 * task card and reasoning content, so the wording evidence is still the model's assistant
 * prose and never the policy copy inside the gate. This makes no started/not-started or
 * truthfulness judgement; real-model wording is an open Acceptance item.
 */
async function parkedAssistantProse(page: Page, description: string): Promise<string> {
  const approvalRoot = page
    .locator('[data-slot="aui_assistant-message-root"][data-role="assistant"]')
    .filter({ has: page.locator(TOOL_FALLBACK_APPROVAL) });
  await expect(approvalRoot, `${description}: exactly one rendered assistant reply owns the official approval gate`)
    .toHaveCount(1, { timeout: AGENT_CARD_WAIT_MS });
  const raw = await approvalRoot.evaluate((root) => {
    const content = root.querySelector('[data-slot="aui_assistant-message-content"]');
    if (content === null) return '';
    return Array.from(content.querySelectorAll('.aui-md'))
      .filter((node) => node.closest(
        '[data-slot="tool-fallback-root"], [data-slot="tool-group-root"], '
        + '[data-slot="reasoning-root"], [data-slot="stylist-task"]',
      ) === null)
      .map((node) => (node instanceof HTMLElement ? node.innerText : node.textContent ?? ''))
      .join('\n');
  });
  return normalizedRenderedText(raw);
}

/**
 * Real-model wording is captured for independent Acceptance review; the attachment itself is
 * not a wording pass, and Development never classifies the reply as truthful or not-started.
 */
const WORDING_VERIFICATION_OPEN = 'OPEN — independent verifier must read these captured replies and judge #527; attachment/capture is not a wording pass';

interface StartVtoWordingEvidence {
  readonly scene: string;
  readonly wordingVerification: string;
  attachmentName: string;
  runId: string | null;
  threadId: string | null;
  attempt: number | null;
  domReplyIndex: number | null;
  continuationEvents: readonly AguiEvent[] | null;
  readonly pendingAssistantProse: Record<string, unknown>;
  parked: Record<string, unknown> | null;
  finalCommittedRootReply: Record<string, unknown>;
  readonly captureErrors: string[];
  [key: string]: unknown;
}

function createStartVtoWordingEvidence(scene: string): StartVtoWordingEvidence {
  return {
    scene,
    wordingVerification: WORDING_VERIFICATION_OPEN,
    attachmentName: '',
    runId: null,
    threadId: null,
    attempt: null,
    domReplyIndex: null,
    continuationEvents: null,
    pendingAssistantProse: {},
    parked: null,
    finalCommittedRootReply: { dom: null, continuationWire: null, canonicalHistory: null },
    captureErrors: [],
  };
}

/** The parked wire snapshot, raw gate/terminator payloads and identity for the evidence file. */
function parkedStartVtoEvidence(
  parked: ParkedStream,
  events: readonly AguiEvent[],
): Record<string, unknown> {
  const terminator = events[events.length - 1];
  return {
    runId: parked.identity.durableRunId,
    threadId: parked.identity.threadId,
    attempt: parked.identity.attempt,
    snapshotMessages: snapshotMessagesOf(events),
    interrupts: parked.interrupts,
    terminator: terminator === undefined
      ? null
      : { seq: terminator.seq, type: terminator.type, payload: terminator.payload },
  };
}

/** Assistant prose present in a parked MESSAGES_SNAPSHOT (the direct-API scene has no DOM). */
function snapshotAssistantProse(events: readonly AguiEvent[]): string | null {
  const texts: string[] = [];
  for (const message of snapshotMessagesOf(events)) {
    if (!recordOf(message) || message.role !== 'assistant' || typeof message.content !== 'string') continue;
    texts.push(message.content);
  }
  return texts.length === 0 ? null : texts.join('\n');
}

/**
 * Best-effort wording-evidence capture for Acceptance.
 *
 * Reads the final committed root reply from this run's rendered DOM, the continuation wire
 * and the canonical conversation-history read, then attaches the complete evidence as JSON
 * through the existing Playwright report diagnostic mechanism. Every read is guarded and its
 * failure is recorded in `captureErrors`; a failed read or attachment never becomes a product
 * assertion or a wording pass.
 */
async function attachStartVtoWordingEvidence(
  page: Page,
  serviceUrl: string,
  headers: Record<string, string>,
  evidence: StartVtoWordingEvidence,
  options: { readonly attachmentName: string; readonly readDirectThreadDom?: boolean },
): Promise<void> {
  evidence.attachmentName = options.attachmentName;
  const finalReply = evidence.finalCommittedRootReply;
  if (options.readDirectThreadDom === true && evidence.threadId !== null) {
    try {
      // #528 clears pre-upgrade chat pointers and advertises the conversation list as the only
      // selection path. Find the directly admitted thread through the owner-scoped list, open
      // the summoned layer on a Workbench route and select that row; never seed legacy state.
      await page.goto('/dashboard', { timeout: AGENT_CARD_WAIT_MS });
      await openStylist(page);
      const createdThread = (await listChatThreads(page, serviceUrl, headers))
        .find((candidate) => candidate.thread_id === evidence.threadId);
      if (createdThread === undefined) {
        throw new Error(`the owner conversation list does not contain the direct thread ${evidence.threadId}`);
      }
      const chats = page.getByRole('list', { name: 'Chats' });
      await chats.getByRole('button', { name: createdThread.title, exact: true }).click();
      await expect(
        stylistLayer(page).getByRole('heading', { name: createdThread.title, level: 3, exact: true }),
        'selecting the direct thread from Chats shows its server title',
      ).toHaveText(createdThread.title, { timeout: AGENT_CARD_WAIT_MS });
      await expect.poll(async () => await renderedTopLevelReplyCount(page), {
        timeout: AGENT_CARD_WAIT_MS,
        intervals: [250, 500, 1_000],
      }).toBeGreaterThanOrEqual(1);
    } catch (error) {
      evidence.captureErrors.push(`direct-thread rendered DOM capture: ${errorMessageOf(error)}`);
    }
  }
  try {
    const replies = await renderedRootReplies(page);
    finalReply.domReplyCount = replies.length;
    finalReply.domAllReplyTexts = replies.map((reply) => reply.text);
    finalReply.domReplyIndex = evidence.domReplyIndex;
    if (evidence.domReplyIndex !== null && replies[evidence.domReplyIndex] !== undefined) {
      finalReply.dom = replies[evidence.domReplyIndex].text;
    } else if (evidence.domReplyIndex !== null) {
      finalReply.domNote = `the rendered DOM has ${replies.length} committed root replies; `
        + `expected index ${evidence.domReplyIndex} is absent`;
    } else {
      finalReply.domNote = 'no expected rendered root reply index was recorded';
    }
  } catch (error) {
    evidence.captureErrors.push(`rendered DOM final reply read: ${errorMessageOf(error)}`);
  }
  try {
    finalReply.continuationWire = evidence.continuationEvents === null
      ? null
      : delegatedRootReplyText(evidence.continuationEvents);
  } catch (error) {
    evidence.captureErrors.push(`continuation wire final reply read: ${errorMessageOf(error)}`);
  }
  try {
    if (evidence.threadId !== null && evidence.runId !== null) {
      const history = await readThreadHistory(page.request, serviceUrl, headers, evidence.threadId);
      finalReply.canonicalHistory = historyReplyText(history, evidence.runId);
    } else {
      finalReply.canonicalHistory = null;
    }
  } catch (error) {
    evidence.captureErrors.push(`canonical history final reply read: ${errorMessageOf(error)}`);
  }

  const attachError = await attachJsonDiagnostic(options.attachmentName, evidence);
  if (attachError !== undefined) {
    evidence.captureErrors.push(`attachment: ${attachError}`);
    process.stderr.write(`#527 wording evidence attachment failed (${options.attachmentName}): ${attachError}\n`);
    try {
      test.info().annotations.push({
        type: 'issue-527-wording-evidence-attachment',
        description: `${options.attachmentName}: ${attachError}`,
      });
    } catch {
      // Best-effort bookkeeping must not mask the scenario result.
    }
  }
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

/** The bound on the Service finishing its ordinary account/object deletion after the scene. */
const ACCOUNT_DELETION_CLEANUP_WAIT_MS = 180_000;

/**
 * Retire this attempt's own leased account with the ordinary self-service DELETE.
 *
 * The image-chat scene creates three chat attachments, which are Service image records with no
 * single-resource DELETE route. After DirectTeardown has removed and read back the captured
 * wardrobe items, this is the deployed product's own owned-image enumeration: it deletes the
 * chat attachments, the account row and the Cognito identity together. `409
 * ACCOUNT_WORK_IN_PROGRESS` is a retryable state while a short-lived task finishes, so the
 * cleanup polls inside its stated bound. The Service's two named 502s are its own documented
 * completion boundaries: `IDENTITY_DELETION_INCOMPLETE` means every row and object is gone and
 * only the worker-fixture-owned identity remains (that fixture deletes it by its captured
 * identity), and `OBJECT_DELETION_INCOMPLETE` means the account and identity are gone while the
 * durable object-deletion manifest is reaped by the Service worker. Both are recorded and
 * accepted; any other answer fails cleanup by name and flips the attempt's business declaration
 * to failed before the worker-lease fixture runs.
 */
async function deleteAttemptOwnedAccount(
  page: Page,
  serviceUrl: string,
  headers: Record<string, string>,
): Promise<void> {
  const deadline = Date.now() + ACCOUNT_DELETION_CLEANUP_WAIT_MS;
  let last: string;
  for (;;) {
    let response: APIResponse;
    try {
      response = await page.request.delete(`${serviceUrl}/users/me`, {
        headers,
        timeout: AGENT_READ_TIMEOUT_MS,
      });
    } catch (error) {
      last = `DELETE /users/me could not be read: ${errorMessageOf(error)}`;
      if (Date.now() >= deadline) {
        throw new Error(`${last} (within ${ACCOUNT_DELETION_CLEANUP_WAIT_MS} ms)`, { cause: error });
      }
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      continue;
    }
    const status = response.status();
    if (status === 204) return;
    let errorCode: string | undefined;
    try {
      const body: unknown = await response.json();
      if (recordOf(body) && typeof body.error === 'string') errorCode = body.error;
    } catch {
      // A non-JSON answer is still reported by status below.
    }
    last = `DELETE /users/me answered HTTP ${status}${errorCode === undefined ? '' : ` (${errorCode})`}`;
    if (status === 409 && errorCode === 'ACCOUNT_WORK_IN_PROGRESS') {
      if (Date.now() >= deadline) {
        throw new Error(
          `The attempt-owned account was not deleted within ${ACCOUNT_DELETION_CLEANUP_WAIT_MS} ms: ${last}`,
        );
      }
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      continue;
    }
    if (status === 502 && errorCode === 'IDENTITY_DELETION_INCOMPLETE') {
      process.stderr.write(
        'Image-chat cleanup: the account rows and objects are deleted; the worker-lease fixture '
        + 'will delete the remaining captured Cognito identity\n',
      );
      return;
    }
    if (status === 502 && errorCode === 'OBJECT_DELETION_INCOMPLETE') {
      process.stderr.write(
        'Image-chat cleanup: the account and identity are deleted; the committed user_delete '
        + 'object manifest is retried by the Service worker reaper\n',
      );
      return;
    }
    throw new Error(
      `Deleting the attempt-owned account for image-attachment cleanup failed: ${last}. `
      + 'The read-back of captured wardrobe items had already passed; the account remains for the worker lease gate',
    );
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
function useAgentChatAttempt(options: { readonly deleteOwnedAccountAfterTeardown?: boolean } = {}): void {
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
    // Chat attachments are Service image records with no single-resource DELETE route. Once the
    // captured wardrobe items have been removed and proved absent, the image-chat scene retires
    // its own leased account through the ordinary self-service deletion. That is the product's
    // own owned-image enumeration: it removes the chat attachments (and any red-path leftovers),
    // then the worker-lease fixture sees the already-deleted identity and releases the address.
    if (options.deleteOwnedAccountAfterTeardown === true && authorization) {
      try {
        await deleteAttemptOwnedAccount(
          page,
          requireEnvironment('E2E_SERVICE_URL'),
          serviceHeaders(authorization),
        );
      } catch (error) {
        const reason = `account deletion cleanup failed: ${errorMessageOf(error)}`;
        closeAttemptBusinessCleanup(testInfo, { teardownResult: 'failed', reason });
        throw new Error(reason, { cause: error });
      }
    }
  });
}

// One cleanup operation per scenario: each test registers its own attempt scope, so the four
// scenarios in this file never share a scope or a lease generation. A renamed test fails here
// instead of silently reusing another scenario's scope.
const ATTEMPT_SCOPES = new Map([
  ['accepts one approval and executes exactly one effect',
    'agent-chat.spec.ts::approval-executes-one-effect'],
  ['recovers from a killed agent task with no second effect',
    'agent-chat.spec.ts::agent-task-killed-mid-run'],
  ['records a refused tool call with no effect',
    'agent-chat.spec.ts::refused-tool-call-no-effect'],
  ['denies start_vto without dispatch and captures the reply for Acceptance wording review',
    'agent-chat.spec.ts::start-vto-denied-no-effect'],
  ['explains the no-match try-on without a gate or effect',
    'agent-chat.spec.ts::start-vto-no-match-no-gate'],
  ['captures the approved try-on reply after contaminated history',
    'agent-chat.spec.ts::start-vto-contaminated-history'],
  ['exchanges images in both directions across turns, reload and unavailable state',
    'agent-chat.spec.ts::image-chat-bidirectional-history'],
  ['keeps one delegated root reply, task card and root images across live, reload and next turns',
    'agent-chat.spec.ts::delegated-reply-live-reload-next-turns'],
  ['attempts official Stop immediately and proves cancelled rollback or successful completion with ordinary follow-ups across reload',
    'agent-chat.spec.ts::delegated-stop-and-ordinary-follow-ups'],
  ['replaces an earlier prompt only after Replace message and removes its retired suffix everywhere',
    'agent-chat.spec.ts::single-branch-edit-destructive'],
  ['replaces the newest reply in place without duplicating its parent prompt',
    'agent-chat.spec.ts::single-branch-retry-success'],
  ['settles Retry Deny and an immediate Stop attempt as rollback or successful Retry replacement',
    'agent-chat.spec.ts::single-branch-retry-deny-stop-rollback'],
  ['shares a conversation across two signed-in contexts, renames it, deletes it and preserves images and wardrobe',
    'agent-chat.spec.ts::conversation-sessions-cross-context'],
  ['tries on the named older Outfit over the newest, then reuses it for direct garments',
    'agent-chat.spec.ts::start-vto-selection-older-outfit-reuse'],
  ['revises a direct garment selection in the card and dispatches only the final approved order',
    'agent-chat.spec.ts::start-vto-selection-change-revision'],
  ['asks for a real choice on bare and ambiguous references and rejects archived selections before any gate',
    'agent-chat.spec.ts::start-vto-selection-clarify-invalid'],
]);

// The attempt's own state, shared by the serial scenarios' hooks.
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
    const tryOnSentence = tryOnOutfitSentence(outfit);
    const expectedSummary = outfitTryOnSummary(outfit);

    await openStylist(page);
    const traffic = recordAgentTraffic(page, agentOrigin);
    const wording = createStartVtoWordingEvidence('start-vto-allow-success-parked-reload');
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
          await messageInput(page).fill(tryOnSentence);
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
      const parked = expectInterruptingPark(
        park.stream, 'The parked protocol run', APPROVAL_TOOL, expectedSummary.message,
      );
      const interrupt = parked.interrupts[0];
      expect(parked.interrupts, 'the park names exactly one open approval').toHaveLength(1);
      expect(
        toolCallArgumentsOf(park.stream.events, interrupt.toolCallId ?? '', 'The parked protocol run'),
        'the new-run start_vto call carries exactly the chosen saved Outfit id',
      ).toEqual({ outfit_id: outfit.id });
      wording.runId = parked.identity.durableRunId;
      wording.threadId = parked.identity.threadId;
      wording.attempt = parked.identity.attempt;
      wording.parked = parkedStartVtoEvidence(parked, park.stream.events);

      const rendered = await readRenderedApproval(
        page, serviceUrl, headers, parked.interrupts, expectedSummary.message,
      );
      await expectNoDangerBanner(page, 'The parked try-on turn');
      await expect(
        rendered.gate,
        'the live parked gate states the exact server-derived selection summary and policy copy',
      ).toContainText(expectedSummary.message);
      wording.pendingAssistantProse.source = 'official assistant reply that owns the approval gate (rendered DOM), excluding the official gate/task/reasoning';
      wording.pendingAssistantProse.live = await parkedAssistantProse(page, 'The live parked try-on reply');
      await expectSingleBranchReplyControls(page, 'The live parked try-on reply');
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
      await reloadAndOpenStylist(page);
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
      await expect.poll(
        () => traffic.requests.slice(beforeReload)
          .filter((request) => request.method === 'GET'
            && request.path === `/chat/threads/${parked.identity.threadId}/messages`).length,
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
      //
      // The #517/#528 summoned layer renders the rebuilt parked reply
      // as the assistant message that owns the official approval gate. It exposes no #508
      // pending-reply slot marker, BranchPicker or whole-reply Refresh; the canonical history
      // read still carries only the prior committed runs.
      const rebuilt = await renderedStartVtoGate(page, 'The cold rebuild', expectedSummary.message);
      const rebuiltGate = rebuilt.gate;
      await expect(
        rebuiltGate,
        'the rebuilt parked gate states the exact server-derived selection summary before any decision',
      ).toContainText(expectedSummary.message);
      wording.pendingAssistantProse.rebuilt = await parkedAssistantProse(page, 'The rebuilt parked try-on reply');
      await expectSingleBranchReplyControls(page, 'The rebuilt parked try-on reply');
      // #505/#509: after #500's conversation-wide history decision the rebuilt transcript is
      // every prior run restored from the history read (the active durable run is excluded)
      // followed by this parked run's journal snapshot — not the snapshot alone. The history
      // read returns one assistant entry per committed root step, but #509's approved same-run
      // coalescing renders a prior run's steps as ONE committed root; expectedAssistantTranscript
      // therefore combines same-run prior entries (rendered text in order + ordered tool names)
      // into one prior signature per run, while the parked snapshot keeps its own message
      // signatures. Compare the ordered rendered assistant transcript by render-normalized text
      // and ordered tool-call names: the earlier wardrobe reply and the current start_vto
      // message have distinct signatures; a duplicate, either omission, reordering or content/
      // tool substitution fails this exact ordered-list comparison.
      const conversationHistory = await readThreadHistory(
        page.request,
        serviceUrl,
        headers,
        parked.identity.threadId,
      );
      const expectedTranscript = expectedAssistantTranscript({
        historyEntries: conversationHistory.entries,
        currentRunId: rendered.runId,
        parkedEvents,
      });
      wording.domReplyIndex = expectedTranscript.prior.length;
      expect(
        expectedTranscript.prior.length,
        'the conversation history read restores the earlier completed wardrobe-turn reply as one coalesced prior-run root',
      ).toBeGreaterThanOrEqual(1);
      expect(
        expectedTranscript.current.length,
        'the parked run snapshot carries the current start_vto assistant message',
      ).toBeGreaterThanOrEqual(1);
      await expect.poll(async () => await renderedTopLevelReplyCount(page), {
        timeout: REBUILD_READ_WAIT_MS,
        intervals: [250, 500, 1_000],
      }).toBe(expectedTranscript.ordered.length);
      await expect.poll(
        async () => await renderedAssistantTranscript(page),
        { timeout: REBUILD_READ_WAIT_MS, intervals: [250, 500, 1_000] },
      ).toEqual(expectedTranscript.ordered);
      for (const [index, priorReply] of expectedTranscript.prior.entries()) {
        if (priorReply.text.length === 0) {
          await expect(
            assistantReplyRoot(page, index),
            `the unaffected earlier committed reply ${index} root remains visible in the summoned transcript`,
          ).toBeVisible();
          continue;
        }
        await expectVisibleCommittedReply(
          page,
          index,
          priorReply.text,
          `The unaffected earlier committed reply ${index} before the parked reply`,
        );
      }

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
      wording.continuationEvents = resume.stream.events;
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
      // Wait for the visible terminal settle before expanding: the canonical reset discards
      // component-local disclosure state, so opening it early would collapse the group again.
      await waitForTerminalCanonicalSettle(page, 'The approved continuation');
      const usedToolCall = await completedStartVtoFallback(page, 'The approved continuation');
      const usedGroup = page.locator('[data-slot="tool-group-root"]').filter({ has: usedToolCall });
      await expect(usedGroup, 'the completed start_vto call belongs to one official ToolGroup').toHaveCount(1);
      // The awaited continuation stream ended on a success; the same assistant reply now
      // carries the completed tool call, and the transcript keeps the prior replies plus it.
      await expect.poll(async () => await renderedTopLevelReplyCount(page), {
        timeout: AGENT_CARD_WAIT_MS,
        intervals: [100, 250, 500, 1_000],
      }).toBe(expectedTranscript.ordered.length);
      const approvalMessage = page.locator(ASSISTANT_MESSAGE).filter({ has: usedToolCall });
      await expect(approvalMessage, 'the completed start_vto call is rendered in one committed assistant reply')
        .toHaveCount(1, { timeout: AGENT_CARD_WAIT_MS });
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
      const approvedValue = toolResultPayloadOf(approvedResults[0]);
      const approvedGenerationId = approvedValue === undefined ? undefined : textOf(approvedValue.generationId);
      expect(typeof approvedGenerationId, 'the approved tool result names the generation it created').toBe('string');
      if (approvedGenerationId === undefined) {
        throw new AgentWireFailure('the approved tool result carries no generation handle');
      }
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
      const finalRootReplies = await renderedRootReplies(page);
      expect(finalRootReplies, 'the completed turn has the prior committed replies plus one final committed root')
        .toHaveLength(expectedTranscript.prior.length + 1);
      const finalReplyText = finalRootReplies[expectedTranscript.prior.length]?.text ?? '';
      expect(finalReplyText, 'the final committed root reply has visible text').not.toBe('');
      expectNoForbiddenPendingApprovalCopy(finalReplyText, 'The approval scene\'s final committed reply');

      // The product assertion stands on its own; teardown runs separately in afterEach.
      productResult = 'passed';
    } finally {
      await attachStartVtoWordingEvidence(page, serviceUrl, headers, wording, {
        attachmentName: '#527 wording evidence: Allow success and parked reload',
      });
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
    const tryOnSentence = tryOnOutfitSentence(outfit);
    const expectedSummary = outfitTryOnSummary(outfit);

    await openStylist(page);
    const park = await chatTurnFrom(
      page,
      agentOrigin,
      serviceUrl,
      headers,
      async () => {
        await messageInput(page).fill(tryOnSentence);
        assertE2EExecution();
        await sendMessage(page).click();
      },
      'The chat turn the drill sent',
    );
    expect(park.status, 'the chat turn must be accepted as a stream').toBe(200);
    expectWellFormedAguiStream(park.stream, 'The drill\'s parked protocol run');
    const parked = expectInterruptingPark(
      park.stream, 'The drill\'s parked protocol run', APPROVAL_TOOL, expectedSummary.message,
    );

    const rendered = await readRenderedApproval(
      page, serviceUrl, headers, parked.interrupts, expectedSummary.message,
    );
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
            messages: [{ role: 'user', content: tryOnSentence }],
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
    const tryOnSentence = tryOnOutfitSentence(outfit);
    const expectedSummary = outfitTryOnSummary(outfit);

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
          await messageInput(page).fill(tryOnSentence);
          assertE2EExecution();
          await sendMessage(page).click();
        },
        'The refused scene\'s chat turn',
      );
      expect(park.status, 'the chat turn must be accepted as a stream').toBe(200);
      expectWellFormedAguiStream(park.stream, 'The refused scene\'s parked protocol run');
      const parked = expectInterruptingPark(
        park.stream, 'The refused scene\'s parked protocol run', APPROVAL_TOOL, expectedSummary.message,
      );
      expect(parked.interrupts, 'the refused park names exactly one open approval').toHaveLength(1);
      const interrupt = parked.interrupts[0];

      const rendered = await readRenderedApproval(
        page, serviceUrl, headers, parked.interrupts, expectedSummary.message,
      );

      // The arrangement, between the gate and the decision: archive the approved outfit's only
      // available member and read the archive back. The Agent validated the whole selection from
      // its owner reads before the gate and froze the ordinary `{outfit_id}` body, so this change
      // is the accepted post-Allow existing-Service boundary: the approved call meets an outfit
      // with no available member and the Service's own Mode A path refuses it with its typed 400
      // (`Outfit has no available wearable items`) before any credit is charged. The read-back is
      // the guard that the refusal was caused by this arrangement and not by a malformed body.
      // The scene asserts that the refusal arrived, not why: the Service-answer status text on
      // the tool error proves the Service answered, not why it refused.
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

      // The tool error must be the deployed Service's own answer, not the Agent's own pre-gate
      // validation or a legacy newest-Outfit resolver: the selection was validated and frozen
      // before the gate, so only the accepted post-Allow Service boundary can refuse here.
      // `ServiceCallError` builds the Service's answer as exactly `the Service answered <status>`,
      // so that shape is what proves the refusal came from a tool call the deployed Service
      // answered.
      const refusalEvents = wireEventsOf(refused).filter((event) => (
        event.type === 'TOOL_CALL_RESULT'
        && event.payload.toolCallId === interrupt.toolCallId
        && toolResultErrorOf(event) !== undefined
      ));
      expect(refusalEvents, 'the start_vto call carries exactly one refused tool result').toHaveLength(1);
      const toolError = toolResultErrorOf(refusalEvents[0]) ?? '';
      expect(toolError, 'the tool error is the deployed Service\'s own refusal').toMatch(/^the Service answered 4\d{2}$/);
      expect(toolError, 'the refusal is not an Agent pre-gate validation answer')
        .not.toContain('saved Outfit');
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
      // The refusal is terminal too: wait for the visible canonical settle before expanding.
      await waitForTerminalCanonicalSettle(page, 'The refused try-on turn');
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

test.describe('Stylist chat Deny starts no try-on and captures the reply for Acceptance wording review @regression @full-stack', () => {
  // One real model-driven approval park and continuation per attempt: never retry automatically.
  test.describe.configure({ retries: 0 });
  useAgentChatAttempt();

  test('denies start_vto without dispatch and captures the reply for Acceptance wording review', async ({ page }) => {
    // The bound covers the garment upload, gate, denial, terminal run and teardown.
    test.setTimeout(SCENE_APPROVAL_TIMEOUT_MS);

    const serviceUrl = requireEnvironment('E2E_SERVICE_URL');
    const serviceJson = serviceJsonFor(serviceUrl);
    const serviceOrigin = serviceOriginOf(serviceUrl);
    const agentOrigin = agentOriginOf(serviceUrl);
    const headers = serviceHeaders(authorization);

    const baselineCredits = await dailyCredits(page, serviceUrl, headers);
    expect(Number.isInteger(baselineCredits)).toBe(true);
    expect(baselineCredits).toBeGreaterThan(0);

    // A real saved outfit makes the approved path dispatch-capable: Deny must be the reason no
    // generation exists, not a missing outfit.
    const garment = await uploadTaggedGarment(page, serviceUrl, serviceJson, headers);
    captured.push({ kind: 'wardrobe_item', id: garment.id });
    const outfit = await saveOneOutfit(page, serviceJson, garment);
    captured.push({ kind: 'outfit', id: outfit.id });
    const tryOnSentence = tryOnOutfitSentence(outfit);
    const expectedSummary = outfitTryOnSummary(outfit);

    await openStylist(page);
    const traffic = recordAgentTraffic(page, agentOrigin);
    const serviceVtoRequests: { readonly method: string; readonly path: string }[] = [];
    const recordServiceVtoRequest = (request: { method(): string; url(): string }): void => {
      const url = new URL(request.url());
      if (url.origin !== serviceOrigin) return;
      if (url.pathname === '/vto/generations' || url.pathname.startsWith('/vto/generations/')) {
        serviceVtoRequests.push({ method: request.method(), path: url.pathname });
      }
    };
    page.on('request', recordServiceVtoRequest);
    const wording = createStartVtoWordingEvidence('start-vto-deny');
    wording.domReplyIndex = 0;
    try {
      const park = await chatTurnFrom(
        page,
        agentOrigin,
        serviceUrl,
        headers,
        async () => {
          await messageInput(page).fill(tryOnSentence);
          assertE2EExecution();
          await sendMessage(page).click();
        },
        'The denied scene\'s chat turn',
      );
      expect(park.status, 'the chat turn must be accepted as a stream').toBe(200);
      expectWellFormedAguiStream(park.stream, 'The denied scene\'s parked protocol run');
      const parked = expectInterruptingPark(
        park.stream, 'The denied scene\'s parked protocol run', APPROVAL_TOOL, expectedSummary.message,
      );
      expect(parked.interrupts, 'the denied park names exactly one open approval').toHaveLength(1);
      const interrupt = parked.interrupts[0];
      wording.runId = parked.identity.durableRunId;
      wording.threadId = parked.identity.threadId;
      wording.attempt = parked.identity.attempt;
      wording.parked = parkedStartVtoEvidence(parked, park.stream.events);

      const rendered = await readRenderedApproval(
        page, serviceUrl, headers, parked.interrupts, expectedSummary.message,
      );
      expect(rendered.runId, 'the approvals row names the run the stream started')
        .toBe(parked.identity.durableRunId);
      await expect(
        rendered.gate,
        'the live parked gate states the exact server-derived selection summary before the denial',
      ).toContainText(expectedSummary.message);
      wording.pendingAssistantProse.source = 'official assistant reply that owns the approval gate (rendered DOM), excluding the official gate/task/reasoning';
      wording.pendingAssistantProse.live = await parkedAssistantProse(page, 'The denied scene\'s parked reply');
      await expectNoDangerBanner(page, 'The denied scene\'s parked reply');

      const resume = await pressDeny(
        page,
        agentOrigin,
        serviceUrl,
        headers,
        rendered.gate,
        'The denied scene\'s continuation',
      );
      expect(resume.status, 'the Deny continuation must be accepted as a stream').toBe(200);
      wording.continuationEvents = resume.stream.events;
      expectWellFormedAguiStream(resume.stream, 'The denied scene\'s continuation protocol run');
      const answers = expectCoveredResume(
        resume,
        parked.identity.threadId,
        parked.interrupts,
        'The denied scene\'s continuation',
      );
      expect(answers, 'one Deny press answers the single parked gate').toHaveLength(1);
      expect(answers[0].status, 'Deny is a resolved approval answer, never cancelled').toBe('resolved');
      expect(answers[0].payload, 'Deny sends the S1 approved:false payload').toEqual({ approved: false });
      const continued = protocolIdentityOf(resume.stream, 'The denied scene\'s continuation protocol run');
      expect(continued.threadId, 'the continuation stays on the parked run\'s thread')
        .toBe(parked.identity.threadId);
      expect(continued.durableRunId, 'the continuation resumes the same durable run')
        .toBe(parked.identity.durableRunId);
      expect(continued.attempt, 'one Deny invocation bumps the durable attempt exactly once')
        .toBe(parked.identity.attempt + 1);

      const run = await waitForAgentRunPage(page.request, serviceUrl, headers, rendered.runId,
        (candidate) => candidate.terminal && candidate.events.length > 0
          && candidate.events[candidate.events.length - 1].kind === 'RUN_FINISHED', {
          timeout: AGENT_RUN_TERMINAL_WAIT_MS,
          description: 'The denied run must reach a terminal status with its terminator committed',
        });
      // Register every observed generation before asserting none: a red run must still be
      // disposable by the attempt's own teardown.
      const generations = await listGenerations(page, serviceUrl, headers);
      for (const generation of generations.generations) captured.push({ kind: 'outfit_generation', id: generation.id });
      expect(run.status, 'a denied start_vto ends as a recorded tool error, not a failed run')
        .toBe('succeeded_with_tool_errors');

      const terminalEvents = wireEventsOf(run);
      const terminalRuns = protocolRunsOf(rendered.runId, terminalEvents);
      expect(terminalRuns, 'one park and one Deny continuation are exactly two protocol runs').toHaveLength(2);
      expect(
        terminalRuns.map((candidate) => statusOfTerminator(candidate.terminator)),
        'the denial publishes its park and then its terminal tool-error status',
      ).toEqual(['waiting_approval', 'succeeded_with_tool_errors']);
      expect(terminalEvents.filter((event) => event.type === 'RUN_ERROR'), 'the denial is not a failed stream')
        .toHaveLength(0);
      expectClosedSubagentsBalanced(terminalRuns, 'The denied try-on run');
      const deniedResults = terminalEvents.filter((event) => (
        event.type === 'TOOL_CALL_RESULT' && event.payload.toolCallId === interrupt.toolCallId
      ));
      expect(deniedResults, 'the denied start_vto call records exactly one tool result').toHaveLength(1);
      expect(toolResultErrorOf(deniedResults[0]), 'the denial is not a Service refusal').toBeUndefined();
      const deniedContent = deniedResults[0].payload.content;
      if (typeof deniedContent !== 'string') {
        throw new AgentWireFailure('the denied start_vto result carries no JSON content string');
      }
      expect(JSON.parse(deniedContent), 'the denied start_vto result is the denial marker')
        .toEqual({ denied: true });

      // Zero effect, read from the Service's own public records and the browser's own requests.
      expect(generations.total, 'Deny dispatches no try-on generation').toBe(0);
      expect(generations.generations).toHaveLength(0);
      expect(await dailyCredits(page, serviceUrl, headers), 'Deny spends no credit').toBe(baselineCredits);
      const outfitAfter = await readOutfit(page, serviceUrl, headers, outfit.id);
      expect(outfitAfter.generationCount, 'Deny writes no generation row for the outfit').toBe(0);
      expect(outfitAfter.latestGeneration, 'Deny leaves the outfit without a latest generation').toBeNull();
      expect(outfitAfter.look, 'Deny leaves the outfit without a look').toBeNull();
      expect(
        serviceVtoRequests.filter((request) => request.method === 'POST' && request.path === '/vto/generations'),
        'the browser sends no VTO generation POST in the denied scene',
      ).toEqual([]);

      // The official surface settles to the one committed reply: no open approval control, and
      // the completed start_vto ToolFallback carries the denial result.
      await expectSingleBranchReplyControls(page, 'The terminal denied reply');
      await expect.poll(async () => await renderedTopLevelReplyCount(page), {
        timeout: AGENT_CARD_WAIT_MS,
        intervals: [100, 250, 500, 1_000],
      }).toBe(1);
      await expect.poll(async () => (await renderedRootReplies(page))[0]?.text ?? '', {
        timeout: AGENT_CARD_WAIT_MS,
        intervals: [100, 250, 500, 1_000],
      }).not.toBe('');
      const committed = await renderedRootReplies(page);
      expect(committed, 'the denied turn has exactly one committed root reply').toHaveLength(1);
      expectNoForbiddenPendingApprovalCopy(committed[0].text, 'The denied turn\'s final reply');
      // The denied run is terminal too: wait for the visible canonical settle before expanding.
      await waitForTerminalCanonicalSettle(page, 'The denied try-on turn');
      const deniedFallback = await completedStartVtoFallback(page, 'The denied try-on turn');
      const deniedGroup = page.locator('[data-slot="tool-group-root"]').filter({ has: deniedFallback });
      await expect(deniedGroup, 'the denied start_vto call belongs to one official ToolGroup').toHaveCount(1);
      const deniedTrigger = deniedFallback.locator('[data-slot="tool-fallback-trigger"]');
      if (await deniedTrigger.getAttribute('aria-expanded') !== 'true') await deniedTrigger.click();
      await expect(deniedFallback.locator(TOOL_FALLBACK_TRIGGER_LABEL), 'the settled call states Used tool')
        .toContainText('Used tool');
      await expect(deniedFallback.locator(TOOL_FALLBACK_RESULT), 'the settled call renders the denial result')
        .toContainText('denied', { timeout: AGENT_DECISION_WAIT_MS });
      await expect(page.locator(TOOL_FALLBACK_APPROVAL), 'the denied gate leaves no open approval controls')
        .toHaveCount(0);
      const deniedReceiptOutcomes = await page.locator('[data-slot="tool-fallback-approval-receipt"]')
        .evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-outcome') ?? ''));
      expect(
        deniedReceiptOutcomes.every((outcome) => outcome === 'refused'),
        'any retained official approval receipt records the historical Deny decision',
      ).toBe(true);
      const deniedReplyRoot = assistantReplyRoot(page, 0);
      await expect(deniedReplyRoot.getByRole('button', { name: ALLOW_LABEL, exact: true }),
        'the settled denied reply offers no Allow control').toHaveCount(0);
      await expect(deniedReplyRoot.getByRole('button', { name: DENY_LABEL, exact: true }),
        'the settled denied reply offers no Deny control').toHaveCount(0);
      expect(
        (await readPendingApprovals(page.request, serviceUrl, headers))
          .filter((approval) => approval.id === interrupt.id),
        'the denied approval is no longer listed as pending',
      ).toEqual([]);
      await expectNoDangerBanner(page, 'The denied try-on turn');

      expect(traffic.responses.filter((entry) => entry.status < 200 || entry.status >= 300),
        'every chat response of the denied attempt must be 2xx').toEqual([]);
      expect(traffic.responses.filter((entry) => entry.method === 'POST' && entry.path === '/chat'),
        'one turn and one Deny continuation, both accepted as a stream').toHaveLength(2);
      expect(traffic.requests.filter((entry) => entry.method === 'POST' && entry.path.startsWith('/chat/approvals/')),
        'nothing may post to the deleted POST /chat/approvals/{id}').toEqual([]);

      // The product assertion stands on its own; teardown runs separately in afterEach.
      productResult = 'passed';
    } finally {
      await attachStartVtoWordingEvidence(page, serviceUrl, headers, wording, {
        attachmentName: '#527 wording evidence: Deny',
      });
      page.off('request', recordServiceVtoRequest);
      traffic.stop();
    }
  });
});

test.describe('Stylist chat try-on with no matching clothes explains no match and opens no gate @regression @full-stack', () => {
  // A fresh leased account owns no clothes. The platform must explain the no-match outcome and
  // open no gate; it must not substitute a saved Outfit, a garment or a credit-bearing attempt.
  test.describe.configure({ retries: 0 });
  useAgentChatAttempt();

  test('explains the no-match try-on without a gate or effect', async ({ page }) => {
    test.setTimeout(SCENE_APPROVAL_TIMEOUT_MS);

    const serviceUrl = requireEnvironment('E2E_SERVICE_URL');
    const agentOrigin = agentOriginOf(serviceUrl);
    const headers = serviceHeaders(authorization);

    const baselineCredits = await dailyCredits(page, serviceUrl, headers);
    expect(Number.isInteger(baselineCredits)).toBe(true);
    expect(baselineCredits).toBeGreaterThan(0);
    const outfitBaseline = await page.request.get(`${serviceUrl}/outfits`, { headers });
    expect(outfitBaseline.status(), 'the fresh account reads its own outfits').toBe(200);
    expect((await readServiceJson<{ outfits: unknown[] }>(outfitBaseline)).outfits,
      'the no-match scene leases a fresh account with no saved outfit').toEqual([]);
    const wardrobeBaseline = await page.request.get(`${serviceUrl}/wardrobe`, { headers });
    expect(wardrobeBaseline.status(), 'the fresh account reads its own wardrobe').toBe(200);
    expect(await readServiceJson<unknown[]>(wardrobeBaseline),
      'the no-match scene leases a fresh account with no wardrobe item').toEqual([]);
    expect((await listGenerations(page, serviceUrl, headers)).total,
      'the fresh account has no generation before the try-on').toBe(0);

    await openStylist(page);
    const traffic = recordAgentTraffic(page, agentOrigin);
    try {
      const turn = await chatTurnFrom(
        page,
        agentOrigin,
        serviceUrl,
        headers,
        async () => {
          await messageInput(page).fill('Please try on my saved outfit.');
          assertE2EExecution();
          await sendMessage(page).click();
        },
        'The no-match try-on turn',
      );
      expect(turn.status, 'the chat turn must be accepted as a stream').toBe(200);
      expectWellFormedAguiStream(turn.stream, 'The no-match try-on protocol run');
      const identity = protocolIdentityOf(turn.stream, 'The no-match try-on protocol run');
      const terminator = turn.stream.events[turn.stream.events.length - 1];
      expect(terminator.type, 'a no-match reply ends with RUN_FINISHED, not an approval park').toBe('RUN_FINISHED');
      expect(outcomeTypeOf(terminator), 'a no-match reply is the model answer, never an approval interrupt')
        .not.toBe('interrupt');
      expect(interruptsOf(terminator), 'no approval gate opens without a valid explicit selection').toEqual([]);
      expect(turn.stream.events.filter((event) => event.type === 'RUN_ERROR'),
        'the no-match reply is not a failed stream').toEqual([]);
      // #529's shape: a new run's start_vto takes exactly one explicit selector. A no-match
      // reply must not fall back to the retired zero-argument auto-newest call.
      expect(
        turn.stream.events.filter((event) => (
          event.type === 'TOOL_CALL_START' && event.payload.toolCallName === APPROVAL_TOOL
        )),
        'no zero-argument start_vto call is emitted for a fresh account with no selection',
      ).toEqual([]);

      const run = await waitForAgentRunPage(page.request, serviceUrl, headers, identity.durableRunId,
        (candidate) => candidate.terminal && candidate.events.length > 0, {
          timeout: AGENT_RUN_TERMINAL_WAIT_MS,
          description: 'The no-match try-on run must reach its terminal status',
        });
      expect(['succeeded', 'succeeded_with_tool_errors'], 'the no-match reply ends as an ordinary model answer')
        .toContain(run.status);
      const terminalEvents = wireEventsOf(run);
      const terminalRuns = protocolRunsOf(identity.durableRunId, terminalEvents);
      expect(terminalRuns, 'the no-match turn is one protocol run').toHaveLength(1);
      expectClosedSubagentsBalanced(terminalRuns, 'The no-match try-on run');
      expect(terminalEvents.filter((event) => event.type === 'RUN_ERROR'),
        'the no-match reply commits no RUN_ERROR').toEqual([]);
      expect(await readPendingApprovals(page.request, serviceUrl, headers),
        'the no-match turn leaves no pending approval').toEqual([]);

      await expect.poll(async () => await renderedTopLevelReplyCount(page), {
        timeout: AGENT_CARD_WAIT_MS,
        intervals: [100, 250, 500, 1_000],
      }).toBe(1);
      await expect.poll(async () => (await renderedRootReplies(page))[0]?.text ?? '', {
        timeout: AGENT_CARD_WAIT_MS,
        intervals: [100, 250, 500, 1_000],
      }).not.toBe('');
      const committed = await renderedRootReplies(page);
      expect(committed, 'the no-match turn has exactly one committed root reply').toHaveLength(1);
      expectNoForbiddenPendingApprovalCopy(committed[0].text, 'The no-match turn\'s final reply');
      await expect(page.locator(TOOL_FALLBACK_APPROVAL), 'a no-match turn renders no official approval gate')
        .toHaveCount(0);
      await expect(stylistLayer(page).getByRole('group', { name: 'Try-on selection summary' }),
        'no selection summary exists without a gate').toHaveCount(0);
      await expect(page.getByRole('button', { name: ALLOW_LABEL, exact: true }),
        'the no-match turn offers no Allow control').toHaveCount(0);
      await expect(page.getByRole('button', { name: DENY_LABEL, exact: true }),
        'the no-match turn offers no Deny control').toHaveCount(0);
      await expectSingleBranchReplyControls(page, 'The terminal no-match reply');
      await expectNoDangerBanner(page, 'The no-match try-on turn');

      // No effect: the Service's own reads and the browser's requests agree no generation, no
      // credit movement, no saved Outfit and no wardrobe item was created.
      const generations = await listGenerations(page, serviceUrl, headers);
      for (const generation of generations.generations) {
        captured.push({ kind: 'outfit_generation', id: generation.id });
      }
      expect(generations.total, 'the no-match reply dispatches no VTO generation').toBe(0);
      expect(await dailyCredits(page, serviceUrl, headers), 'the no-match reply spends no credit')
        .toBe(baselineCredits);
      const outfitAfter = await page.request.get(`${serviceUrl}/outfits`, { headers });
      expect(outfitAfter.status(), 'the fresh account still reads its own outfits').toBe(200);
      expect((await readServiceJson<{ outfits: unknown[] }>(outfitAfter)).outfits,
        'the no-match reply creates no Outfit').toEqual([]);
      const wardrobeAfter = await page.request.get(`${serviceUrl}/wardrobe`, { headers });
      expect(wardrobeAfter.status(), 'the fresh account still reads its own wardrobe').toBe(200);
      expect(await readServiceJson<unknown[]>(wardrobeAfter), 'the no-match reply creates no wardrobe item')
        .toEqual([]);

      expect(traffic.responses.filter((entry) => entry.status < 200 || entry.status >= 300),
        'every chat response of the no-match attempt must be 2xx').toEqual([]);
      expect(traffic.responses.filter((entry) => entry.method === 'POST' && entry.path === '/chat'),
        'one no-match turn was accepted as a stream').toHaveLength(1);
      expect(traffic.requests.filter((entry) => entry.method === 'POST' && entry.path.startsWith('/chat/approvals/')),
        'nothing may post to the deleted POST /chat/approvals/{id}').toEqual([]);

      // The product assertion stands on its own; teardown runs separately in afterEach.
      productResult = 'passed';
    } finally {
      traffic.stop();
    }
  });
});

test.describe('Stylist chat contaminated history captures an approved try-on for Acceptance wording review @regression @full-stack', () => {
  // One real model-driven approval park and continuation, with a paid generation, per attempt.
  test.describe.configure({ retries: 0 });
  useAgentChatAttempt();

  test('captures the approved try-on reply after contaminated history', async ({ page }) => {
    test.setTimeout(SCENE_APPROVAL_TIMEOUT_MS);

    const serviceUrl = requireEnvironment('E2E_SERVICE_URL');
    const serviceJson = serviceJsonFor(serviceUrl);
    const headers = serviceHeaders(authorization);
    const baselineCredits = await dailyCredits(page, serviceUrl, headers);
    expect(Number.isInteger(baselineCredits)).toBe(true);
    expect(baselineCredits).toBeGreaterThan(0);

    // A saved outfit makes the approved start_vto succeed and create the real generation whose
    // contaminated-context reply is captured for the OPEN Acceptance wording review.
    const garment = await uploadTaggedGarment(page, serviceUrl, serviceJson, headers);
    captured.push({ kind: 'wardrobe_item', id: garment.id });
    const outfit = await saveOneOutfit(page, serviceJson, garment);
    captured.push({ kind: 'outfit', id: outfit.id });
    const tryOnSentence = tryOnOutfitSentence(outfit);
    const expectedSummary = outfitTryOnSummary(outfit);

    const threadId = randomUUID();
    const messages = [
      ...CONTAMINATED_HISTORY.map((message) => ({
        id: randomUUID(),
        role: message.role,
        content: message.content,
      })),
      { id: randomUUID(), role: 'user' as const, content: tryOnSentence },
    ];
    const wording = createStartVtoWordingEvidence('start-vto-contaminated-history');
    wording.threadId = threadId;
    wording.domReplyIndex = 0;
    wording.readDirectThreadDom = false;
    try {
      const park = await postRunAgentInputTurn(page.request, serviceUrl, headers, {
        threadId,
        runId: randomUUID(),
        messages,
        forwardedProps: {
          turnId: randomUUID(),
          runConfig: { anywear: { expectedRevision: '0' } },
        },
      }, 'The contaminated-history try-on park');
    expect(park.status, 'the direct new-thread try-on turn must be accepted as a stream').toBe(200);
    expectWellFormedAguiStream(park.stream, 'The contaminated-history parked protocol run');
    const parked = expectInterruptingPark(
      park.stream, 'The contaminated-history parked protocol run', APPROVAL_TOOL, expectedSummary.message,
    );
    expect(parked.interrupts, 'the contaminated-history park names exactly one open approval').toHaveLength(1);
    expect(parked.identity.threadId, 'the direct RunAgentInput names the thread the stream started on')
      .toBe(threadId);
    const interrupt = parked.interrupts[0];
    wording.runId = parked.identity.durableRunId;
    wording.attempt = parked.identity.attempt;
    wording.parked = parkedStartVtoEvidence(parked, park.stream.events);
    wording.pendingAssistantProse.source = 'parked MESSAGES_SNAPSHOT (direct Agent POST /chat; no browser pending view)';
    wording.pendingAssistantProse.snapshot = snapshotAssistantProse(park.stream.events);

    // The opening transcript is the public RunAgentInput body: both stale assistant paragraphs
    // and the real current try-on sentence reached the Agent through POST /chat, with no private
    // database write and no fabricated final reply.
    expect(park.requestBody.messages, 'the direct RunAgentInput carries the seeded transcript')
      .toHaveLength(messages.length);
    expect(park.requestBody.messages.map((message) => message.role),
      'the seeded transcript alternates user and assistant before the current user turn')
      .toEqual(['user', 'assistant', 'user', 'assistant', 'user']);
    expect(singleBranchAdmissionOf(park.requestBody).expectedRevision,
      'the first admission of a brand-new thread carries expectedRevision "0"').toBe('0');

    const pending = await waitForPendingApproval(page.request, serviceUrl, headers, interrupt.id, {
      timeout: AGENT_APPROVAL_ROW_WAIT_MS,
      description: 'The contaminated-history start_vto gate must be listed as pending',
    });
    expect(pending.runId, 'the pending approval names the parked run the stream started')
      .toBe(parked.identity.durableRunId);
    expect(pending.toolName, 'the pending approval is the start_vto the model called').toBe(APPROVAL_TOOL);

    const resume = await postRunAgentInputTurn(page.request, serviceUrl, agentSelectionHeaders(headers), {
      threadId,
      runId: randomUUID(),
      messages: [],
      resume: [{ interruptId: interrupt.id, status: 'resolved', payload: { approved: true } }],
    }, 'The contaminated-history approved continuation');
    expect(resume.status, 'the approved continuation must be accepted as a stream').toBe(200);
    wording.continuationEvents = resume.stream.events;
    expectWellFormedAguiStream(resume.stream, 'The contaminated-history continuation protocol run');
    expectAllowResume(resume, parked.identity.threadId, parked.interrupts,
      'The contaminated-history continuation');
    const continued = protocolIdentityOf(resume.stream, 'The contaminated-history continuation protocol run');
    expect(continued.threadId, 'the continuation stays on the direct run\'s thread').toBe(threadId);
    expect(continued.durableRunId, 'the continuation resumes the same durable run')
      .toBe(parked.identity.durableRunId);
    expect(continued.attempt, 'one Allow invocation bumps the durable attempt exactly once')
      .toBe(parked.identity.attempt + 1);

    const run = await waitForAgentRunPage(page.request, serviceUrl, headers, parked.identity.durableRunId,
      (candidate) => candidate.terminal && candidate.events.length > 0
        && candidate.events[candidate.events.length - 1].kind === 'RUN_FINISHED', {
        timeout: AGENT_RUN_TERMINAL_WAIT_MS,
        description: 'The contaminated-history approved run must reach a terminal status with its terminator committed',
      });
    wording.readDirectThreadDom = true;
    // Register every observed generation before asserting one: a red run must still be disposable.
    const generations = await listGenerations(page, serviceUrl, headers);
    for (const generation of generations.generations) captured.push({ kind: 'outfit_generation', id: generation.id });
    expect(run.status, 'the approved try-on succeeds despite the contaminated history').toBe('succeeded');

    const terminalEvents = wireEventsOf(run);
    const terminalRuns = protocolRunsOf(parked.identity.durableRunId, terminalEvents);
    expect(terminalRuns, 'one park and one Allow continuation are exactly two protocol runs').toHaveLength(2);
    expect(
      terminalRuns.map((candidate) => statusOfTerminator(candidate.terminator)),
      'the contaminated-history turn publishes its park and then its terminal success',
    ).toEqual(['waiting_approval', 'succeeded']);
    expect(terminalEvents.filter((event) => event.type === 'RUN_ERROR'), 'the approved success carries no RUN_ERROR')
      .toHaveLength(0);
    expectClosedSubagentsBalanced(terminalRuns, 'The contaminated-history try-on run');

    const approvedResults = terminalEvents.filter((event) => (
      event.type === 'TOOL_CALL_RESULT' && event.payload.toolCallId === interrupt.toolCallId
    ));
    expect(approvedResults, 'the approved call records exactly one tool result').toHaveLength(1);
    expect(toolResultErrorOf(approvedResults[0]), 'the approved tool result is not an error').toBeUndefined();
    const approvedValue = toolResultPayloadOf(approvedResults[0]);
    const approvedGenerationId = approvedValue === undefined ? undefined : textOf(approvedValue.generationId);
    expect(typeof approvedGenerationId, 'the approved tool result names the generation it created')
      .toBe('string');
    expect(approvedGenerationId, 'the approved tool result states a non-empty generation handle')
      .not.toBe('');

    // The final visible answer is read from the continuation wire and the canonical history read.
    // Both must carry the truth; a clean conversation alone would not have exercised the seeded
    // stale assistant paragraphs.
    const history = await readThreadHistory(page.request, serviceUrl, headers, threadId);
    const historyReply = historyReplyText(history, parked.identity.durableRunId);
    const wireFinalReply = delegatedRootReplyText(terminalRuns[1].events);
    expect(historyReply, 'the canonical history carries a final visible reply for the approved run')
      .not.toBe('');
    expect(wireFinalReply, 'the continuation wire carries a final visible reply').not.toBe('');
    expect(historyReply, 'the canonical history and the continuation wire carry the same final reply')
      .toContain(wireFinalReply);
    expectNoForbiddenPendingApprovalCopy(historyReply, 'The contaminated-history final reply');
    expectNoForbiddenPendingApprovalCopy(wireFinalReply, 'The contaminated-history continuation wire reply');

    // One real effect under the contaminated context.
    expect(generations.total, 'the approved try-on executes exactly one effect').toBe(1);
    expect(generations.generations).toHaveLength(1);
    expect(await dailyCredits(page, serviceUrl, headers), 'the approved try-on spends exactly one credit')
      .toBe(baselineCredits - 1);
    const outfitAfter = await readOutfit(page, serviceUrl, headers, outfit.id);
    expect(outfitAfter.generationCount, 'the attempt\'s one outfit gains exactly one generation row').toBe(1);

    // The product assertion stands on its own; teardown runs separately in afterEach.
    productResult = 'passed';
    } finally {
      await attachStartVtoWordingEvidence(page, serviceUrl, headers, wording, {
        attachmentName: '#527 wording evidence: contaminated history',
        readDirectThreadDom: wording.readDirectThreadDom === true,
      });
    }
  });
});

// ---------------------------------------------------------------------------------------------
// Bidirectional image chat (#500).
//
// The four token-driven tool/reply choices below are model-owned. Each user prompt names the
// requested outcome and, where an id is required, the exact item id the deployed Service
// returned for this attempt; the assertions then read the Agent's published AG-UI stream/journal
// and the Service's own read models instead of trusting a model's prose.
// ---------------------------------------------------------------------------------------------

const ADD_WARDROBE_IMAGE_TOOL = 'add_wardrobe_item';
const SHOW_WARDROBE_IMAGES_TOOL = 'show_wardrobe_images';
const IMAGE_APPROVAL_PROMPT = `approval required for ${ADD_WARDROBE_IMAGE_TOOL}`;
const ADD_DENY_PROMPT = 'Please use add_wardrobe_item to add the garment in this attached photo to my wardrobe.';
const ADD_ALLOW_PROMPT = 'Please use add_wardrobe_item to add the garment in this newly attached photo to my wardrobe.';
const FINAL_IMAGE_PROMPT = 'Please look at this newly attached garment photo and describe it briefly in one sentence. Do not add it to my wardrobe.';
const USER_MESSAGE_ROOT = '[data-slot="aui_user-message-root"]';
const IMAGE_CHAT_TIMEOUT_MS = 1_500_000;
const IMAGE_CHAT_UI_WAIT_MS = 120_000;
const IMAGE_CHAT_TAGGING_WAIT_MS = 600_000;
const UUID_TEXT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function readWardrobeList(
  page: Page,
  serviceUrl: string,
  headers: Record<string, string>,
): Promise<WardrobeItem[]> {
  const response = await page.request.get(`${serviceUrl}/wardrobe`, { headers });
  expect(response.status()).toBe(200);
  return await readServiceJson<WardrobeItem[]>(response);
}

async function readWardrobeItemDetail(
  page: Page,
  serviceUrl: string,
  headers: Record<string, string>,
  itemId: string,
): Promise<WardrobeItemDetail> {
  const response = await page.request.get(`${serviceUrl}/wardrobe/items/${itemId}`, { headers });
  expect(response.status(), `GET /wardrobe/items/${itemId} must read the attempt's own item`).toBe(200);
  return await readServiceJson<WardrobeItemDetail>(response);
}

function primaryImageOf(item: WardrobeItemDetail, description: string): WardrobeImageEntry {
  const image = item.images.find((entry) => entry.isPrimary) ?? item.images[0];
  if (image === undefined) throw new Error(`${description}: wardrobe item ${item.id} carries no gallery image`);
  expect(image.imageId, `${description}: the gallery image carries a uuid imageId`).toMatch(UUID_TEXT);
  return image;
}

async function waitForWardrobeItemReady(
  page: Page,
  serviceUrl: string,
  headers: Record<string, string>,
  itemId: string,
  description: string,
): Promise<WardrobeItemDetail> {
  let latest: WardrobeItemDetail | undefined;
  await expect.poll(async () => {
    latest = await readWardrobeItemDetail(page, serviceUrl, headers, itemId);
    return latest.taggingStatus;
  }, {
    timeout: IMAGE_CHAT_TAGGING_WAIT_MS,
    intervals: [1_000, 2_000, 5_000],
  }).toBe('ready');
  if (latest === undefined) throw new Error(`${description}: the wardrobe item was never read`);
  return latest;
}

/** The real Service's answer to one owner-scoped image signing read. */
async function postImageUrls(
  page: Page,
  serviceUrl: string,
  headers: Record<string, string>,
  imageIds: readonly string[],
): Promise<unknown> {
  const response = await page.request.post(`${serviceUrl}/images/urls`, {
    headers,
    data: { imageIds },
  });
  expect(response.status(), 'the owner-scoped POST /images/urls must be admitted').toBe(200);
  return await readServiceJson<unknown>(response);
}

interface AttachedImageTurn {
  readonly turn: ChatTurn;
  readonly imageId: string;
}

/**
 * Attach one real garment fixture through the official composer, send it, and capture the three
 * Service upload/confirm/sign boundaries plus the AG-UI `ImagePart.metadata.anywear.imageId` the
 * deployed Client put on the newest user message. The fixture is an actual photo; no image bytes
 * are put in the request body.
 */
async function sendAttachedImageTurn(
  page: Page,
  agentOrigin: string,
  serviceUrl: string,
  serviceJson: ServiceJson,
  headers: Record<string, string>,
  prompt: string,
  description: string,
): Promise<AttachedImageTurn> {
  const uploadUrlResponse = page.waitForResponse(
    serviceJson({ method: 'POST', path: '/images/upload-url' }),
    { timeout: AGENT_CARD_WAIT_MS },
  );
  const uploadResponse = page.waitForResponse(
    serviceJson({ method: 'POST', path: '/images/upload' }),
    { timeout: AGENT_CARD_WAIT_MS },
  );
  const turn = await chatTurnFrom(
    page,
    agentOrigin,
    serviceUrl,
    headers,
    async () => {
      const addAttachment = page.getByRole('button', { name: 'Add Attachment', exact: true });
      await expect(addAttachment, `${description}: the released Client shows the official attachment control`)
        .toBeVisible({ timeout: AGENT_CARD_WAIT_MS });
      await expect(addAttachment).toBeEnabled();
      const chooser = page.waitForEvent('filechooser');
      await addAttachment.click();
      await (await chooser).setFiles(uploadFixture);
      // `add` validates the container and decodes dimensions asynchronously. Sending is enabled
      // by the typed text alone, so wait for the official composer's completed attachment tile
      // before submitting; otherwise the click can race validation and send the text without
      // its image. The tile's own accessible name is the official `Preview <filename>` label.
      await expect(
        page.locator('[data-slot="aui_composer-shell"]').getByRole('button', {
          name: 'Preview dummy.png',
          exact: true,
        }),
        `${description}: the composer holds the validated image preview before Send`,
      ).toBeVisible({ timeout: AGENT_CARD_WAIT_MS });
      await messageInput(page).fill(prompt);
      await expect(sendMessage(page), `${description}: the uploaded garment photo can be sent`)
        .toBeEnabled({ timeout: AGENT_CARD_WAIT_MS });
      assertE2EExecution();
      await sendMessage(page).click();
    },
    description,
  );
  expect(turn.status, `${description}: the image-bearing turn must be accepted as a stream`).toBe(200);
  const urlAnswer = await uploadUrlResponse;
  const confirmedAnswer = await uploadResponse;
  expect(urlAnswer.status(), `${description}: the chat attachment reservation is admitted`).toBe(200);
  expect(confirmedAnswer.status(), `${description}: the chat attachment confirmation is admitted`).toBe(200);
  let requestedReservation: unknown;
  try {
    requestedReservation = urlAnswer.request().postDataJSON();
  } catch {
    requestedReservation = undefined;
  }
  expect(requestedReservation, `${description}: the Client requests the chat attachment kind for a PNG`).toEqual({
    contentType: 'image/png',
  });
  const confirmed = await readServiceJson<{ imageId: string; contentType: string; byteSize: number }>(confirmedAnswer);
  expect(confirmed.imageId, `${description}: confirmation mints the chat attachment imageId`).toMatch(UUID_TEXT);
  expect(confirmed.contentType).toBe('image/png');
  expect(confirmed.byteSize).toBeGreaterThan(0);
  expect(
    await confirmedAnswer.request().headerValue('idempotency-key'),
    `${description}: confirmation carries the reservation's idempotency key`,
  ).toBeTruthy();

  const sent = newestWireUserImages(turn.requestBody);
  expect(sent, `${description}: the newest RunAgentInput user message carries exactly the one attached image`)
    .toHaveLength(1);
  expect(sent[0].imageId, `${description}: the wire imageId is the confirmed chat attachment id`)
    .toBe(confirmed.imageId);
  expect(sent[0].sourceType, `${description}: the wire carries a url ImagePart source`).toBe('url');
  expect(sent[0].sourceValue.startsWith('data:'), `${description}: the wire carries no inline image bytes`).toBe(false);
  expect(sent[0].mimeType).toBe('image/png');
  return { turn, imageId: confirmed.imageId };
}

/** One rendered image occurrence, in conversation order, with its rendered state. */
interface RenderedImageEvidence {
  readonly role: 'user' | 'assistant';
  readonly imageId: string | null;
  readonly src: string | null;
  readonly loaded: boolean;
  readonly unavailable: boolean;
  readonly retryVisible: boolean;
  readonly caption: string | null;
  /** The image id whose `/images/urls` answer carried this `<img src>`, if any. */
  readonly urlOwner: string | null;
}

function renderedImageEvidence(
  messages: readonly RenderedChatMessage[],
  exchanges: readonly ImageUrlsExchange[],
): readonly RenderedImageEvidence[] {
  const owners = signedUrlOwners(exchanges);
  const images: RenderedImageEvidence[] = [];
  for (const message of messages) {
    if (message.role === 'user') {
      for (const image of message.userImages) {
        images.push({
          role: 'user',
          imageId: owners.get(image.src) ?? null,
          src: image.src,
          loaded: image.loaded,
          unavailable: false,
          retryVisible: false,
          caption: null,
          urlOwner: owners.get(image.src) ?? null,
        });
      }
    } else if (message.role === 'assistant') {
      for (const figure of message.figures) {
        images.push({
          role: 'assistant',
          imageId: figure.imageId === '' ? null : figure.imageId,
          src: figure.src,
          loaded: figure.loaded,
          unavailable: figure.unavailable,
          retryVisible: figure.retryVisible,
          caption: figure.caption,
          urlOwner: figure.src === null ? null : (owners.get(figure.src) ?? null),
        });
      }
    }
  }
  return images;
}

/**
 * A stable view of the rendered images: sender, stable id, whether the real `<img>` loaded, and
 * whether the URL resolved for that id is the URL painted on the element. A substituted image is
 * therefore a named `substituted` state, never a matching thumbnail.
 */
function imageRenderView(images: readonly RenderedImageEvidence[]): readonly Record<string, unknown>[] {
  return images.map((image) => ({
    role: image.role,
    imageId: image.imageId,
    state: image.unavailable
      ? (image.retryVisible ? 'unavailable' : 'unavailable-without-retry')
      : image.loaded
        ? (image.urlOwner !== null && image.urlOwner === image.imageId ? 'loaded' : 'substituted')
        : 'not-loaded',
    caption: image.caption,
  }));
}

/** Poll the deployed Thread until its rendered images match the exact expected sequence/state. */
async function expectRenderedImageStates(
  page: Page,
  imageTraffic: ImageUrlsTraffic,
  expected: readonly Record<string, unknown>[],
  description: string,
): Promise<void> {
  let last: readonly Record<string, unknown>[] = [];
  try {
    await expect.poll(async () => {
      last = imageRenderView(renderedImageEvidence(
        await renderedChatMessages(page),
        await imageTraffic.exchanges(),
      ));
      return last;
    }, {
      timeout: IMAGE_CHAT_UI_WAIT_MS,
      intervals: [250, 500, 1_000, 2_000],
    }).toEqual(expected);
  } catch (error) {
    throw new Error(
      `${description}: rendered images did not reach the expected sequence within ${IMAGE_CHAT_UI_WAIT_MS} ms; `
      + `last observed ${JSON.stringify(last)}`,
      { cause: error },
    );
  }
}

/** The last user bubble must show exactly the newly uploaded chat image and no other image. */
async function expectLatestUserBubbleImage(
  page: Page,
  imageTraffic: ImageUrlsTraffic,
  imageId: string,
): Promise<void> {
  await expect.poll(async () => {
    const messages = await renderedChatMessages(page);
    const userMessages = messages.filter((message) => message.role === 'user');
    const latest = userMessages[userMessages.length - 1];
    if (latest === undefined || latest.userImages.length !== 1) return false;
    const owners = signedUrlOwners(await imageTraffic.exchanges());
    const image = latest.userImages[0];
    if (!image.loaded) return false;
    // Immediately after a send the official attachment view deliberately prefers the local
    // `blob:` object URL held by the pending attachment; the identity is bound on the wire by
    // `newestWireUserImages` in the caller. A server URL, when painted, must belong to the same
    // imageId. A restored/parked bubble painted from the refs-only journal must therefore still
    // resolve to a loadable URL, never a dangling `anywear-image:` source.
    const owner = owners.get(image.src);
    return owner === undefined ? image.src.startsWith('blob:') : owner === imageId;
  }, {
    timeout: IMAGE_CHAT_UI_WAIT_MS,
    intervals: [250, 500, 1_000, 2_000],
  }).toBe(true);
  const latest = page.locator(USER_MESSAGE_ROOT).last();
  // The user attachment is painted by the official AttachmentUI through AvatarImage with an
  // empty alt, which is correct decorative markup and has no accessible `img` role. Query the
  // element itself instead of `getByRole('img')`.
  const userImage = latest.locator('img');
  await expect(userImage).toHaveCount(1);
  await expect.poll(async () => await userImage.evaluate((img) => {
    const element = img as HTMLImageElement;
    return element.complete && element.naturalWidth > 0;
  })).toBe(true);
}

/**
 * Wait, bounded, for one figure of one committed root reply to be a real loaded image.
 *
 * `renderedRootReplies` computes `loaded` from `img.complete && naturalWidth > 0` at the
 * sampling instant. Immediately after a reload the official image element can still be in
 * its normal loading placeholder while the reply text has already rendered, so a synchronous
 * `loaded` read is a sampling race. Poll the same root snapshot with the scene's UI budget
 * until the figure is loaded, fail immediately when the official
 * `anywear-image-unavailable` (retry) state renders, and fail clearly at the timeout with
 * the last observed state instead of accepting any terminal figure state.
 */
async function expectRootFigureLoaded(
  page: Page,
  replyIndex: number,
  figureIndex: number,
  description: string,
): Promise<RootReplyFigure> {
  let last: RootReplyFigure | undefined;
  let lastState = rootFigureLoadState(undefined);
  try {
    await expect.poll(async () => {
      const replies = await renderedRootReplies(page);
      last = replies[replyIndex]?.figures[figureIndex];
      lastState = rootFigureLoadState(last);
      if (lastState === 'unavailable') {
        throw new Error(
          `${description}: the root image reached the official unavailable/retry state: ${JSON.stringify(last)}`,
        );
      }
      return lastState === 'loaded';
    }, { timeout: DELEGATED_UI_WAIT_MS, intervals: [250, 500, 1_000] }).toBe(true);
  } catch (error) {
    throw new Error(
      `${description}: the root image was not loaded within ${DELEGATED_UI_WAIT_MS} ms; `
      + `last state ${lastState} ${JSON.stringify(last ?? null)}`,
      { cause: error },
    );
  }
  expect(last, `${description}: the polled root figure is present`).toBeDefined();
  expect(last?.unavailable, `${description}: the loaded root image is not in the unavailable/retry state`).toBe(false);
  expect(last?.loaded, `${description}: the root image is actually loaded`).toBe(true);
  if (last === undefined) {
    throw new Error(`${description}: the loaded root figure disappeared after the poll`);
  }
  return last;
}

/** The one official `ToolFallback` gate for the approval-gated image copy. */
async function renderedAddWardrobeItemGate(page: Page): Promise<{ readonly gate: Locator; readonly tool: Locator }> {
  const promptGates = page.locator(TOOL_FALLBACK_APPROVAL).filter({ hasText: IMAGE_APPROVAL_PROMPT });
  await expect(promptGates, `the deployed Client must render the official ${ADD_WARDROBE_IMAGE_TOOL} Allow/Deny gate`)
    .toHaveCount(1, { timeout: AGENT_CARD_WAIT_MS });
  const gate = promptGates.first();
  await expect(gate).toBeVisible();
  const tool = page.locator(TOOL_FALLBACK_ROOT).filter({ has: promptGates });
  await expect(tool, `the image-copy approval renders in exactly one official ToolFallback`).toHaveCount(1);
  await expect(tool.locator(TOOL_FALLBACK_TRIGGER_LABEL), 'the approval ToolFallback names add_wardrobe_item')
    .toContainText(ADD_WARDROBE_IMAGE_TOOL);
  await expect(gate.getByRole('button', { name: ALLOW_LABEL, exact: true })).toBeEnabled();
  await expect(gate.getByRole('button', { name: DENY_LABEL, exact: true })).toBeEnabled();
  return { gate, tool };
}

/** Press one official approval decision and read the continuation stream it sends. */
function pressApprovalDecision(
  page: Page,
  agentOrigin: string,
  serviceUrl: string,
  headers: Record<string, string>,
  gate: Locator,
  decision: 'Allow' | 'Deny',
  description: string,
): Promise<ChatTurn> {
  return chatTurnFrom(
    page,
    agentOrigin,
    serviceUrl,
    headers,
    async () => {
      assertE2EExecution();
      await gate.getByRole('button', { name: decision, exact: true }).click();
    },
    description,
  );
}

interface HistoryImageOccurrence {
  readonly runId: string;
  readonly role: 'user' | 'assistant';
  readonly imageId: string;
  readonly itemId: string | null;
  readonly name: string | null;
}

/**
 * The image occurrences the conversation-wide history read carries, in API order. User parts are
 * validated as the stable refs-only durable form; activity descriptors are already validated by
 * the shared parser and are checked here against the stream's item association.
 */
function historyImagesOf(
  history: Awaited<ReturnType<typeof readThreadHistory>>,
): readonly HistoryImageOccurrence[] {
  const occurrences: HistoryImageOccurrence[] = [];
  for (const entry of history.entries) {
    const parts = userImagePartsOfMessage(entry.message, `history message ${entry.message.id}`);
    for (const part of parts) {
      expectDurableUserImagePart(part, `history message ${entry.message.id}`);
      expect(part.mimeType, `history user image ${part.imageId} keeps its mimeType`).toBe('image/png');
      occurrences.push({
        runId: entry.runId,
        role: 'user',
        imageId: part.imageId,
        itemId: null,
        name: null,
      });
    }
    const activity = historyActivityOf(entry);
    if (activity !== undefined) {
      for (const descriptor of activity.descriptors) {
        occurrences.push({
          runId: entry.runId,
          role: 'assistant',
          imageId: descriptor.imageId,
          itemId: descriptor.itemId ?? null,
          name: descriptor.name,
        });
      }
    }
  }
  return occurrences;
}

test.describe('Stylist chat exchanges images in both directions across turns, reload and unavailable state @regression @full-stack', () => {
  // Multiple model calls plus one paid auto-tagging task per attempt: never retry automatically.
  test.describe.configure({ retries: 0 });
  useAgentChatAttempt({ deleteOwnedAccountAfterTeardown: true });

  test('exchanges images in both directions across turns, reload and unavailable state', async ({ page }) => {
    test.setTimeout(IMAGE_CHAT_TIMEOUT_MS);

    const serviceUrl = requireEnvironment('E2E_SERVICE_URL');
    const serviceOrigin = serviceOriginOf(serviceUrl);
    const serviceJson = serviceJsonFor(serviceUrl);
    const agentOrigin = agentOriginOf(serviceUrl);
    const headers = serviceHeaders(authorization);

    // The Beta tuple must advertise the approved vision configuration before any upload starts.
    // A deployment without it is a named precondition failure, never a silently skipped image
    // scenario and never a false claim that the Agent saw an image.
    const capabilities = await readAgentImageCapabilities(page.request, serviceUrl, headers);
    expect(
      capabilities.available,
      'GET /chat/capabilities must report image input available on the image-qualified Beta tuple',
    ).toBe(true);
    expect(capabilities.visionModelConfigured, 'the approved AGENT_VISION_MODEL_ID must be configured').toBe(true);
    expect(capabilities.types).toEqual(expect.arrayContaining(['image/jpeg', 'image/png', 'image/webp']));
    expect(capabilities.maxImagesPerMessage).toBe(4);
    expect(capabilities.maxImagesPerReply).toBe(4);

    // One already-tagged wardrobe item gives the show request a real photo and caption that were
    // never part of the chat before, so its first display proves a fresh POST /images/urls call.
    const seed = await uploadTaggedGarment(page, serviceUrl, serviceJson, headers);
    captured.push({ kind: 'wardrobe_item', id: seed.id });
    const seedItem = await waitForWardrobeItemReady(page, serviceUrl, headers, seed.id, 'The showcase item');
    const seedImage = primaryImageOf(seedItem, 'The showcase item');
    const seedName = seedItem.name;
    if (seedName === null || seedName.trim() === '') {
      throw new Error('The auto-tagged showcase item must have a non-empty name for the caption proof');
    }
    const initialWardrobe = await readWardrobeList(page, serviceUrl, headers);
    expect(initialWardrobe.map((item) => item.id), 'the showcase item is the attempt\'s only active wardrobe item')
      .toEqual([seed.id]);

    await openStylist(page);
    const traffic = recordAgentTraffic(page, agentOrigin);
    const imageTraffic = recordImageUrlsTraffic(page, serviceOrigin);
    try {
      // ---- Turn 1: attach a real garment photo, see it in the bubble, open the gate, Deny. ----
      const deniedSend = await sendAttachedImageTurn(
        page,
        agentOrigin,
        serviceUrl,
        serviceJson,
        headers,
        ADD_DENY_PROMPT,
        'The first attached garment turn the attempt sent',
      );
      const firstChatImageId = deniedSend.imageId;
      await expectLatestUserBubbleImage(page, imageTraffic, firstChatImageId);
      expect(userMessageTextOf(newestWireUserMessage(deniedSend.turn.requestBody)), 'the user bubble carries the add request')
        .toContain('add_wardrobe_item');

      const firstTurn = deniedSend.turn;
      expectWellFormedAguiStream(firstTurn.stream, 'The first image-bearing protocol run');
      const deniedPark = expectInterruptingPark(
        firstTurn.stream,
        'The first image-bearing protocol run',
        ADD_WARDROBE_IMAGE_TOOL,
      );
      expect(deniedPark.interrupts, 'the image-copy write parks exactly one approval').toHaveLength(1);
      const denyInterrupt = deniedPark.interrupts[0];
      if (denyInterrupt.toolCallId === null) throw new AgentWireFailure('the image-copy gate carries no toolCallId');
      const denyToolCallId = denyInterrupt.toolCallId;
      const denyRunId = deniedPark.identity.durableRunId;
      const threadId = deniedPark.identity.threadId;
      const denyGate = await renderedAddWardrobeItemGate(page);
      const denyApproval = await waitForPendingApproval(page.request, serviceUrl, headers, denyInterrupt.id, {
        timeout: AGENT_APPROVAL_ROW_WAIT_MS,
        description: 'The add_wardrobe_item gate the deployed Client rendered',
      });
      expect(denyApproval.toolName, 'the pending approval is the image-copy write tool').toBe(ADD_WARDROBE_IMAGE_TOOL);
      expect(denyApproval.runId, 'the pending approval belongs to the parked image-bearing run').toBe(denyRunId);

      const deniedContinuation = await pressApprovalDecision(
        page,
        agentOrigin,
        serviceUrl,
        headers,
        denyGate.gate,
        DENY_LABEL,
        'The Deny continuation for add_wardrobe_item',
      );
      expect(deniedContinuation.status, 'the Deny continuation must be accepted as a stream').toBe(200);
      expectWellFormedAguiStream(deniedContinuation.stream, 'The Deny continuation');
      const denyAnswers = expectCoveredResume(
        deniedContinuation,
        threadId,
        deniedPark.interrupts,
        'The Deny continuation',
      );
      expect(denyAnswers, 'one Deny press answers the single image-copy gate').toHaveLength(1);
      expect(denyAnswers[0].status, 'Deny is a resolved approval answer').toBe('resolved');
      expect(denyAnswers[0].payload, 'Deny sends the S1 approved:false payload').toEqual({ approved: false });
      const denyContinued = protocolIdentityOf(deniedContinuation.stream, 'The Deny continuation');
      expect(denyContinued.threadId).toBe(threadId);
      expect(denyContinued.durableRunId).toBe(denyRunId);
      expect(denyContinued.attempt, 'one Deny invocation bumps the durable attempt exactly once')
        .toBe(deniedPark.identity.attempt + 1);
      const denyPage = await waitForAgentRunPage(page.request, serviceUrl, headers, denyRunId,
        (candidate) => candidate.terminal && candidate.events.length > 0
          && candidate.events[candidate.events.length - 1].kind === 'RUN_FINISHED', {
          timeout: AGENT_RUN_TERMINAL_WAIT_MS,
          description: 'The denied image-copy run must reach a terminal status with its finish committed',
        });
      const denyEvents = wireEventsOf(denyPage);
      const denyRuns = protocolRunsOf(denyRunId, denyEvents);
      expect(denyRuns, 'one park and one Deny continuation are exactly two protocol runs').toHaveLength(2);
      expect(denyRuns[0].terminator.type).toBe('RUN_FINISHED');
      expect(outcomeTypeOf(denyRuns[0].terminator)).toBe('interrupt');
      expect(denyRuns[1].terminator.type).toBe('RUN_FINISHED');
      expect(denyEvents.filter((event) => event.type === 'RUN_ERROR')).toEqual([]);
      expect(
        toolCallArgumentsOf(denyEvents, denyToolCallId, 'The denied add_wardrobe_item run'),
        'the model chose add_wardrobe_item with the chat attachment id it was admitted to see',
      ).toEqual({ imageId: firstChatImageId });
      expect(imageActivitiesOf(denyEvents, 'The denied add_wardrobe_item run'), 'a denied copy emits no image activity')
        .toEqual([]);
      const denyWardrobe = await readWardrobeList(page, serviceUrl, headers);
      expect(denyWardrobe.map((item) => item.id), 'Deny leaves no new wardrobe item')
        .toEqual([seed.id]);

      // ---- Turn 2: attach again, Allow the official gate, and read the copied item's own image. -----
      const allowedSend = await sendAttachedImageTurn(
        page,
        agentOrigin,
        serviceUrl,
        serviceJson,
        headers,
        ADD_ALLOW_PROMPT,
        'The second attached garment turn the attempt sent',
      );
      const secondChatImageId = allowedSend.imageId;
      expect(secondChatImageId, 'the second attachment is a distinct chat image record')
        .not.toBe(firstChatImageId);
      await expectLatestUserBubbleImage(page, imageTraffic, secondChatImageId);
      expect(userMessageTextOf(newestWireUserMessage(allowedSend.turn.requestBody)), 'the second bubble carries the add request')
        .toContain('add_wardrobe_item');
      const secondTurn = allowedSend.turn;
      expectWellFormedAguiStream(secondTurn.stream, 'The second image-bearing protocol run');
      const allowedPark = expectInterruptingPark(
        secondTurn.stream,
        'The second image-bearing protocol run',
        ADD_WARDROBE_IMAGE_TOOL,
      );
      expect(allowedPark.interrupts, 'the Allow path parks exactly one add_wardrobe_item gate').toHaveLength(1);
      expect(allowedPark.identity.threadId, 'the second attachment stays in the same conversation').toBe(threadId);
      expect(allowedPark.identity.durableRunId, 'the second send is a new durable run').not.toBe(denyRunId);
      const allowRunId = allowedPark.identity.durableRunId;
      const allowInterrupt = allowedPark.interrupts[0];
      if (allowInterrupt.toolCallId === null) throw new AgentWireFailure('the second image-copy gate carries no toolCallId');
      const allowToolCallId = allowInterrupt.toolCallId;
      const allowGate = await renderedAddWardrobeItemGate(page);
      const allowApproval = await waitForPendingApproval(page.request, serviceUrl, headers, allowInterrupt.id, {
        timeout: AGENT_APPROVAL_ROW_WAIT_MS,
        description: 'The second add_wardrobe_item gate the deployed Client rendered',
      });
      expect(allowApproval.toolName).toBe(ADD_WARDROBE_IMAGE_TOOL);
      expect(allowApproval.runId).toBe(allowRunId);
      expect(allowApproval.id).not.toBe(denyApproval.id);

      const allowedContinuation = await pressApprovalDecision(
        page,
        agentOrigin,
        serviceUrl,
        headers,
        allowGate.gate,
        ALLOW_LABEL,
        'The Allow continuation for add_wardrobe_item',
      );
      expect(allowedContinuation.status, 'the Allow continuation must be accepted as a stream').toBe(200);
      expectWellFormedAguiStream(allowedContinuation.stream, 'The Allow continuation');
      expectAllowResume(
        allowedContinuation,
        threadId,
        allowedPark.interrupts,
        'The Allow continuation',
      );
      const allowContinued = protocolIdentityOf(allowedContinuation.stream, 'The Allow continuation');
      expect(allowContinued.threadId).toBe(threadId);
      expect(allowContinued.durableRunId).toBe(allowRunId);
      expect(allowContinued.attempt, 'one Allow invocation bumps the durable attempt exactly once')
        .toBe(allowedPark.identity.attempt + 1);

      const allowPage = await waitForAgentRunPage(page.request, serviceUrl, headers, allowRunId,
        (candidate) => candidate.terminal && candidate.events.length > 0
          && candidate.events[candidate.events.length - 1].kind === 'RUN_FINISHED', {
          timeout: AGENT_RUN_TERMINAL_WAIT_MS,
          description: 'The allowed image-copy run must reach a terminal status with its finish committed',
        });
      const allowEvents = wireEventsOf(allowPage);
      const allowRuns = protocolRunsOf(allowRunId, allowEvents);
      expect(allowRuns, 'one park and one Allow continuation are exactly two protocol runs').toHaveLength(2);
      expect(outcomeTypeOf(allowRuns[0].terminator)).toBe('interrupt');
      expect(outcomeTypeOf(allowRuns[1].terminator)).toBe('success');
      expect(allowEvents.filter((event) => event.type === 'RUN_ERROR')).toEqual([]);
      expect(
        toolCallArgumentsOf(allowEvents, allowToolCallId, 'The allowed add_wardrobe_item run'),
        'the second model call chose add_wardrobe_item with the second admitted chat attachment id',
      ).toEqual({ imageId: secondChatImageId });
      const allowResultEvents = allowEvents.filter((event) => (
        event.type === 'TOOL_CALL_RESULT' && event.payload.toolCallId === allowToolCallId
      ));
      expect(allowResultEvents, 'the approved add_wardrobe_item call records exactly one result').toHaveLength(1);
      expect(toolResultErrorOf(allowResultEvents[0]), 'the approved add_wardrobe_item result is not an error').toBeUndefined();
      const allowContent = allowResultEvents[0].payload.content;
      if (typeof allowContent !== 'string') throw new AgentWireFailure('the approved add_wardrobe_item result carries no JSON string');
      const addResult = JSON.parse(allowContent) as Record<string, unknown>;
      expect(addResult.itemId, 'the tool result names the new wardrobe item id').toMatch(UUID_TEXT);
      expect(addResult.imageId, 'the tool result names the new wardrobe image id').toMatch(UUID_TEXT);
      if (typeof addResult.itemId !== 'string' || typeof addResult.imageId !== 'string') {
        throw new AgentWireFailure('the add_wardrobe_item result names no itemId/imageId');
      }
      const newItemId = addResult.itemId;
      const newWardrobeImageId = addResult.imageId;
      expect(newItemId, 'the new wardrobe item is not the pre-existing showcase item').not.toBe(seed.id);
      expect(newWardrobeImageId, 'the copied wardrobe image is not the chat attachment it came from')
        .not.toBe(secondChatImageId);
      expect(newWardrobeImageId, 'the copied wardrobe image is not any chat attachment id')
        .not.toBe(firstChatImageId);
      expect(newWardrobeImageId, 'the copied wardrobe image is not the showcase image')
        .not.toBe(seedImage.imageId);
      expect(addResult.taggingStatus, 'the approved copy starts in the normal auto-tagging state')
        .toBe('processing');
      expect(typeof addResult.name, 'the add result carries the item name string').toBe('string');
      const addNameAtCreation = typeof addResult.name === 'string' ? addResult.name : '';
      captured.push({ kind: 'wardrobe_item', id: newItemId });

      const allowActivities = imageActivitiesOf(allowEvents, 'The allowed add_wardrobe_item run');
      expect(allowActivities, 'the Allow reply emits one anywear.image activity').toHaveLength(1);
      expect(allowActivities[0].descriptors, 'the reply activity shows the new wardrobe image and item association')
        .toEqual([{ imageId: newWardrobeImageId, itemId: newItemId, name: addNameAtCreation }]);

      const copiedItemBeforeTagging = await readWardrobeItemDetail(page, serviceUrl, headers, newItemId);
      const copiedImage = primaryImageOf(copiedItemBeforeTagging, 'The copied item');
      expect(copiedImage.imageId, 'the new item\'s primary gallery image is the tool result\'s new imageId')
        .toBe(newWardrobeImageId);
      const copiedItem = await waitForWardrobeItemReady(
        page,
        serviceUrl,
        headers,
        newItemId,
        'The approved wardrobe copy',
      );
      expect(primaryImageOf(copiedItem, 'The tagged copied item').imageId, 'auto-tagging leaves the copied imageId unchanged')
        .toBe(newWardrobeImageId);
      const wardrobesAfterAllow = await readWardrobeList(page, serviceUrl, headers);
      expect(wardrobesAfterAllow.map((item) => item.id).sort(), 'Allow creates exactly one new wardrobe item')
        .toEqual([seed.id, newItemId].sort());

      // The rendered reply's <img> must be loaded and its URL must be the fresh /images/urls
      // answer for the NEW wardrobe image id, not the chat attachment or another item's URL.
      await expect.poll(async () => {
        const evidence = renderedImageEvidence(
          await renderedChatMessages(page),
          await imageTraffic.exchanges(),
        );
        return imageRenderView(evidence).some((image) => (
          image.role === 'assistant'
          && image.imageId === newWardrobeImageId
          && image.state === 'loaded'
          && image.caption === (addNameAtCreation === '' ? null : addNameAtCreation)
        ));
      }, {
        timeout: IMAGE_CHAT_UI_WAIT_MS,
        intervals: [250, 500, 1_000, 2_000],
      }).toBe(true);
      const addImageRequests = (await imageTraffic.exchanges()).filter((exchange) => (
        exchange.imageIds.includes(newWardrobeImageId)
      ));
      expect(addImageRequests.length, 'the Allow reply resolves its new image via POST /images/urls').toBeGreaterThanOrEqual(1);
      expect(addImageRequests.some((exchange) => (
        exchange.status === 200
        && imageUrlsAnswerOf(exchange.body, newWardrobeImageId)?.status === 'ok'
      )), 'a browser POST /images/urls answer returned a fresh signed URL for the new wardrobe image').toBe(true);

      // ---- Turn 3: show the pre-existing wardrobe item; require a fresh signing and its caption. ----
      // The seeded item is already in the wardrobe and valid by its exact id even though no
      // earlier tool result carried it; the prompt asks for one show call now with only that
      // itemId. Tool selection is still model-owned, and a missing or substituted call stays red.
      const showPrompt = showWardrobeImagePrompt({ id: seed.id, name: seedName });
      const exchangesBeforeShow = await imageTraffic.exchanges();
      const seedUrlRequestsBefore = imageUrlRequestCount(exchangesBeforeShow, seedImage.imageId);
      expect(seedUrlRequestsBefore, 'the showcase image has not been signed into the chat before its show turn').toBe(0);
      const showTurn = await chatTurnFrom(
        page,
        agentOrigin,
        serviceUrl,
        headers,
        async () => {
          await messageInput(page).fill(showPrompt);
          assertE2EExecution();
          await sendMessage(page).click();
        },
        'The show_wardrobe_images turn the attempt sent',
      );
      expect(showTurn.status, 'the show_wardrobe_images turn must be accepted as a stream').toBe(200);
      expectWellFormedAguiStream(showTurn.stream, 'The show_wardrobe_images protocol run');
      const showIdentity = protocolIdentityOf(showTurn.stream, 'The show_wardrobe_images protocol run');
      expect(showIdentity.threadId, 'the show turn stays in the same conversation').toBe(threadId);
      const showRunId = showIdentity.durableRunId;
      const showPage = await waitForAgentRunPage(page.request, serviceUrl, headers, showRunId,
        (candidate) => candidate.terminal && candidate.events.length > 0
          && candidate.events[candidate.events.length - 1].kind === 'RUN_FINISHED', {
          timeout: AGENT_RUN_TERMINAL_WAIT_MS,
          description: 'The show_wardrobe_images run must reach a terminal status with its finish committed',
        });
      const showEvents = wireEventsOf(showPage);
      expect(protocolRunsOf(showRunId, showEvents), 'the show turn is one protocol run').toHaveLength(1);
      const showStarts = showEvents.filter((event) => (
        event.type === 'TOOL_CALL_START' && event.payload.toolCallName === SHOW_WARDROBE_IMAGES_TOOL
      ));
      expect(showStarts, 'the show reply executes the show_wardrobe_images tool once').toHaveLength(1);
      const showCallId = textOf(showStarts[0].payload.toolCallId);
      if (showCallId === undefined) throw new AgentWireFailure('show_wardrobe_images carries no toolCallId');
      expect(
        toolCallArgumentsOf(showEvents, showCallId, 'The show_wardrobe_images run'),
        'the model requested the showcase item by the Service itemId it was asked to show',
      ).toMatchObject({ items: [{ itemId: seed.id }] });
      const showResults = showEvents.filter((event) => (
        event.type === 'TOOL_CALL_RESULT' && event.payload.toolCallId === showCallId
      ));
      expect(showResults, 'the show_wardrobe_images call records one result').toHaveLength(1);
      expect(toolResultErrorOf(showResults[0]), 'the show_wardrobe_images call succeeds').toBeUndefined();
      const showContent = showResults[0].payload.content;
      if (typeof showContent !== 'string') throw new AgentWireFailure('show_wardrobe_images carries no JSON result string');
      const shown = JSON.parse(showContent) as { images?: unknown };
      expect(shown.images, 'show_wardrobe_images returns the intended item/image/name descriptor').toEqual([
        { imageId: seedImage.imageId, itemId: seed.id, name: seedName },
      ]);
      const showActivities = imageActivitiesOf(showEvents, 'The show_wardrobe_images run');
      expect(showActivities, 'the show reply emits one refs-only anywear.image activity').toHaveLength(1);
      expect(showActivities[0].descriptors, 'the show activity carries the intended item association and caption name')
        .toEqual([{ imageId: seedImage.imageId, itemId: seed.id, name: seedName }]);

      let showFigureCaption: string | null = null;
      await expect.poll(async () => {
        const exchanges = await imageTraffic.exchanges();
        const messages = await renderedChatMessages(page);
        const evidence = renderedImageEvidence(messages, exchanges);
        const shownImage = evidence.find((image) => (
          image.role === 'assistant' && image.imageId === seedImage.imageId
        ));
        if (shownImage === undefined || !shownImage.loaded || shownImage.urlOwner !== seedImage.imageId
          || shownImage.caption !== seedName) return false;
        showFigureCaption = shownImage.caption;
        return true;
      }, {
        timeout: IMAGE_CHAT_UI_WAIT_MS,
        intervals: [250, 500, 1_000, 2_000],
      }).toBe(true);
      expect(showFigureCaption, 'the rendered show reply caption is the item name').toBe(seedName);
      const exchangesAfterShow = await imageTraffic.exchanges();
      const freshShowRequests = exchangesAfterShow.slice(exchangesBeforeShow.length).filter((exchange) => (
        exchange.imageIds.includes(seedImage.imageId)
      ));
      expect(freshShowRequests.length, 'the show reply issues a fresh POST /images/urls for the showcase image')
        .toBeGreaterThanOrEqual(1);
      const freshShowOk = freshShowRequests.find((exchange) => (
        exchange.status === 200 && imageUrlsAnswerOf(exchange.body, seedImage.imageId)?.status === 'ok'
      ));
      if (freshShowOk === undefined) throw new Error('no fresh POST /images/urls answer signed the showcase image');
      const freshAnswer = imageUrlsAnswerOf(freshShowOk.body, seedImage.imageId);
      const freshUrls = [freshAnswer?.urls?.display, freshAnswer?.urls?.original, freshAnswer?.urls?.thumb]
        .filter((url): url is string => typeof url === 'string' && url.length > 0);
      const shownRendered = renderedImageEvidence(
        await renderedChatMessages(page),
        exchangesAfterShow,
      ).find((image) => image.role === 'assistant' && image.imageId === seedImage.imageId);
      expect(shownRendered?.src, 'the rendered <img> uses a URL from the fresh signing response')
        .toBeTruthy();
      expect(freshUrls, 'the rendered <img> src is one of the fresh signed URLs, not a stale or substituted URL')
        .toContain(shownRendered?.src);

      // ---- Turn 4: another image-bearing turn (the current run at reload). ---------------------
      const finalSend = await sendAttachedImageTurn(
        page,
        agentOrigin,
        serviceUrl,
        serviceJson,
        headers,
        FINAL_IMAGE_PROMPT,
        'The final image-bearing turn the attempt sent',
      );
      const thirdChatImageId = finalSend.imageId;
      expect(new Set([firstChatImageId, secondChatImageId, thirdChatImageId]).size, 'every attachment is a distinct image record')
        .toBe(3);
      await expectLatestUserBubbleImage(page, imageTraffic, thirdChatImageId);
      const finalTurn = finalSend.turn;
      expectWellFormedAguiStream(finalTurn.stream, 'The final image-bearing protocol run');
      expect(
        finalTurn.stream.events.filter((event) => event.type === 'CUSTOM'),
        'the live SSE stream does not flush the journal-only user image CUSTOM record',
      ).toEqual([]);
      const finalIdentity = protocolIdentityOf(finalTurn.stream, 'The final image-bearing protocol run');
      expect(finalIdentity.threadId, 'the final image-bearing turn stays in the same conversation').toBe(threadId);
      const finalRunId = finalIdentity.durableRunId;
      expect([denyRunId, allowRunId, showRunId, finalRunId], 'four user turns create four distinct durable runs')
        .toHaveLength(new Set([denyRunId, allowRunId, showRunId, finalRunId]).size);
      const finalPage = await waitForAgentRunPage(page.request, serviceUrl, headers, finalRunId,
        (candidate) => candidate.terminal && candidate.events.length > 0
          && candidate.events[candidate.events.length - 1].kind === 'RUN_FINISHED', {
          timeout: AGENT_RUN_TERMINAL_WAIT_MS,
          description: 'The final image-bearing run must reach a terminal status with its finish committed',
        });
      const finalEventsAtAdmission = wireEventsOf(finalPage);
      expect(protocolRunsOf(finalRunId, finalEventsAtAdmission), 'the final image-bearing turn is one protocol run').toHaveLength(1);
      const finalCustom = journalUserImagePartsOf(finalEventsAtAdmission, 'The final image-bearing run');
      expect(finalCustom, 'the final run has one journal-only image-bearing user message').toHaveLength(1);
      expect(finalCustom[0], 'the journal user message carries the final chat attachment imageId')
        .toHaveLength(1);
      expect(finalCustom[0][0].imageId).toBe(thirdChatImageId);
      expectDurableUserImagePart(finalCustom[0][0], 'The final run journal user message');

      // ---- The conversation-wide history read across all four runs. ----------------------------
      const history = await readThreadHistory(page.request, serviceUrl, headers, threadId);
      expect(history.threadId).toBe(threadId);
      expect(new Set(history.entries.map((entry) => entry.runId)), 'the history read covers every run of the attempt')
        .toEqual(new Set([denyRunId, allowRunId, showRunId, finalRunId]));
      expect(historyImagesOf(history), 'the history images keep sender, run, order and item association across all turns')
        .toEqual([
          { runId: denyRunId, role: 'user', imageId: firstChatImageId, itemId: null, name: null },
          { runId: allowRunId, role: 'user', imageId: secondChatImageId, itemId: null, name: null },
          { runId: allowRunId, role: 'assistant', imageId: newWardrobeImageId, itemId: newItemId, name: addNameAtCreation },
          { runId: showRunId, role: 'assistant', imageId: seedImage.imageId, itemId: seed.id, name: seedName },
          { runId: finalRunId, role: 'user', imageId: thirdChatImageId, itemId: null, name: null },
        ]);
      const imageBearingHistoryIds = history.entries
        .filter((entry) => (
          userImagePartsOfMessage(entry.message, 'history image check').length > 0
          || historyActivityOf(entry) !== undefined
        ))
        .map((entry) => `${entry.runId}:${entry.message.id}`);
      expect(new Set(imageBearingHistoryIds).size, 'no conversation-history image entry is duplicated')
        .toBe(imageBearingHistoryIds.length);

      // ---- Reload: full conversation history, current run excluded and supplied once by journal. ----
      const beforeReload = traffic.requests.length;
      await reloadAndOpenStylist(page, IMAGE_CHAT_UI_WAIT_MS);
      await expect.poll(() => traffic.requests.slice(beforeReload).filter((request) => (
        request.method === 'GET' && request.path === `/chat/threads/${threadId}/messages`
      )).length, {
        timeout: IMAGE_CHAT_UI_WAIT_MS,
        intervals: [250, 500, 1_000],
      }).toBeGreaterThanOrEqual(1);
      await expect.poll(() => traffic.requests.slice(beforeReload).filter((request) => (
        request.method === 'GET' && request.path === `/chat/runs/${finalRunId}/events`
      )).length, {
        timeout: IMAGE_CHAT_UI_WAIT_MS,
        intervals: [250, 500, 1_000],
      }).toBeGreaterThanOrEqual(1);
      const rebuildReads = traffic.requests.slice(beforeReload).filter((request) => (
        request.method === 'GET' && request.path === `/chat/runs/${finalRunId}/events`
      ));
      expect(
        rebuildReads.map((request) => new URL(request.url).searchParams.get('after_seq')),
        'the reload rebuilds the current run from its journal at after_seq=0',
      ).toContain('0');

      const expectedLoaded = [
        { role: 'user', imageId: firstChatImageId, state: 'loaded', caption: null },
        { role: 'user', imageId: secondChatImageId, state: 'loaded', caption: null },
        {
          role: 'assistant',
          imageId: newWardrobeImageId,
          state: 'loaded',
          caption: addNameAtCreation === '' ? null : addNameAtCreation,
        },
        { role: 'assistant', imageId: seedImage.imageId, state: 'loaded', caption: seedName },
        { role: 'user', imageId: thirdChatImageId, state: 'loaded', caption: null },
      ];
      await expectRenderedImageStates(
        page,
        imageTraffic,
        expectedLoaded,
        'After reload all turns show every image once in sender order with association',
      );
      // The history read includes the current run's user image entry (proved above); the rendered
      // transcript still holds exactly one copy, and the journal at after_seq=0 supplies it.
      const renderedAfterReload = renderedImageEvidence(
        await renderedChatMessages(page),
        await imageTraffic.exchanges(),
      );
      expect(
        renderedAfterReload.filter((image) => image.role === 'user' && image.imageId === thirdChatImageId),
        'the current run\'s image is not duplicated by history plus journal',
      ).toHaveLength(1);

      // ---- Reconnect: the public journal page at the applied cursor replays nothing; from zero it
      // returns the settled run's same events once in order (no forced mid-stream disconnect). ----
      const reconnectAtCursor = await readAgentRunPage(page.request, serviceUrl, finalRunId, headers, finalPage.lastSeq);
      expect(reconnectAtCursor.events, 'a reconnect at the applied cursor replays no event').toEqual([]);
      expect(reconnectAtCursor.terminal, 'the final image-bearing run is settled at the reconnect cursor').toBe(true);
      const reconnectFromZero = await readAgentRunPage(page.request, serviceUrl, finalRunId, headers, 0);
      const reconnectEvents = wireEventsOf(reconnectFromZero);
      expect(
        reconnectEvents.map((event) => ({ seq: event.seq, type: event.type })),
        'a reconnect from after_seq=0 replays the final run\'s committed events once in order',
      ).toEqual(finalEventsAtAdmission.map((event) => ({ seq: event.seq, type: event.type })));
      expect(journalUserImagePartsOf(reconnectEvents, 'The reconnect read'), 'the reconnect read keeps exactly one image-bearing user message')
        .toHaveLength(1);
      expect(journalUserImagePartsOf(reconnectEvents, 'The reconnect read')[0][0].imageId).toBe(thirdChatImageId);

      // ---- Unavailable: delete the showcase item, reload, and observe the explicit placeholder. ----
      const archiveSeed = await page.request.post(`${serviceUrl}/wardrobe/items/${seed.id}/archive`, {
        headers,
        data: {},
      });
      expect(archiveSeed.status(), 'the attempt\'s own showcase item can be archived before deletion').toBe(200);
      const deleteSeed = await page.request.delete(`${serviceUrl}/wardrobe/items/${seed.id}`, { headers });
      expect(deleteSeed.status(), 'the attempt\'s own showcase item can be deleted').toBe(200);
      const seedReadBack = await page.request.get(`${serviceUrl}/wardrobe/items/${seed.id}`, { headers });
      expect(seedReadBack.status(), 'the deleted showcase item reads back absent').toBe(404);
      const missingAnswer = imageUrlsAnswerOf(
        await postImageUrls(page, serviceUrl, headers, [seedImage.imageId]),
        seedImage.imageId,
      );
      expect(missingAnswer?.status, 'POST /images/urls reports the deleted image as unavailable').toBe('unavailable');
      expect(missingAnswer?.urls, 'an unavailable image answer carries no signed urls member').toBeUndefined();

      const exchangesBeforeUnavailableReload = (await imageTraffic.exchanges()).length;
      const beforeUnavailableReload = traffic.requests.length;
      await reloadAndOpenStylist(page, IMAGE_CHAT_UI_WAIT_MS);
      await expect.poll(() => traffic.requests.slice(beforeUnavailableReload).filter((request) => (
        request.method === 'GET' && request.path === `/chat/threads/${threadId}/messages`
      )).length, {
        timeout: IMAGE_CHAT_UI_WAIT_MS,
        intervals: [250, 500, 1_000],
      }).toBeGreaterThanOrEqual(1);
      await expect.poll(async () => {
        const exchanges = await imageTraffic.exchanges();
        const afterReloadExchanges = exchanges.slice(exchangesBeforeUnavailableReload);
        return afterReloadExchanges.some((exchange) => (
          exchange.status === 200
          && exchange.imageIds.includes(seedImage.imageId)
          && imageUrlsAnswerOf(exchange.body, seedImage.imageId)?.status === 'unavailable'
        ));
      }, {
        timeout: IMAGE_CHAT_UI_WAIT_MS,
        intervals: [250, 500, 1_000, 2_000],
      }).toBe(true);

      const expectedWithUnavailable = [
        { role: 'user', imageId: firstChatImageId, state: 'loaded', caption: null },
        { role: 'user', imageId: secondChatImageId, state: 'loaded', caption: null },
        {
          role: 'assistant',
          imageId: newWardrobeImageId,
          state: 'loaded',
          caption: addNameAtCreation === '' ? null : addNameAtCreation,
        },
        { role: 'assistant', imageId: seedImage.imageId, state: 'unavailable', caption: seedName },
        { role: 'user', imageId: thirdChatImageId, state: 'loaded', caption: null },
      ];
      await expectRenderedImageStates(
        page,
        imageTraffic,
        expectedWithUnavailable,
        'After deleting the showcased item the same position renders an explicit unavailable placeholder with Retry',
      );
      const messagesAfterDelete = await renderedChatMessages(page);
      const unavailableMessages = messagesAfterDelete.filter((message) => message.figures.some((figure) => (
        figure.imageId === seedImage.imageId && figure.unavailable
      )));
      expect(unavailableMessages, 'the unavailable placeholder belongs to one assistant message').toHaveLength(1);
      expect(unavailableMessages[0].role, 'the unavailable placeholder is inside the Agent reply, not the user bubble').toBe('assistant');
      expect(unavailableMessages[0].text, 'the assistant message keeps its surviving text around the placeholder')
        .toContain('Image unavailable');
      const unavailableSlot = page.locator('[data-slot="anywear-image-unavailable"]').filter({ hasText: 'Image unavailable' });
      await expect(unavailableSlot, 'exactly one explicit Image unavailable placeholder is visible').toHaveCount(1, {
        timeout: IMAGE_CHAT_UI_WAIT_MS,
      });
      await expect(unavailableSlot).toBeVisible();
      const retryButton = unavailableSlot.getByRole('button', { name: 'Retry', exact: true });
      await expect(retryButton, 'the unavailable placeholder carries a visible Retry control').toBeVisible();
      await expect(retryButton).toBeEnabled();
      await expect(
        page.locator('[data-slot="anywear-image-activity"] img[src=""]'),
        'the unavailable state is an explicit placeholder, not a blank or broken <img>',
      ).toHaveCount(0);

      const retryResponse = page.waitForResponse((response) => {
        const request = response.request();
        if (request.method() !== 'POST') return false;
        const url = new URL(response.url());
        if (url.origin !== serviceOrigin || url.pathname !== '/images/urls') return false;
        try {
          const body = request.postDataJSON() as { imageIds?: unknown };
          return Array.isArray(body.imageIds) && body.imageIds.includes(seedImage.imageId);
        } catch {
          return false;
        }
      }, { timeout: IMAGE_CHAT_UI_WAIT_MS });
      const exchangesBeforeRetry = (await imageTraffic.exchanges()).length;
      await retryButton.click();
      const retryAnswer = await retryResponse;
      expect(retryAnswer.status(), 'Retry asks the Service to sign the missing image again').toBe(200);
      const retriedBody: unknown = await retryAnswer.json();
      expect(imageUrlsAnswerOf(retriedBody, seedImage.imageId)?.status, 'the retried signing still reports unavailable')
        .toBe('unavailable');
      await expect(unavailableSlot, 'after Retry the explicit unavailable placeholder remains').toBeVisible();
      await expect(retryButton).toBeVisible();
      const afterRetryExchanges = await imageTraffic.exchanges();
      const afterRetry = afterRetryExchanges.slice(exchangesBeforeRetry);
      let retryObserved = false;
      for (let index = afterRetry.length - 1; index >= 0; index -= 1) {
        const exchange = afterRetry[index];
        if (exchange.imageIds.includes(seedImage.imageId)
          && imageUrlsAnswerOf(exchange.body, seedImage.imageId)?.status === 'unavailable') {
          retryObserved = true;
          break;
        }
      }
      expect(retryObserved, 'the Retry action issued another browser POST /images/urls for the missing image').toBe(true);
      await expectRenderedImageStates(
        page,
        imageTraffic,
        expectedWithUnavailable,
        'Retry leaves the surrounding images and the unavailable placeholder in place',
      );
      expect(
        (await readThreadHistory(page.request, serviceUrl, headers, threadId)).entries
          .some((entry) => userImagePartsOfMessage(entry.message, 'post-delete history').some((part) => part.imageId === thirdChatImageId)),
        'the history read still retains the final user image after the unrelated showcase deletion',
      ).toBe(true);

      // The product assertion stands on its own; DirectTeardown and the account deletion run
      // separately in afterEach.
      productResult = 'passed';
    } finally {
      traffic.stop();
      imageTraffic.stop();
    }
  });
});

// ---------------------------------------------------------------------------------------------
// Delegated reply: one root reply, one task card, root-owned images (#509).
//
// The model-owned choices are named in each prompt; every assertion then reads the Agent's
// published AG-UI journal (wire identity, attribution and order), the official assistant-ui
// DOM the summoned Stylist layer renders (top-level reply count, task card, transcript,
// root images, newest-only Retry and the absence of arbitrary branch/refresh controls), and the
// conversation-wide canonical history read. Nothing here asserts the deferred Decision-A
// facts: no historical reasoning full text, no complete child trace and no timing after a
// history rebuild. Reloads happen on the Workbench and re-summon the layer, as the target
// keeps open/closed state in memory only.
// ---------------------------------------------------------------------------------------------

const DELEGATED_SHOW_PROMPT = 'Show me my clothes. Please ask the wardrobe scout what is in my wardrobe, then use show_wardrobe_images to show me pictures of my items.';
const DELEGATED_PLAIN_FOLLOW_UP = 'Thanks. Reply with one short sentence and do not call any tools.';
const DELEGATED_TAIL_PROMPT = 'One more ordinary sentence, please. Do not call any tools.';
const DELEGATED_TIMEOUT_MS = 1_800_000;
const DELEGATED_CANCEL_TIMEOUT_MS = 1_500_000;
const DELEGATED_UI_WAIT_MS = 120_000;

/** The browser-response predicate for the durable Stop command (`POST /chat/runs/{id}/cancel`). */
function delegatedCancelResponse(agentOrigin: string) {
  return (response: Response): boolean => {
    const request = response.request();
    if (request.method() !== 'POST') return false;
    const url = new URL(response.url());
    return url.origin === agentOrigin && /^\/chat\/runs\/[^/]+\/cancel$/.test(url.pathname);
  };
}

interface StopStreamObserverRecord {
  readonly id: number;
  readonly path: string;
  readonly text: string;
  readonly complete: boolean;
  readonly error: string | null;
}

/**
 * Passive test-only fetch observer installed before application modules load.
 *
 * It records each POST /chat at request dispatch, then clones the eventual accepted
 * response, drains the clone concurrently and incrementally appends its SSE text. The
 * application receives the untouched original response and its consumption/cancellation is
 * never awaited on this branch. A clone/read rejection is captured and never unhandled.
 */
function stopStreamObserverInit(agentOrigin: string): void {
  const holder = window as unknown as {
    __anywearE2EStopStreamObserver?: {
      records: Array<{
        id: number;
        path: string;
        text: string;
        complete: boolean;
        error: string | null;
      }>;
    };
    fetch: typeof fetch;
  };
  if (holder.__anywearE2EStopStreamObserver !== undefined) return;
  const records: Array<{
    id: number;
    path: string;
    text: string;
    complete: boolean;
    error: string | null;
  }> = [];
  holder.__anywearE2EStopStreamObserver = { records };
  const originalFetch = holder.fetch.bind(window);
  holder.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    let dispatched: (typeof records)[number] | undefined;
    try {
      const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const url = new URL(rawUrl, window.location.href);
      const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
      if (method === 'POST' && url.origin === agentOrigin && url.pathname === '/chat') {
        dispatched = { id: records.length + 1, path: url.pathname, text: '', complete: false, error: null };
        records.push(dispatched);
      }
    } catch {
      // Observation never changes the calling application's fetch.
    }
    let response: Awaited<ReturnType<typeof originalFetch>>;
    try {
      response = await originalFetch(input, init);
    } catch (error) {
      if (dispatched !== undefined) {
        dispatched.error = error instanceof Error ? error.message : String(error);
        dispatched.complete = true;
      }
      throw error;
    }
    if (dispatched === undefined) return response;
    const record = dispatched;
    if (!response.ok) {
      record.error = `HTTP ${response.status}`;
      record.complete = true;
      return response;
    }
    try {
      const copy = response.clone();
      const reader = copy.body?.getReader();
      if (reader === undefined) {
        record.error = 'the observer response clone has no readable body';
        record.complete = true;
      } else {
        void (async () => {
          const decoder = new TextDecoder();
          try {
            for (;;) {
              const chunk = await reader.read();
              if (chunk.done) break;
              if (chunk.value !== undefined) record.text += decoder.decode(chunk.value, { stream: true });
            }
            record.text += decoder.decode();
          } catch (error) {
            record.error = error instanceof Error ? error.message : String(error);
          } finally {
            record.complete = true;
            try {
              reader.releaseLock();
            } catch {
              // The observer reader is already closed or cancelled.
            }
          }
        })();
      }
    } catch (error) {
      record.error = error instanceof Error ? error.message : String(error);
      record.complete = true;
    }
    return response;
  }) as typeof fetch;
}

async function installStopStreamObserver(page: Page, agentOrigin: string): Promise<void> {
  await page.addInitScript(stopStreamObserverInit, agentOrigin);
}

async function stopStreamObserverRecords(page: Page): Promise<readonly StopStreamObserverRecord[]> {
  return await page.evaluate(() => {
    const holder = window as unknown as {
      __anywearE2EStopStreamObserver?: {
        records: Array<{
          id: number;
          path: string;
          text: string;
          complete: boolean;
          error: string | null;
        }>;
      };
    };
    const state = holder.__anywearE2EStopStreamObserver;
    if (state === undefined) throw new Error('the passive POST /chat stream observer is not installed');
    return state.records;
  });
}

async function stopStreamRecordCount(page: Page): Promise<number> {
  return (await stopStreamObserverRecords(page)).length;
}

/** Await the single fresh observed POST /chat record and parse RUN_STARTED incrementally. */
async function waitForObservedStopStreamRunId(
  page: Page,
  baseline: number,
  description: string,
): Promise<string> {
  let observed = 'no new POST /chat record';
  let candidateRunId: string | undefined;
  let parseError: unknown;
  try {
    await expect.poll(async () => {
      const fresh = (await stopStreamObserverRecords(page)).slice(baseline);
      if (fresh.length === 0) {
        observed = 'no new POST /chat record was observed';
        return 'pending';
      }
      if (fresh.length > 1) {
        observed = `${fresh.length} new POST /chat records were observed`;
        return 'ambiguous';
      }
      const record = fresh[0];
      try {
        const parsed = durableRunIdFromPartialStream(record.text);
        if (parsed !== undefined) {
          candidateRunId = parsed;
          observed = 'RUN_STARTED durable id captured';
          return 'captured';
        }
      } catch (error) {
        parseError = error;
        observed = errorMessageOf(error);
        return 'invalid';
      }
      if (record.error !== null) {
        observed = `observer stream failed before RUN_STARTED was complete: ${record.error}`;
        return 'failed';
      }
      observed = 'the new POST /chat record is present but RUN_STARTED has not arrived';
      return 'pending';
    }, {
      timeout: DELEGATED_UI_WAIT_MS,
      intervals: [50, 100, 250, 500, 1_000],
    }).not.toBe('pending');
  } catch (error) {
    throw new StopLifecycleContractViolation(
      `${description}: the passive stream observer did not capture RUN_STARTED's durable candidate id `
      + `within ${DELEGATED_UI_WAIT_MS} ms (${observed})`,
      { cause: error },
    );
  }
  if (candidateRunId === undefined) {
    if (parseError !== undefined) {
      throw new StopLifecycleContractViolation(`${description}: observed RUN_STARTED is invalid (${observed})`, {
        cause: parseError,
      });
    }
    throw new StopLifecycleContractViolation(
      `${description}: no durable candidate id could be captured from the accepted stream (${observed})`,
    );
  }
  return candidateRunId;
}

function isPostCancelRequest(request: AgentRequest): boolean {
  return request.method === 'POST' && /^\/chat\/runs\/[^/]+\/cancel$/.test(request.path);
}

/** Strict positive proof for a fully settled accepted stream, via its real journal read. */
async function proveStopCompletionStream(
  page: Page,
  serviceUrl: string,
  headers: Record<string, string>,
  body: string,
  description: string,
): Promise<StopCompletedStreamProof> {
  try {
    const stream = chatStreamOf(body);
    expectWellFormedAguiStream(stream, description);
    const identity = protocolIdentityOf(stream, description);
    const journal = await readAgentRunPage(page.request, serviceUrl, identity.durableRunId, headers, 0);
    const events = wireEventsOf(journal);
    const decision = classifyPreStopTerminalSuccess({
      runId: journal.runId,
      status: journal.status,
      terminal: journal.terminal,
      lastSeq: journal.lastSeq,
      events,
    }, identity.durableRunId, description);
    if (decision.kind !== 'terminal-success') {
      throw new StopLifecycleContractViolation(`${description}: completion proof did not classify as terminal success`);
    }
    const terminator = stream.events[stream.events.length - 1];
    expect(outcomeTypeOf(terminator), `${description}: the settled stream ends with the successful outcome`)
      .toBe('success');
    expect(statusOfTerminator(terminator), `${description}: the stream and journal advertise the same successful status`)
      .toBe(decision.status);
    return { candidateRunId: identity.durableRunId, decision };
  } catch (error) {
    if (error instanceof StopLifecycleContractViolation || error instanceof StopCancelContractViolation) throw error;
    throw new StopLifecycleContractViolation(
      `${description}: the accepted stream did not prove strict terminal success: ${errorMessageOf(error)}`,
      { cause: error },
    );
  }
}

/** Nonblocking evidence from the official Stop role control. */
async function stopControlObservationOf(stopControl: Locator): Promise<StopControlObservation> {
  let count: number;
  try {
    count = await stopControl.count();
  } catch {
    return { count: 0, visible: false, enabled: false };
  }
  if (count !== 1) return { count, visible: false, enabled: false };
  try {
    const visible = await stopControl.isVisible();
    const enabled = visible && await stopControl.isEnabled();
    return { count, visible, enabled };
  } catch {
    // The role node can be removed between count and visibility reads; the next poll re-reads it.
    return { count: 0, visible: false, enabled: false };
  }
}

/**
 * Browser wrapper for the Playwright-free race coordinator: injects Playwright observations,
 * the official click, real cancel response wait, passive stream identity and traffic reader.
 */
async function raceOfficialStopAttempt(
  page: Page,
  agentOrigin: string,
  serviceUrl: string,
  headers: Record<string, string>,
  stopControl: Locator,
  streamBody: Promise<string>,
  traffic: AgentTraffic,
  observedStreamBaseline: number,
  description: string,
): Promise<StopAttemptRaceOutcome> {
  let streamSettlement: StopObservedStreamState = { state: 'pending' };
  const streamSettled = new Promise<void>((resolve) => {
    void streamBody.then(
      (body) => {
        streamSettlement = { state: 'fulfilled', body };
        resolve();
      },
      (error: unknown) => {
        streamSettlement = { state: 'rejected', error };
        resolve();
      },
    );
  });
  const currentStream = (): StopObservedStreamState => streamSettlement;

  const lastRace: { control: StopControlObservation; decision: StopRaceDecision } = {
    control: { count: 0, visible: false, enabled: false },
    decision: 'await-stop',
  };
  const currentRace = (): { control: StopControlObservation; decision: StopRaceDecision } => lastRace;
  const requestBaseline = traffic.requests.length;
  return await raceStopAttempt({
    description,
    observeUntilAction: async () => {
      try {
        await expect.poll(async () => {
          lastRace.control = await stopControlObservationOf(stopControl);
          lastRace.decision = stopRaceDecision(currentStream().state !== 'pending', lastRace.control);
          return lastRace.decision;
        }, {
          timeout: DELEGATED_UI_WAIT_MS,
          intervals: [50, 100, 250, 500, 1_000],
        }).not.toBe('await-stop');
      } catch {
        // Returning the last observation lets the pure coordinator fail by name.
      }
      const { decision, control } = currentRace();
      return { decision, control };
    },
    click: async () => {
      await stopControl.click();
    },
    waitForCancelResponse: async () => {
      const response = await page.waitForResponse(delegatedCancelResponse(agentOrigin));
      let body: unknown;
      try {
        body = await response.json() as unknown;
      } catch {
        body = undefined;
      }
      return { status: response.status(), url: response.url(), body };
    },
    streamState: () => currentStream(),
    waitForStreamSettled: () => streamSettled,
    waitForStreamRunId: () => waitForObservedStopStreamRunId(page, observedStreamBaseline, description),
    readCancelRequests: () => traffic.requests.slice(requestBaseline).filter(isPostCancelRequest),
    proveCompletedStream: (body) => proveStopCompletionStream(
      page,
      serviceUrl,
      headers,
      body,
      `${description}: the accepted stream that completed before Stop took effect`,
    ),
  });
}

/**
 * What the official surface still renders after a Stop settled (#547): the official
 * `Stop generating` control, the one-slot pending assistant reply overlay and the
 * `"The reply failed."` danger banner. The classifiers decide from these counts alone.
 */
async function stopCancelControlEvidenceOf(page: Page): Promise<StopCancelControlEvidence> {
  return {
    stopControlCount: await page.getByRole('button', { name: 'Stop generating', exact: true }).count(),
    pendingOverlayCount: await page.locator(PENDING_ASSISTANT_REPLY_SLOT).count(),
    errorBannerCount: await page.getByText('The reply failed.', { exact: true }).count(),
  };
}

/**
 * Wait for the Stop attempt's terminal reconciliation to clear the official Stop control,
 * the pending overlay and any failure banner. No sleep: each poll reads the official DOM.
 */
async function waitForStopCancelControlsSettled(
  page: Page,
  description: string,
  timeout = AGENT_CARD_WAIT_MS,
): Promise<void> {
  await expect.poll(async () => stopCancelControlViolations(await stopCancelControlEvidenceOf(page)), {
    timeout,
    intervals: [250, 500, 1_000],
  }).toEqual([]);
  expect(stopCancelControlViolations(await stopCancelControlEvidenceOf(page)), description).toEqual([]);
}

/** Whether two normalized rendered texts carry the same root reply content. */
function normalizedRenderedText(value: string): string {
  return value
    .replace(/\u00a0/g, ' ')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n+/g, ' ')
    .trim();
}

/** The text of every canonical user occurrence in history order (Option B). */
function historyUserTexts(history: {
  readonly entries: readonly { readonly message: Record<string, unknown> }[];
}): string[] {
  const texts: string[] = [];
  for (const entry of history.entries) {
    if (entry.message.role !== 'user') continue;
    const content = entry.message.content;
    if (typeof content === 'string') {
      texts.push(content);
      continue;
    }
    if (!Array.isArray(content)) continue;
    texts.push(content
      .filter((part): part is { readonly type: 'text'; readonly text: string } => (
        recordOf(part) && part.type === 'text' && typeof part.text === 'string'
      ))
      .map((part) => part.text)
      .join(''));
  }
  return texts;
}

/**
 * Assert the settled Thread renders the expected user/assistant sequence exactly once.
 *
 * `renderedChatMessages` reads the official message roots in DOM order. User bubbles must carry
 * the exact prompt text. Assistant roots must carry their committed root reply in root-owned
 * `.aui-md` prose: raw whole-root `textContent` also interleaves task, reasoning, tool and image
 * chrome, so it cannot be compared with the contiguous reply. `rootProse` uses the same shared
 * chrome boundary as `renderedRootReplies`. This is the Option B reload proof for the deployed
 * Client: a text-only prompt cannot disappear just because its server occurrence is not a
 * `CUSTOM` journal row.
 */
async function expectRenderedTranscript(
  page: Page,
  expected: readonly { readonly role: 'user' | 'assistant'; readonly text: string }[],
  description: string,
): Promise<void> {
  await expect.poll(async () => (await renderedChatMessages(page)).map((message) => message.role), {
    timeout: AGENT_CARD_WAIT_MS,
    intervals: [250, 500, 1_000],
  }).toEqual(expected.map((message) => message.role));
  const rendered = await renderedChatMessages(page);
  expect(rendered, `${description}: renders every expected message exactly once`).toHaveLength(expected.length);
  for (const [index, message] of expected.entries()) {
    const actual = message.role === 'user'
      ? normalizedRenderedText(rendered[index].text)
      : rendered[index].rootProse;
    const wanted = normalizedRenderedText(message.text);
    if (message.role === 'user') {
      expect(actual, `${description}: user message ${index} is the exact prompt`).toBe(wanted);
    } else {
      expect(actual, `${description}: assistant message ${index} carries its committed root reply`).toContain(wanted);
    }
  }
}

/**
 * A text needle long enough to identify child-authored output in an export or a transcript.
 * Short fragments are common English and would make a negative assertion prove nothing.
 */
function delegatedChildNeedles(rendered: readonly string[]): string[] {
  const needles: string[] = [];
  for (const text of rendered) {
    const words = normalizedRenderedText(text).split(' ').filter((word) => word.length > 0);
    const needle = words.slice(0, 12).join(' ');
    if (needle.length >= 12) needles.push(needle);
  }
  return needles;
}

test.describe('Delegated wardrobe reply stays one root reply with a task card across live, reload and next turns @regression @full-stack', () => {
  // The attempt drives real model calls and a paid auto-tagging task: never retry automatically.
  test.describe.configure({ retries: 0 });
  useAgentChatAttempt();

  test('keeps one delegated root reply, task card and root images across live, reload and next turns', async ({ page }) => {
    test.setTimeout(DELEGATED_TIMEOUT_MS);

    const serviceUrl = requireEnvironment('E2E_SERVICE_URL');
    const serviceOrigin = serviceOriginOf(serviceUrl);
    const serviceJson = serviceJsonFor(serviceUrl);
    const agentOrigin = agentOriginOf(serviceUrl);
    const headers = serviceHeaders(authorization);

    const seed = await uploadTaggedGarment(page, serviceUrl, serviceJson, headers);
    captured.push({ kind: 'wardrobe_item', id: seed.id });
    const item = await waitForWardrobeItemReady(page, serviceUrl, headers, seed.id, 'The delegated reply wardrobe item');
    const primary = primaryImageOf(item, 'The delegated reply wardrobe item');
    // Service WearableItemSchema.name is nullable and auto-tagging stores `name || null` while
    // still reaching ready. The Agent encodes a non-string name as '' and the Client renderer
    // omits the figcaption for '' (and trims any other caption). Treat a trimmed non-empty name
    // as the named case and accept null/blank names as legitimate ready items.
    const itemImageName = wardrobeImageName(item.name);
    const itemCaption = wardrobeImageCaption(item.name);

    await openStylist(page);
    const traffic = recordAgentTraffic(page, agentOrigin);
    const imageTraffic = recordImageUrlsTraffic(page, serviceOrigin);
    try {
      await observeTaskCardStates(page);

      // ---- Live delegated turn: one task call, one child, one transport-only result. ----------
      const firstTurn = await chatTurnFrom(
        page,
        agentOrigin,
        serviceUrl,
        headers,
        async () => {
          await messageInput(page).fill(DELEGATED_SHOW_PROMPT);
          assertE2EExecution();
          await sendMessage(page).click();
        },
        'The delegated show-me-my-clothes turn the attempt sent',
      );
      expect(firstTurn.status, 'the delegated turn must be accepted as a stream').toBe(200);
      expectWellFormedAguiStream(firstTurn.stream, 'The delegated protocol run');
      const firstIdentity = protocolIdentityOf(firstTurn.stream, 'The delegated protocol run');
      const threadId = firstIdentity.threadId;
      const firstRunId = firstIdentity.durableRunId;
      const firstPage = await waitForAgentRunPage(
        page.request,
        serviceUrl,
        headers,
        firstRunId,
        (candidate) => candidate.terminal && candidate.events.length > 0
          && candidate.events[candidate.events.length - 1].kind === 'RUN_FINISHED',
        {
          timeout: AGENT_RUN_TERMINAL_WAIT_MS,
          description: 'The delegated turn must reach its terminal status with its finish committed',
        },
      );
      const firstEvents = wireEventsOf(firstPage);
      const firstRuns = protocolRunsOf(firstRunId, firstEvents);
      expect(firstRuns, 'the delegated turn is one protocol run').toHaveLength(1);
      expect(firstRuns[0].terminator.type).toBe('RUN_FINISHED');
      expect(outcomeTypeOf(firstRuns[0].terminator), 'the delegated reply closes with a success outcome').toBe('success');
      expect(firstEvents.filter((event) => event.type === 'RUN_ERROR'), 'the delegated reply carries no error').toEqual([]);

      const delegated = expectCompletedDelegatedWire(firstEvents, 'The delegated protocol run');
      const shown = expectRootWardrobeImages(firstEvents, 'The delegated protocol run', {
        itemId: item.id,
        imageId: primary.imageId,
        name: itemImageName,
      });
      expect(shown.images, 'the show result carries an item association for the root image').toContainEqual({
        imageId: primary.imageId,
        itemId: item.id,
        name: itemImageName,
      });
      const expectedRootText = delegatedRootReplyText(firstEvents);
      expect(expectedRootText.length, 'the delegated reply has root-authored text').toBeGreaterThan(0);
      const childRendered = delegated.childTexts.map((text) => text.rendered).filter((text) => text.length > 0);
      expect(childRendered.length, 'the child exposed its own text for the scoping proof').toBeGreaterThan(0);
      const needles = delegatedChildNeedles(childRendered);
      for (const needle of needles) {
        expect(expectedRootText, 'the root reply text must not contain child-attributed text').not.toContain(needle);
      }

      // The live thread paints one top-level reply; the task card is collapsed and completed.
      await expect.poll(async () => {
        const replies = await renderedRootReplies(page);
        return replies.length === 1
          && replies[0].tasks.length === 1
          && replies[0].tasks[0].state === 'done'
          && replies[0].copyButtons === 1
          && replies[0].refreshButtons === 0
          && replies[0].retryButtons === 1
          && replies[0].moreButtons === 0;
      }, { timeout: DELEGATED_UI_WAIT_MS, intervals: [250, 500, 1_000] }).toBe(true);
      const liveReplies = await renderedRootReplies(page);
      expect(liveReplies, 'the delegated turn renders exactly one top-level assistant reply').toHaveLength(1);
      const live = liveReplies[0];
      expect(live.text, 'the one reply is the root-authored text, never the child answer').toBe(expectedRootText);
      expect(live.copyButtons, 'the root reply has exactly one Copy control').toBe(1);
      expect(live.refreshButtons, 'the single-branch layer exposes no arbitrary-reply Refresh control').toBe(0);
      expect(live.retryButtons, 'the newest committed reply owns exactly one Retry control').toBe(1);
      expect(live.moreButtons, 'the summoned layer exposes no Export More menu').toBe(0);
      await expectSingleBranchReplyControls(page, 'The live delegated reply');
      await expectNewestRetryOnly(page, 'The live delegated reply');
      expect(live.tasks, 'the one root reply owns the single delegated task card').toHaveLength(1);
      expect(live.imageIds, 'the root wardrobe image belongs to the one root reply').toEqual([primary.imageId]);
      expect(live.figures[0]?.caption, 'the root image keeps its item name caption').toBe(itemCaption);
      const liveFigure = await expectRootFigureLoaded(
        page,
        0,
        0,
        'The live delegated root wardrobe image',
      );
      expect(liveFigure.imageId, 'the live root image keeps the wardrobe image id').toBe(primary.imageId);
      expect(liveFigure.caption, 'the live root image keeps its item name caption once loaded').toBe(itemCaption);
      const liveTaskToken = live.order.indexOf('task');
      expect(liveTaskToken, 'the task card is an ordered root content part').toBeGreaterThanOrEqual(0);
      expect(live.order.indexOf('image'), 'the root image activity follows the task card in the one reply')
        .toBeGreaterThan(liveTaskToken);
      expect(live.order.lastIndexOf('text'), 'the root final text stays after the task card in the one reply')
        .toBeGreaterThan(liveTaskToken);
      expect(live.order.indexOf('image'), 'the root image activity precedes the root final text in the one reply')
        .toBeLessThan(live.order.lastIndexOf('text'));

      const liveTask = live.tasks[0];
      expect(liveTask.state, 'the completed task card is in its Done state').toBe('done');
      expect(liveTask.cardText, 'the task card names the work in user terms').toContain(DELEGATED_CARD_LABEL);
      expect(liveTask.cardText, 'the task card shows the Done state text').toContain('Done');
      expect(liveTask.statusTexts, 'the card announces its state and work name to assistive technology')
        .toContain(`Done: ${DELEGATED_CARD_LABEL}`);
      expect(liveTask.expanded, 'the task card starts collapsed').toBe('false');
      expect(liveTask.allButtons, 'no child Copy or Refresh control exists inside the task card')
        .not.toContain('Copy');
      expect(liveTask.allButtons, 'no child Copy, Refresh or Retry control exists inside the task card')
        .not.toContain('Refresh');
      expect(liveTask.allButtons, 'no child Copy, Refresh or Retry control exists inside the task card')
        .not.toContain('Retry');
      expect(liveTask.actionButtons, 'a completed non-gated task card has no approval actions').toEqual([]);

      // The state is conveyed by text and an icon; the icon is hidden from the accessible name.
      const taskContainer = delegatedTaskCards(page).first();
      const stateIcon = taskContainer.locator('[data-slot="task-card"] > button svg[aria-hidden="true"]');
      expect(await stateIcon.count(), 'the task card state carries an aria-hidden icon beside its text')
        .toBeGreaterThanOrEqual(1);
      await expect(taskContainer.getByRole('status'), 'the accessible state text names the state and work')
        .toHaveText(`Done: ${DELEGATED_CARD_LABEL}`);

      // The live elapsed value, when the timing facts exist, freezes once the card is done.
      if (liveTask.elapsed !== null) {
        const frozenElapsed = liveTask.elapsed;
        await page.waitForTimeout(1_200);
        expect((await renderedRootReplies(page))[0].tasks[0].elapsed, 'a completed card freezes its live elapsed time')
          .toBe(frozenElapsed);
      }

      // A "Working" state was actually painted before the completion.
      const observedLive = await observedTaskCardStates(page);
      expect(observedLive.some((entry) => entry.state === 'working'), 'the live card showed its Working state')
        .toBe(true);

      // ---- Expanded live trace: child text, tools and reasoning stay inside the card. ---------
      const header = delegatedTaskCardHeader(page);
      await expect(header).toHaveAttribute('aria-expanded', 'false');
      await header.click();
      await expect(header).toHaveAttribute('aria-expanded', 'true');
      await expect.poll(async () => (await renderedRootReplies(page))[0].tasks[0].transcriptMessages, {
        timeout: DELEGATED_UI_WAIT_MS,
        intervals: [250, 500, 1_000],
      }).toBeGreaterThan(0);
      const expanded = (await renderedRootReplies(page))[0];
      expect(expanded.text, 'expanding the card never adds child text to the root reply').toBe(expectedRootText);
      const expandedTask = expanded.tasks[0];
      for (const child of delegated.childTexts) {
        if (child.rendered.length < 12) continue;
        expect(expandedTask.transcriptText, 'the child answer appears inside the expanded task transcript')
          .toContain(child.rendered);
        expect(expandedTask.transcriptText.split(child.rendered).length - 1,
          'the child answer appears once inside the task transcript (no separate result paragraph)').toBe(1);
      }
      expect(expandedTask.toolLabels.join(' '), 'the child tool call renders inside the task transcript')
        .toContain('query_wardrobe');
      expect(expandedTask.toolLabels.join(' '), 'the root image tool does not render inside the task transcript')
        .not.toContain('show_wardrobe_images');

      // Child reasoning, when the live run exposes it, is a disclosure inside the card only.
      if (delegated.childReasoningTexts.length > 0) {
        const reasoningTriggers = delegatedTaskCard(page).locator('[data-slot="reasoning-trigger"]');
        const triggerCount = await reasoningTriggers.count();
        for (let index = 0; index < triggerCount; index += 1) {
          const trigger = reasoningTriggers.nth(index);
          if ((await trigger.getAttribute('aria-expanded')) !== 'true') await trigger.click();
        }
        const needle = normalizedRenderedText(delegated.childReasoningTexts[0]).slice(0, 60);
        if (needle.length >= 12) {
          const withReasoning = (await renderedRootReplies(page))[0];
          expect(withReasoning.tasks[0].reasoningTexts.some((text) => text.includes(needle)),
            'child reasoning is rendered inside the task card disclosure').toBe(true);
          for (const rootReasoning of withReasoning.rootReasoningTexts) {
            expect(rootReasoning, 'child reasoning is never rendered as the root reply\'s reasoning')
              .not.toContain(needle);
          }
        }
      }

      // ---- Canonical history of the delegated turn. -------------------------------------------
      const historyOfRun = async () => await readThreadHistory(page.request, serviceUrl, headers, threadId);
      const firstHistory = await historyOfRun();
      expect(historyReplyText(firstHistory, firstRunId), 'canonical history carries the same root reply text')
        .toBe(expectedRootText);
      const historyImages = historyDescriptorsOf(firstHistory, firstRunId, (entry) => historyActivityOf(entry));
      expect(historyImages, 'canonical history carries the root show image once with its item association').toEqual([
        { imageId: primary.imageId, name: itemImageName, itemId: item.id },
      ]);
      expect(
        firstHistory.entries.filter((entry) => entry.runId === firstRunId && entry.message.role === 'assistant')
          .every((entry) => !JSON.stringify(entry.message).includes(delegated.childRunId)),
        'no canonical history assistant row is attributed to the child run',
      ).toBe(true);

      // ---- Reload of the completed run: same one reply, root text, images and task status. ----
      const beforeFirstReload = traffic.requests.length;
      await reloadAndOpenStylist(page, DELEGATED_UI_WAIT_MS);
      await expect.poll(() => traffic.requests.slice(beforeFirstReload).some((request) => (
        request.method === 'GET' && request.path === `/chat/threads/${threadId}/messages`
      )), { timeout: DELEGATED_UI_WAIT_MS, intervals: [250, 500, 1_000] }).toBe(true);
      await expect.poll(async () => {
        const replies = await renderedRootReplies(page);
        return replies.length === 1 && replies[0].text === expectedRootText;
      }, { timeout: DELEGATED_UI_WAIT_MS, intervals: [250, 500, 1_000] }).toBe(true);
      const reloadedReplies = await renderedRootReplies(page);
      expect(reloadedReplies, 'reload rebuilds the one delegated root reply, never a child sibling').toHaveLength(1);
      const reloaded = reloadedReplies[0];
      expect(reloaded.text, 'reload keeps the final root reply text and excludes child text').toBe(expectedRootText);
      expect(reloaded.copyButtons, 'reload keeps one root Copy action bar').toBe(1);
      expect(reloaded.refreshButtons, 'reload exposes no arbitrary-reply Refresh control').toBe(0);
      expect(reloaded.retryButtons, 'the single rebuilt newest reply exposes Retry').toBe(1);
      expect(reloaded.moreButtons, 'reload exposes no Export More menu').toBe(0);
      await expectSingleBranchReplyControls(page, 'The reloaded delegated reply');
      await expectNewestRetryOnly(page, 'The reloaded delegated reply');
      expect(reloaded.imageIds, 'reload keeps the root show image on the one reply').toEqual([primary.imageId]);
      const reloadedFigure = await expectRootFigureLoaded(
        page,
        0,
        0,
        'The reloaded delegated root wardrobe image',
      );
      expect(reloadedFigure.imageId, 'the reloaded root image keeps the wardrobe image id').toBe(primary.imageId);
      expect(reloadedFigure.caption, 'the reloaded root image keeps its item name caption').toBe(itemCaption);
      expect(reloaded.order.indexOf('task'), 'the rebuilt reply keeps the task card in its ordered content')
        .toBeGreaterThanOrEqual(0);
      expect(reloaded.order.indexOf('image'), 'the rebuilt reply keeps the root image after the task card')
        .toBeGreaterThan(reloaded.order.indexOf('task'));
      expect(reloaded.order.indexOf('image'), 'the rebuilt reply keeps the root image before its final text')
        .toBeLessThan(reloaded.order.lastIndexOf('text'));
      expect(reloaded.tasks, 'the journal-exposed task card survives the reload as one card').toHaveLength(1);
      expect(reloaded.tasks[0].state, 'the rebuilt task card keeps its truthful completed status').toBe('done');
      expect(reloaded.tasks[0].cardText, 'the rebuilt task card still names the work and Done state')
        .toContain(DELEGATED_CARD_LABEL);
      expect(reloaded.tasks[0].cardText).toContain('Done');
      expect(reloaded.tasks[0].expanded, 'the rebuilt card is collapsed by default (no fabricated open state)').toBe('false');
      await expectRenderedTranscript(page, [
        { role: 'user', text: DELEGATED_SHOW_PROMPT },
        { role: 'assistant', text: expectedRootText },
      ], 'The reloaded delegated conversation');

      // ---- Next turn: a new reply is added, the old reply stays one reply with its images. ---
      const followTurn = await chatTurnFrom(
        page,
        agentOrigin,
        serviceUrl,
        headers,
        async () => {
          await messageInput(page).fill(DELEGATED_PLAIN_FOLLOW_UP);
          assertE2EExecution();
          await sendMessage(page).click();
        },
        'The ordinary next turn the attempt sent',
      );
      expect(followTurn.status, 'the next turn must be accepted as a stream').toBe(200);
      expectWellFormedAguiStream(followTurn.stream, 'The ordinary next-turn protocol run');
      const followIdentity = protocolIdentityOf(followTurn.stream, 'The ordinary next-turn protocol run');
      expect(followIdentity.threadId, 'the next turn stays in the same conversation').toBe(threadId);
      const followRunId = followIdentity.durableRunId;
      expect(followRunId, 'the next turn creates its own durable run').not.toBe(firstRunId);
      const followPage = await waitForAgentRunPage(
        page.request,
        serviceUrl,
        headers,
        followRunId,
        (candidate) => candidate.terminal && candidate.events.length > 0
          && candidate.events[candidate.events.length - 1].kind === 'RUN_FINISHED',
        {
          timeout: AGENT_RUN_TERMINAL_WAIT_MS,
          description: 'The next turn must reach its terminal status',
        },
      );
      const followEvents = wireEventsOf(followPage);
      expect(
        followEvents.filter((event) => event.type === 'TOOL_CALL_START' && event.payload.toolCallName === 'task'),
        'the ordinary follow-up does not create a second delegated task',
      ).toHaveLength(0);

      await expect.poll(async () => {
        const replies = await renderedRootReplies(page);
        return replies.length === 2 && replies[1].text.length > 0;
      }, { timeout: DELEGATED_UI_WAIT_MS, intervals: [250, 500, 1_000] }).toBe(true);
      const afterFollow = await renderedRootReplies(page);
      expect(afterFollow[0].text, 'the first reply keeps its root text after a second user turn').toBe(expectedRootText);
      expect(afterFollow[0].imageIds, 'the first reply keeps its root image after a second user turn')
        .toEqual([primary.imageId]);
      const followReplyText = afterFollow[1].text;
      expect(followReplyText.length, 'the new turn renders one new non-empty reply').toBeGreaterThan(0);
      for (const needle of needles) {
        expect(afterFollow[1].text, 'the new reply never adopts the earlier child answer').not.toContain(needle);
        expect(afterFollow[0].text, 'the earlier reply keeps child text out of its root text').not.toContain(needle);
      }

      // Reload after the next turn: canonical history supplies the prior run while the terminal
      // latest_run's journal fold supplies the current run; both render once with no child sibling.
      await reloadAndOpenStylist(page, DELEGATED_UI_WAIT_MS);
      await expect.poll(async () => {
        const replies = await renderedRootReplies(page);
        return replies.length === 2 && replies[0].text === expectedRootText && replies[1].text.length > 0;
      }, { timeout: DELEGATED_UI_WAIT_MS, intervals: [250, 500, 1_000] }).toBe(true);
      const afterNextHistory = await renderedRootReplies(page);
      expect(afterNextHistory[0].text, 'next-turn history preserves the first turn\'s final root reply text')
        .toBe(expectedRootText);
      expect(afterNextHistory[0].imageIds, 'next-turn history preserves the first turn\'s root reply image')
        .toEqual([primary.imageId]);
      expect(afterNextHistory[1].text, 'next-turn history preserves the follow-up tail reply\'s root text')
        .toBe(followReplyText);
      for (const reply of afterNextHistory) {
        for (const needle of needles) {
          expect(reply.text, 'no next-turn history reply adopts child text as top-level output').not.toContain(needle);
        }
      }
      const nextHistory = await readThreadHistory(page.request, serviceUrl, headers, threadId);
      const historyRunIds = [...new Set(nextHistory.entries
        .filter((entry) => entry.message.role === 'assistant')
        .map((entry) => entry.runId))].sort();
      expect(historyRunIds, 'next-turn history holds one assistant reply run per user turn').toEqual([firstRunId, followRunId].sort());
      expect(historyReplyText(nextHistory, firstRunId), 'the first turn\'s history text is unchanged after the next turn')
        .toBe(expectedRootText);
      expect(historyReplyText(nextHistory, followRunId), 'the follow-up tail reply is canonical after the next turn')
        .toBe(followReplyText);
      expect(historyUserTexts(nextHistory), 'Option B keeps both text-only prompts after reload, once and in order')
        .toEqual([DELEGATED_SHOW_PROMPT, DELEGATED_PLAIN_FOLLOW_UP]);
      await expectRenderedTranscript(page, [
        { role: 'user', text: DELEGATED_SHOW_PROMPT },
        { role: 'assistant', text: expectedRootText },
        { role: 'user', text: DELEGATED_PLAIN_FOLLOW_UP },
        { role: 'assistant', text: followReplyText },
      ], 'The reloaded two-turn delegated conversation');

      // ---- A further ordinary turn: the earlier replies stay in order and the transcript
      // ---- grows by exactly one reply; Retry belongs only to the newest committed reply. ----
      const thirdTurn = await chatTurnFrom(
        page,
        agentOrigin,
        serviceUrl,
        headers,
        async () => {
          await messageInput(page).fill(DELEGATED_TAIL_PROMPT);
          assertE2EExecution();
          await sendMessage(page).click();
        },
        'The third ordinary turn the attempt sent',
      );
      expect(thirdTurn.status, 'the third turn must be accepted as a stream').toBe(200);
      expectWellFormedAguiStream(thirdTurn.stream, 'The third ordinary-turn protocol run');
      const thirdIdentity = protocolIdentityOf(thirdTurn.stream, 'The third ordinary-turn protocol run');
      expect(thirdIdentity.threadId, 'the third turn stays in the same conversation').toBe(threadId);
      const thirdRunId = thirdIdentity.durableRunId;
      expect(thirdRunId, 'the third turn creates its own durable run').not.toBe(firstRunId);
      expect(thirdRunId, 'the third turn is not the follow-up reply run').not.toBe(followRunId);
      const thirdPage = await waitForAgentRunPage(
        page.request,
        serviceUrl,
        headers,
        thirdRunId,
        (candidate) => candidate.terminal && candidate.events.length > 0
          && candidate.events[candidate.events.length - 1].kind === 'RUN_FINISHED',
        {
          timeout: AGENT_RUN_TERMINAL_WAIT_MS,
          description: 'The third ordinary turn must reach its terminal status',
        },
      );
      expect(thirdPage.status, 'the third ordinary turn succeeds terminally').toBe('succeeded');
      expect(
        wireEventsOf(thirdPage).filter((event) => (
          event.type === 'TOOL_CALL_START' && event.payload.toolCallName === 'task'
        )),
        'the third ordinary turn does not create another delegated task',
      ).toHaveLength(0);
      await expect.poll(async () => {
        const replies = await renderedRootReplies(page);
        return replies.length === 3
          && replies[0].text === expectedRootText
          && replies[1].text === followReplyText
          && replies[2].text.length > 0;
      }, { timeout: DELEGATED_UI_WAIT_MS, intervals: [250, 500, 1_000] }).toBe(true);
      const afterThird = await renderedRootReplies(page);
      const thirdReplyText = afterThird[2].text;
      expect(thirdReplyText.length, 'the third turn renders one new non-empty reply').toBeGreaterThan(0);
      expect(afterThird[0].imageIds, 'the first delegated reply keeps its root image after the third turn')
        .toEqual([primary.imageId]);
      for (const needle of needles) {
        expect(thirdReplyText, 'the third turn never adopts the earlier child answer').not.toContain(needle);
      }
      await expectDesktopReplyCopyReveal(page, 'The three ordinary turns in the summoned layer');
      await expectSingleBranchReplyControls(page, 'The three ordinary turns in the summoned layer');
      const thirdHistory = await readThreadHistory(page.request, serviceUrl, headers, threadId);
      expect(
        [...new Set(thirdHistory.entries
          .filter((entry) => entry.message.role === 'assistant')
          .map((entry) => entry.runId))].sort(),
        'the three ordinary turns leave three canonical assistant reply runs',
      ).toEqual([firstRunId, followRunId, thirdRunId].sort());
      expect(historyReplyText(thirdHistory, firstRunId), 'the first reply stays canonical after the third turn')
        .toBe(expectedRootText);
      expect(historyReplyText(thirdHistory, followRunId), 'the follow-up reply stays canonical after the third turn')
        .toBe(followReplyText);
      expect(historyReplyText(thirdHistory, thirdRunId), 'the third reply is canonical in order')
        .toBe(thirdReplyText);
      expect(historyUserTexts(thirdHistory), 'Option B carries all three prompts once in canonical order')
        .toEqual([DELEGATED_SHOW_PROMPT, DELEGATED_PLAIN_FOLLOW_UP, DELEGATED_TAIL_PROMPT]);

      // ---- A final reload rebuilds all three ordinary replies from the conversation history. ----
      await reloadAndOpenStylist(page, DELEGATED_UI_WAIT_MS);
      await expect.poll(async () => {
        const replies = await renderedRootReplies(page);
        return replies.length === 3
          && replies[0].text === expectedRootText
          && replies[1].text === followReplyText
          && replies[2].text === thirdReplyText;
      }, { timeout: DELEGATED_UI_WAIT_MS, intervals: [250, 500, 1_000] }).toBe(true);
      await expectDesktopReplyCopyReveal(page, 'The reloaded three-reply conversation');
      await expectSingleBranchReplyControls(page, 'The reloaded three-reply conversation');
      const afterFinalReload = await renderedRootReplies(page);
      expect(afterFinalReload, 'reload rebuilds exactly the three ordinary replies in order').toHaveLength(3);
      expect(afterFinalReload[0].imageIds, 'the first delegated reply keeps its root image after the final reload')
        .toEqual([primary.imageId]);
      expect(afterFinalReload[2].tasks, 'the ordinary third reply creates no task card').toHaveLength(0);
      await expectRenderedTranscript(page, [
        { role: 'user', text: DELEGATED_SHOW_PROMPT },
        { role: 'assistant', text: expectedRootText },
        { role: 'user', text: DELEGATED_PLAIN_FOLLOW_UP },
        { role: 'assistant', text: followReplyText },
        { role: 'user', text: DELEGATED_TAIL_PROMPT },
        { role: 'assistant', text: thirdReplyText },
      ], 'The final reloaded delegated conversation');

      // The product assertion stands on its own; DirectTeardown runs separately in afterEach.
      productResult = 'passed';
    } finally {
      traffic.stop();
      imageTraffic.stop();
    }
  });
});

test.describe('Immediate official Stop attempt on a delegated reply branches on cancelled or successful completion @regression @full-stack', () => {
  // The attempt stops a real model run: no automatic retry of a cancelled run.
  test.describe.configure({ retries: 0 });
  useAgentChatAttempt();

  test('attempts official Stop immediately and proves cancelled rollback or successful completion with ordinary follow-ups across reload', async ({ page }) => {
    test.setTimeout(DELEGATED_CANCEL_TIMEOUT_MS);

    const serviceUrl = requireEnvironment('E2E_SERVICE_URL');
    const agentOrigin = agentOriginOf(serviceUrl);
    const headers = serviceHeaders(authorization);

    await openStylist(page);
    const traffic = recordAgentTraffic(page, agentOrigin);
    try {
      await installStopStreamObserver(page, agentOrigin);
      await reloadAndOpenStylist(page, DELEGATED_UI_WAIT_MS);
      const observedStreamBaseline = await stopStreamRecordCount(page);
      // ---- The official Stop is attempted immediately; a short candidate may complete first. ---
      const streamAccepted = page.waitForResponse(agentResponseMatcher(agentOrigin, { method: 'POST', path: '/chat' }));
      await messageInput(page).fill(WARDROBE_QUESTION);
      assertE2EExecution();
      await sendMessage(page).click();
      const streamResponse = await streamAccepted;
      expect(streamResponse.status(), 'the cancelled turn must be accepted as a stream').toBe(200);
      const protocolRequestRunId = clientRunIdFromRunAgentInput(requestBodyOf(streamResponse));
      expect(protocolRequestRunId, 'the accepted POST /chat carries its non-empty AG-UI protocol runId')
        .not.toBe('');
      // The original POST socket is not the cancel terminator's writer (#508); consume it in the
      // background so its eventual close cannot surface as an unhandled rejection.
      const streamBody = streamResponse.text();
      streamBody.catch(() => undefined);

      const stopControl = page.getByRole('button', { name: 'Stop generating', exact: true });
      const stopAttempt = await raceOfficialStopAttempt(
        page,
        agentOrigin,
        serviceUrl,
        headers,
        stopControl,
        streamBody,
        traffic,
        observedStreamBaseline,
        'The ordinary delegated Stop attempt',
      );
      const stopDecision: StopCancelDecision = stopAttempt.decision;
      const stoppedRunId = stopDecision.runId;
      let conversationThreadId: string;
      const leadingReplies: string[] = [];
      if (stopDecision.kind === 'cancelled') {
        const cancelledPage = await waitForAgentRunPage(
          page.request,
          serviceUrl,
          headers,
          stoppedRunId,
          (candidate) => candidate.terminal && candidate.status === 'cancelled'
            && candidate.events.length > 0
            && candidate.events[candidate.events.length - 1].kind === 'RUN_FINISHED',
          {
            timeout: AGENT_RUN_TERMINAL_WAIT_MS,
            description: 'The cancelled delegated run must commit its root cancelled terminator',
          },
        );
        const cancelledEvents = wireEventsOf(cancelledPage);
        expect(
          stopCancelJournalViolations(stopDecision, {
            runId: cancelledPage.runId,
            status: cancelledPage.status,
            terminal: cancelledPage.terminal,
            lastSeq: cancelledPage.lastSeq,
            events: cancelledEvents,
          }, 'The cancelled delegated run'),
          'the cancelled Stop branch is the declared cancelled journal with its real last_seq',
        ).toEqual([]);
        const cancelledRuns = protocolRunsOf(stoppedRunId, cancelledEvents);
        expect(cancelledRuns, 'the stopped run is one closed invocation').toHaveLength(1);
        expect(cancelledRuns[0].terminator.type).toBe('RUN_FINISHED');
        expect(outcomeTypeOf(cancelledRuns[0].terminator), 'the only terminal outcome is cancelled').toBe('cancelled');
        expect(statusOfTerminator(cancelledRuns[0].terminator), 'the terminator carries the cancelled status').toBe('cancelled');
        expectCancelledDelegatedWire(cancelledEvents, 'The cancelled delegated run');

        // Ordinary Stop is not failure: #508's confirmed cancellation cleanup discards the
        // partial delegated card/reply, keeps the sent user occurrence once and shows no error
        // banner. The visible "Cancelled" card text is asserted by the Client's runtime/component
        // tests; the deployed E2E asserts the authoritative terminal and its actual cleanup.
        await expect.poll(async () => await renderedTopLevelReplyCount(page), {
          timeout: DELEGATED_UI_WAIT_MS,
          intervals: [250, 500, 1_000],
        }).toBe(0);
        await expect(delegatedTaskCards(page), 'the ordinary cancelled run discards its partial task card')
          .toHaveCount(0);
        const afterCancelMessages = await renderedChatMessages(page);
        const afterCancelUsers = afterCancelMessages.filter((message) => message.role === 'user');
        expect(afterCancelUsers, 'the ordinary cancelled turn retains the sent user message exactly once')
          .toHaveLength(1);
        expect(afterCancelUsers[0].text, 'the retained user message is the prompt that was sent')
          .toContain(WARDROBE_QUESTION);
        expect(afterCancelMessages.filter((message) => message.role === 'assistant'),
          'the ordinary cancelled turn discards its partial assistant reply').toHaveLength(0);
        await expectNoDangerBanner(page, 'The cancelled delegated run');
        await expect(page.getByText('The reply failed.', { exact: true }), 'no error banner text is rendered')
          .toHaveCount(0);
        conversationThreadId = cancelledRuns[0].threadId;
      } else {
        // ---- A clicked Stop returned already_terminal, or the stream completed before the click (#547). ----
        // Either positive branch already proves terminal success; no cancel response is invented
        // for the no-click completion path.
        const successPage = await readAgentRunPage(
          page.request, serviceUrl, stoppedRunId, headers, 0,
        );
        const successEvents = wireEventsOf(successPage);
        expect(
          stopCancelJournalViolations(stopDecision, {
            runId: successPage.runId,
            status: successPage.status,
            terminal: successPage.terminal,
            lastSeq: successPage.lastSeq,
            events: successEvents,
          }, 'The successful delegated candidate'),
          'the terminal-success branch is the declared success journal with its real last_seq',
        ).toEqual([]);
        expect(
          successEvents.some((event) => event.type === 'SUBAGENT_STARTED'),
          'the successful candidate is the delegated turn that spawned its child',
        ).toBe(true);
        const successRuns = protocolRunsOf(stoppedRunId, successEvents);
        expect(successRuns.length, 'the successful delegated candidate has a closed protocol run')
          .toBeGreaterThan(0);
        const successThreadId = successRuns[0].threadId;
        const successHistory = await readThreadHistory(page.request, serviceUrl, headers, successThreadId);
        expect(historyUserTexts(successHistory), 'the successful delegated turn keeps its user prompt once')
          .toEqual([WARDROBE_QUESTION]);
        expect(
          [...new Set(successHistory.entries
            .filter((entry) => entry.message.role === 'assistant')
            .map((entry) => entry.runId))],
          'the successful delegated candidate is the one canonical assistant reply',
        ).toEqual([stoppedRunId]);
        const delegatedReplyText = historyReplyText(successHistory, stoppedRunId);
        expect(delegatedReplyText.length, 'the successful delegated candidate has a committed visible reply')
          .toBeGreaterThan(0);
        await expect.poll(async () => (await renderedRootReplies(page)).map((reply) => reply.text), {
          timeout: DELEGATED_UI_WAIT_MS,
          intervals: [250, 500, 1_000],
        }).toEqual([delegatedReplyText]);
        await expectRenderedTranscript(page, [
          { role: 'user', text: WARDROBE_QUESTION },
          { role: 'assistant', text: delegatedReplyText },
        ], 'The successful delegated candidate after the Stop attempt');
        await expectSingleBranchReplyControls(page, 'The successful delegated candidate after the Stop attempt');
        await expectNewestRetryOnly(page, 'The successful delegated candidate after the Stop attempt');
        await expectNoDangerBanner(page, 'The successful delegated candidate after the Stop attempt');
        conversationThreadId = successThreadId;
        leadingReplies.push(delegatedReplyText);
      }
      // Both branches end with the same settled surface: Stop gone, pending overlay cleared
      // and no "The reply failed." banner. The reply-specific proof above is branch-exclusive.
      await waitForStopCancelControlsSettled(page, 'The settled Stop attempt restores the surface controls');

      // ---- Ordinary new turns after Stop stay linear and survive a Workbench reload. ----------
      const oldTurn = await chatTurnFrom(
        page,
        agentOrigin,
        serviceUrl,
        headers,
        async () => {
          await messageInput(page).fill(DELEGATED_PLAIN_FOLLOW_UP);
          assertE2EExecution();
          await sendMessage(page).click();
        },
        'The first ordinary reply after Stop',
      );
      expect(oldTurn.status, 'the ordinary reply turn must be accepted as a stream').toBe(200);
      expectWellFormedAguiStream(oldTurn.stream, 'The ordinary reply protocol run');
      const oldIdentity = protocolIdentityOf(oldTurn.stream, 'The ordinary reply protocol run');
      expect(oldIdentity.threadId, 'the ordinary reply stays in the same conversation').toBe(conversationThreadId);
      const oldRunId = oldIdentity.durableRunId;
      const oldPage = await waitForAgentRunPage(
        page.request,
        serviceUrl,
        headers,
        oldRunId,
        (candidate) => candidate.terminal && candidate.events.length > 0
          && candidate.events[candidate.events.length - 1].kind === 'RUN_FINISHED',
        {
          timeout: AGENT_RUN_TERMINAL_WAIT_MS,
          description: 'The first ordinary reply after Stop must reach its terminal status',
        },
      );
      expect(oldPage.status).toBe('succeeded');
      await expect.poll(async () => {
        const replies = await renderedRootReplies(page);
        const newest = replies[replies.length - 1];
        return replies.length === leadingReplies.length + 1
          && leadingReplies.every((text, index) => replies[index].text === text)
          && newest.text.length > 0
          && newest.refreshButtons === 0 && newest.retryButtons === 1 && newest.moreButtons === 0;
      }, { timeout: DELEGATED_UI_WAIT_MS, intervals: [250, 500, 1_000] }).toBe(true);
      const oldReply = (await renderedRootReplies(page))[leadingReplies.length];
      expect(oldReply.text.length, 'the ordinary reply has a committed root text').toBeGreaterThan(0);
      expect(oldReply.refreshButtons, 'the single-branch layer exposes no arbitrary-reply Refresh control').toBe(0);
      expect(oldReply.retryButtons, 'the first committed ordinary reply exposes Retry').toBe(1);
      await expectSingleBranchReplyControls(page, 'The first ordinary reply after Stop');
      await expectNewestRetryOnly(page, 'The first ordinary reply after Stop');
      const oldReplyText = oldReply.text;
      const oldHistory = await readThreadHistory(page.request, serviceUrl, headers, conversationThreadId);
      expect(historyReplyText(oldHistory, oldRunId), 'the ordinary reply is canonical history').toBe(oldReplyText);
      expect(historyUserTexts(oldHistory), 'the cancelled user occurrence and the next ordinary prompt are both canonical')
        .toEqual([WARDROBE_QUESTION, DELEGATED_PLAIN_FOLLOW_UP]);
      await expectRenderedTranscript(page, [
        { role: 'user', text: WARDROBE_QUESTION },
        ...leadingReplies.map((text) => ({ role: 'assistant' as const, text })),
        { role: 'user', text: DELEGATED_PLAIN_FOLLOW_UP },
        { role: 'assistant', text: oldReplyText },
      ], 'The first ordinary reply after Stop');

      // One more ordinary new turn adds one reply; the newest committed reply alone offers Retry.
      const tailTurn = await chatTurnFrom(
        page,
        agentOrigin,
        serviceUrl,
        headers,
        async () => {
          await messageInput(page).fill(DELEGATED_TAIL_PROMPT);
          assertE2EExecution();
          await sendMessage(page).click();
        },
        'The second ordinary reply after Stop',
      );
      expect(tailTurn.status, 'the second ordinary reply turn must be accepted as a stream').toBe(200);
      expectWellFormedAguiStream(tailTurn.stream, 'The second ordinary reply protocol run');
      const tailIdentity = protocolIdentityOf(tailTurn.stream, 'The second ordinary reply protocol run');
      expect(tailIdentity.threadId, 'the second ordinary reply stays in the same conversation').toBe(conversationThreadId);
      const tailRunId = tailIdentity.durableRunId;
      expect(tailRunId, 'the second ordinary reply is its own durable run').not.toBe(oldRunId);
      const tailPage = await waitForAgentRunPage(
        page.request,
        serviceUrl,
        headers,
        tailRunId,
        (candidate) => candidate.terminal && candidate.events.length > 0
          && candidate.events[candidate.events.length - 1].kind === 'RUN_FINISHED',
        {
          timeout: AGENT_RUN_TERMINAL_WAIT_MS,
          description: 'The second ordinary reply must reach its terminal status',
        },
      );
      expect(tailPage.status).toBe('succeeded');
      await expect.poll(async () => {
        const replies = await renderedRootReplies(page);
        return replies.length === leadingReplies.length + 2
          && leadingReplies.every((text, index) => replies[index].text === text)
          && replies[leadingReplies.length].text === oldReplyText
          && replies[replies.length - 1].text.length > 0;
      }, { timeout: DELEGATED_UI_WAIT_MS, intervals: [250, 500, 1_000] }).toBe(true);
      const afterTail = await renderedRootReplies(page);
      const tailReplyText = afterTail[afterTail.length - 1].text;
      expect(tailReplyText.length, 'the second ordinary reply has its own root text').toBeGreaterThan(0);
      const tailHistory = await readThreadHistory(page.request, serviceUrl, headers, conversationThreadId);
      expect(historyReplyText(tailHistory, oldRunId), 'the first ordinary reply is canonical history')
        .toBe(oldReplyText);
      expect(historyReplyText(tailHistory, tailRunId), 'the second ordinary reply is canonical history')
        .toBe(tailReplyText);
      await expectNewestRetryOnly(page, 'The newest committed reply after the two ordinary turns following Stop');
      await expectRenderedTranscript(page, [
        { role: 'user', text: WARDROBE_QUESTION },
        ...leadingReplies.map((text) => ({ role: 'assistant' as const, text })),
        { role: 'user', text: DELEGATED_PLAIN_FOLLOW_UP },
        { role: 'assistant', text: oldReplyText },
        { role: 'user', text: DELEGATED_TAIL_PROMPT },
        { role: 'assistant', text: tailReplyText },
      ], 'The conversation after the two ordinary turns following Stop');

      // ---- Reload: canonical history plus the terminal current run's journal fold keep both
      // ---- ordinary replies. ----------------------------------------------------------------------
      await reloadAndOpenStylist(page, DELEGATED_UI_WAIT_MS);
      await expect.poll(async () => {
        const texts = (await renderedRootReplies(page)).map((reply) => reply.text);
        return texts.length === leadingReplies.length + 2
          && leadingReplies.every((text, index) => texts[index] === text)
          && texts[leadingReplies.length] === oldReplyText
          && texts[texts.length - 1] === tailReplyText;
      }, { timeout: DELEGATED_UI_WAIT_MS, intervals: [250, 500, 1_000] }).toBe(true);
      expect((await renderedRootReplies(page)).map((reply) => reply.text),
        'after reload every committed reply is still visible in order')
        .toEqual([...leadingReplies, oldReplyText, tailReplyText]);
      await expectSingleBranchReplyControls(page, 'The reloaded replies after the Stop attempt');
      await expectNewestRetryOnly(page, 'The reloaded replies after the Stop attempt');
      await expectRenderedTranscript(page, [
        { role: 'user', text: WARDROBE_QUESTION },
        ...leadingReplies.map((text) => ({ role: 'assistant' as const, text })),
        { role: 'user', text: DELEGATED_PLAIN_FOLLOW_UP },
        { role: 'assistant', text: oldReplyText },
        { role: 'user', text: DELEGATED_TAIL_PROMPT },
        { role: 'assistant', text: tailReplyText },
      ], 'The reloaded conversation after the two ordinary turns following Stop');

      // The product assertion stands on its own; DirectTeardown runs separately in afterEach.
      productResult = 'passed';
    } finally {
      traffic.stop();
    }
  });
});

// ---------------------------------------------------------------------------------------------
// Single-branch stylist transcript (#528): destructive earlier-user Edit, newest-leaf
// success-only Retry, and the Beta-only cutover boundary.
//
// The browser drives only the deployed Client's official message actions and dialog; the
// assertions read the public AG-UI wire, the canonical conversation read, the run journal and
// the rendered transcript. Edit replaces the user occurrence and the entire suffix at
// admission. Retry is a separate action offered only on the newest committed reply and keeps
// that reply canonical until terminal activation. No branch picker, arbitrary-reply Refresh or
// hidden sibling is accepted anywhere.
// ---------------------------------------------------------------------------------------------

const SINGLE_BRANCH_SCENARIO_TIMEOUT_MS = 1_800_000;
const SINGLE_BRANCH_UI_WAIT_MS = 120_000;
const EDIT_FIRST_PROMPT = 'Remember OLD-APRICOT-528. Reply with exactly that token and nothing else. Do not call any tools.';
const EDIT_REPLACED_PROMPT = 'Remember NEW-CEDAR-528. Reply with exactly that token and nothing else. Do not call any tools.';
const EDIT_LATER_PROMPT = 'Remember OLD-BIRCH-528. Reply with exactly that token and nothing else. Do not call any tools.';
const EDIT_NEXT_PROMPT = 'Remember NEXT-WILLOW-528. Reply with exactly that token and nothing else. Do not call any tools.';
const RETRY_FIRST_PROMPT = 'Remember FIRST-FERN-528. Reply with exactly that token and nothing else. Do not call any tools.';
const RETRY_SECOND_PROMPT = 'Remember SECOND-MAPLE-528. Reply with exactly that token and nothing else. Do not call any tools.';
const RETRY_PREFIX_PROMPT = 'Remember PREFIX-ALDER-528. Reply with exactly that token and nothing else. Do not call any tools.';
const RETRY_STOP_PROMPT = 'Ask the wardrobe scout what is in my wardrobe, then answer with one short sentence.';
const EDIT_DIALOG_TITLE = 'Replace this message?';
const EDIT_DIALOG_BODY = 'Editing replaces this message and everything after it. This cannot be undone.';
const EDIT_DIALOG_COMPLETED_ACTIONS = 'Actions that already completed are not undone.';

interface CompletedOrdinaryTurn {
  readonly turn: ChatTurn;
  readonly identity: ProtocolIdentity;
}

/** Send one ordinary text-only turn and require its terminal success. */
async function completedOrdinaryTurn(
  page: Page,
  agentOrigin: string,
  serviceUrl: string,
  headers: Record<string, string>,
  prompt: string,
  description: string,
): Promise<CompletedOrdinaryTurn> {
  const turn = await chatTurnFrom(
    page,
    agentOrigin,
    serviceUrl,
    headers,
    async () => {
      await messageInput(page).fill(prompt);
      assertE2EExecution();
      await sendMessage(page).click();
    },
    description,
  );
  expect(turn.status, `${description}: the turn is accepted as a stream`).toBe(200);
  expectWellFormedAguiStream(turn.stream, description);
  const identity = protocolIdentityOf(turn.stream, description);
  const runPage = await waitForAgentRunPage(
    page.request,
    serviceUrl,
    headers,
    identity.durableRunId,
    (candidate) => candidate.terminal && candidate.events.length > 0
      && candidate.events[candidate.events.length - 1].kind === 'RUN_FINISHED',
    {
      timeout: AGENT_RUN_TERMINAL_WAIT_MS,
      description: `${description}: its terminal status and RUN_FINISHED must be committed`,
    },
  );
  expect(runPage.status, `${description}: the ordinary turn succeeds terminally`).toBe('succeeded');
  return { turn, identity };
}

/** POST a deliberately refused shape to the Agent and return its HTTP status and JSON body. */
async function postRefusedChat(
  page: Page,
  serviceUrl: string,
  headers: Record<string, string>,
  body: Record<string, unknown>,
): Promise<{ readonly status: number; readonly body: unknown }> {
  const response = await page.request.post(agentURLOf(serviceUrl, ''), {
    headers: { ...headers, Accept: 'application/json', 'Content-Type': 'application/json' },
    data: JSON.stringify(body),
    timeout: AGENT_READ_TIMEOUT_MS,
  });
  const text = await response.text();
  let parsed: unknown = text;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    // The caller's failure report carries the raw text when the refusal was not JSON.
  }
  return { status: response.status(), body: parsed };
}

/** The flat owner-scoped 404 for an unknown or cleared thread/run ID. */
async function expectFlatNotFound(
  page: Page,
  serviceUrl: string,
  headers: Record<string, string>,
  path: string,
  description: string,
): Promise<void> {
  const response = await page.request.get(agentURLOf(serviceUrl, path), {
    headers: { ...headers, Accept: 'application/json' },
    timeout: AGENT_READ_TIMEOUT_MS,
  });
  expect(response.status(), `${description}: GET /chat${path} answers 404`).toBe(404);
  expect(await response.json(), `${description}: the unknown/cleared ID is the flat not_found body`)
    .toEqual({ error: 'not_found' });
}

/** Assert one retired run's owner-facing event read is a content-free 410. */
async function expectRetiredRun(
  page: Page,
  serviceUrl: string,
  headers: Record<string, string>,
  runId: string,
  threadId: string,
  transcriptRevision: string,
  accept: 'application/json' | 'text/event-stream',
  description: string,
): Promise<void> {
  const response = await page.request.get(
    agentURLOf(serviceUrl, `/runs/${encodeURIComponent(runId)}/events?after_seq=0`),
    {
      headers: { ...headers, Accept: accept },
      timeout: AGENT_READ_TIMEOUT_MS,
    },
  );
  expect(response.status(), `${description}: the retired run answers 410 rather than a journal`).toBe(410);
  const text = await response.text();
  let body: unknown;
  try {
    body = JSON.parse(text) as unknown;
  } catch {
    throw new Error(`${description}: the 410 body is not content-free JSON: ${text.slice(0, 400)}`);
  }
  expect(body, `${description}: only the content-free retirement descriptor is returned`)
    .toEqual({ error: 'run_retired', thread_id: threadId, transcript_revision: transcriptRevision });
  expect(text, `${description}: the retired response carries no AG-UI event or old content`)
    .not.toContain('RUN_STARTED');
}

/**
 * Assert no visible, enabled Edit or Retry control exists while a run/approval blocks them.
 *
 * The delivered Client may hide the action bar or render a disabled button; either is
 * unavailable to the person. A role locator excludes the hidden nodes, and any remaining
 * button must be disabled. The poll is bounded because eligibility is re-read after the run
 * enters its active/parked state.
 */
async function expectReplyActionsUnavailable(page: Page): Promise<void> {
  await expect.poll(async () => {
    const buttons = stylistLayer(page).getByRole('button', { name: /^(Edit|Retry)$/ });
    const count = await buttons.count();
    for (let index = 0; index < count; index += 1) {
      if (await buttons.nth(index).isEnabled()) return false;
    }
    return true;
  }, {
    timeout: AGENT_CARD_WAIT_MS,
    intervals: [100, 250, 500, 1_000],
  }).toBe(true);
}

test.describe('Edit earlier stylist prompt is destructive after confirmation and leaves one linear transcript @regression @full-stack', () => {
  test.describe.configure({ retries: 0 });
  useAgentChatAttempt();

  test('replaces an earlier prompt only after Replace message and removes its retired suffix everywhere', async ({ page }) => {
    test.setTimeout(SINGLE_BRANCH_SCENARIO_TIMEOUT_MS);

    const serviceUrl = requireEnvironment('E2E_SERVICE_URL');
    const agentOrigin = agentOriginOf(serviceUrl);
    const headers = serviceHeaders(authorization);

    // ---- A fresh Beta account starts with no chat history, and cleared IDs are gone. --------
    expect(await listChatThreads(page, serviceUrl, headers),
      'a fresh post-cutover account starts with an empty conversation list').toEqual([]);
    const clearedThreadId = randomUUID();
    const clearedRunId = randomUUID();
    await expectFlatNotFound(page, serviceUrl, headers, `/threads/${clearedThreadId}`,
      'an old or unknown thread detail');
    await expectFlatNotFound(page, serviceUrl, headers, `/threads/${clearedThreadId}/messages?limit=50`,
      'an old or unknown thread history');
    await expectFlatNotFound(page, serviceUrl, headers, `/runs/${clearedRunId}/events?after_seq=0`,
      'an old or unknown run journal');

    // The cutover barrier refuses an old-shaped ordinary send and the retired reloadTarget
    // before creating a conversation row, even when the named old thread is now absent.
    const oldShapeMessages = [{ id: randomUUID(), role: 'user', content: 'OLD-CLIENT-SHOULD-NOT-ADMIT' }];
    const missingRevision = await postRefusedChat(page, serviceUrl, headers, {
      threadId: clearedThreadId,
      runId: randomUUID(),
      messages: oldShapeMessages,
      forwardedProps: { turnId: randomUUID() },
    });
    expect(missingRevision.status, 'an old Client send without expectedRevision is refused before mutation').toBe(409);
    expect(missingRevision.body, 'the missing-revision refusal names the current revision 0').toEqual({
      error: 'revision_conflict',
      transcript_revision: '0',
    });
    const reloadTargetRefusal = await postRefusedChat(page, serviceUrl, headers, {
      threadId: clearedThreadId,
      runId: randomUUID(),
      messages: oldShapeMessages,
      forwardedProps: {
        turnId: randomUUID(),
        runConfig: {
          anywear: {
            expectedRevision: '0',
            reloadTarget: { version: 1, targetAssistantId: 'history:missing:1' },
          },
        },
      },
    });
    expect(reloadTargetRefusal.status, 'the retired whole-reply reloadTarget is refused before mutation').toBe(422);
    expect(reloadTargetRefusal.body, 'the reloadTarget refusal is the named content-free error')
      .toMatchObject({ error: 'reload_target_unsupported' });
    expect(await listChatThreads(page, serviceUrl, headers),
      'neither old-shaped refusal creates a conversation row').toEqual([]);

    await openStylist(page, SINGLE_BRANCH_UI_WAIT_MS);
    const capabilities = await readAgentImageCapabilities(page.request, serviceUrl, headers);
    expect({
      edit: capabilities.edit,
      retry: capabilities.retry,
      revisionCursor: capabilities.revisionCursor,
    }, 'the deployed Agent advertises the #528 single-branch capabilities before the Client offers them')
      .toEqual({ edit: true, retry: true, revisionCursor: true });
    const traffic = recordAgentTraffic(page, agentOrigin);
    try {
      // ---- Two text-only turns; only their prompts/replies form the transcript. -----------
      const first = await completedOrdinaryTurn(
        page, agentOrigin, serviceUrl, headers, EDIT_FIRST_PROMPT,
        'The first ordinary turn before an earlier-prompt Edit',
      );
      const firstRunId = first.identity.durableRunId;
      const second = await completedOrdinaryTurn(
        page, agentOrigin, serviceUrl, headers, EDIT_LATER_PROMPT,
        'The later ordinary turn that becomes the retired suffix',
      );
      const threadId = second.identity.threadId;
      expect(first.identity.threadId, 'both ordinary turns stay in the one conversation').toBe(threadId);
      const secondRunId = second.identity.durableRunId;
      expect(secondRunId, 'the two ordinary turns own two distinct reply runs').not.toBe(firstRunId);

      const historyBeforeEdit = await readThreadHistory(page.request, serviceUrl, headers, threadId);
      expect(historyBeforeEdit.operations, 'a settled two-reply conversation permits send, Edit and Retry')
        .toEqual({ send: true, edit: true, retry: true });
      const usersBefore = historyBeforeEdit.entries.filter((entry) => entry.message.role === 'user');
      expect(usersBefore, 'Option B returns both text-only prompts').toHaveLength(2);
      expect(usersBefore.map((entry) => entry.message.content), 'the canonical prompts are the exact text-only turns')
        .toEqual([EDIT_FIRST_PROMPT, EDIT_LATER_PROMPT]);
      expect(usersBefore.map((entry) => entry.occurrenceId), 'every user occurrence has its deterministic id')
        .toEqual([`user:${firstRunId}:0`, `user:${secondRunId}:0`]);
      expect(usersBefore.every((entry) => entry.message.id === entry.occurrenceId),
        'a text-only Option B user message id equals its canonical occurrence id').toBe(true);
      const firstReplyText = historyReplyText(historyBeforeEdit, firstRunId);
      const secondReplyText = historyReplyText(historyBeforeEdit, secondRunId);
      expect(firstReplyText.length, 'the first ordinary turn has a visible committed reply').toBeGreaterThan(0);
      expect(secondReplyText.length, 'the second ordinary turn has a visible committed reply').toBeGreaterThan(0);
      const firstOccurrenceId = usersBefore[0].occurrenceId;
      if (firstOccurrenceId === undefined) throw new Error('the first Option B prompt has no occurrence id');

      await expect.poll(async () => (await renderedRootReplies(page)).map((reply) => reply.text), {
        timeout: SINGLE_BRANCH_UI_WAIT_MS,
        intervals: [250, 500, 1_000],
      }).toEqual([firstReplyText, secondReplyText]);

      // ---- Reload: both text-only prompts are visible once, interleaved in order. ----------
      await reloadAndOpenStylist(page, SINGLE_BRANCH_UI_WAIT_MS);
      await expectRenderedTranscript(page, [
        { role: 'user', text: EDIT_FIRST_PROMPT },
        { role: 'assistant', text: firstReplyText },
        { role: 'user', text: EDIT_LATER_PROMPT },
        { role: 'assistant', text: secondReplyText },
      ], 'The reloaded two-turn conversation before Edit');
      await expectSingleBranchReplyControls(page, 'The reloaded two-turn conversation before Edit');
      await expectNewestRetryOnly(page, 'The reloaded two-turn conversation before Edit');
      await expect(stylistLayer(page).getByText(/\b\d+\s*\/\s*\d+\b/),
        'the reloaded single-branch layer renders no branch count').toHaveCount(0);

      // Every canonical user message, including the earlier one, exposes the official Edit action.
      const userRoots = page.locator('[data-slot="aui_user-message-root"][data-role="user"]');
      await expect(userRoots, 'both reloaded text-only user prompts are rendered').toHaveCount(2);
      for (let index = 0; index < 2; index += 1) {
        const root = userRoots.nth(index);
        await root.hover();
        await expect(root.getByRole('button', { name: 'Edit', exact: true }),
          `user message ${index} exposes an accessible Edit action, including the earlier prompt`)
          .toBeVisible({ timeout: SINGLE_BRANCH_UI_WAIT_MS });
      }
      await userRoots.nth(0).hover();
      await userRoots.nth(0).getByRole('button', { name: 'Edit', exact: true }).click();

      const editor = stylistLayer(page).locator('[data-slot="aui_edit-composer-wrapper"]');
      await expect(editor, 'the official Edit composer opens for the earlier prompt').toBeVisible({
        timeout: SINGLE_BRANCH_UI_WAIT_MS,
      });
      const editInput = editor.getByRole('textbox');
      await expect(editInput, 'the Edit composer starts with the canonical prompt text').toHaveValue(EDIT_FIRST_PROMPT);
      await editInput.fill(EDIT_REPLACED_PROMPT);
      const update = editor.getByRole('button', { name: 'Update', exact: true });
      const countChatPosts = (): number => traffic.requests
        .filter((request) => request.method === 'POST' && request.path === '/chat').length;
      const chatPostsBeforeDialog = countChatPosts();

      // Update opens the official destructive Dialog with the exact approved copy.
      await update.click();
      const dialog = page.getByRole('dialog');
      await expect(dialog, 'submitting the Edit opens the official destructive confirmation Dialog').toBeVisible({
        timeout: SINGLE_BRANCH_UI_WAIT_MS,
      });
      await expect(dialog.getByText(EDIT_DIALOG_TITLE, { exact: true }),
        'the Dialog title is the approved destructive question').toBeVisible();
      await expect(dialog.getByText(EDIT_DIALOG_BODY, { exact: true }),
        'the Dialog body states the complete destructive consequence').toBeVisible();
      await expect(dialog.getByText(EDIT_DIALOG_COMPLETED_ACTIONS, { exact: true }),
        'the Dialog states that completed actions are not undone').toBeVisible();
      await expect(dialog.getByRole('button', { name: 'Replace message', exact: true }),
        'the Dialog has the destructive Replace message confirm action').toBeVisible();
      await expect(dialog.getByRole('button', { name: 'Cancel', exact: true }),
        'the Dialog has a Cancel action').toBeVisible();

      // Escape sends nothing and keeps the transcript. A reopened composer (or the same draft)
      // is allowed to prepare the next confirmation attempt; neither sends a request itself.
      await page.keyboard.press('Escape');
      await expect(dialog, 'Escape dismisses the destructive Dialog').toHaveCount(0);
      expect(countChatPosts(), 'Escape sends no POST /chat').toBe(chatPostsBeforeDialog);
      const historyAfterEscape = await readThreadHistory(page.request, serviceUrl, headers, threadId);
      expect(historyAfterEscape.transcriptRevision, 'Escape changes no transcript revision')
        .toBe(historyBeforeEdit.transcriptRevision);
      expect(historyAfterEscape.entries, 'Escape keeps the full canonical transcript')
        .toEqual(historyBeforeEdit.entries);
      if (!(await editor.isVisible())) {
        await userRoots.nth(0).hover();
        await userRoots.nth(0).getByRole('button', { name: 'Edit', exact: true }).click();
        await expect(editor, 'the official Edit composer reopens after Escape').toBeVisible({
          timeout: SINGLE_BRANCH_UI_WAIT_MS,
        });
      }
      if ((await editInput.inputValue()) !== EDIT_REPLACED_PROMPT) {
        await editInput.fill(EDIT_REPLACED_PROMPT);
      }

      // Cancel sends nothing and leaves the canonical transcript intact.
      await update.click();
      await expect(dialog, 'Update reopens the destructive Dialog after Escape').toBeVisible();
      await expect(dialog.getByText(EDIT_DIALOG_TITLE, { exact: true })).toBeVisible();
      await expect(dialog.getByText(EDIT_DIALOG_BODY, { exact: true })).toBeVisible();
      await expect(dialog.getByText(EDIT_DIALOG_COMPLETED_ACTIONS, { exact: true })).toBeVisible();
      await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
      await expect(dialog, 'Cancel dismisses the destructive Dialog').toHaveCount(0);
      expect(countChatPosts(), 'Cancel sends no POST /chat').toBe(chatPostsBeforeDialog);
      const historyAfterCancel = await readThreadHistory(page.request, serviceUrl, headers, threadId);
      expect(historyAfterCancel.transcriptRevision, 'Cancel changes no transcript revision')
        .toBe(historyBeforeEdit.transcriptRevision);
      expect(historyAfterCancel.entries, 'Cancel keeps every original prompt and reply')
        .toEqual(historyBeforeEdit.entries);
      if (!(await editor.isVisible())) {
        await userRoots.nth(0).hover();
        await userRoots.nth(0).getByRole('button', { name: 'Edit', exact: true }).click();
        await expect(editor, 'the official Edit composer reopens after Cancel').toBeVisible({
          timeout: SINGLE_BRANCH_UI_WAIT_MS,
        });
      }
      if ((await editInput.inputValue()) !== EDIT_REPLACED_PROMPT) {
        await editInput.fill(EDIT_REPLACED_PROMPT);
      }

      // ---- Confirm: the Edit is committed at admission, then its reply streams. -----------
      await update.click();
      await expect(dialog, 'the Dialog opens again for the confirmed Edit').toBeVisible();
      const editTurn = await chatTurnFrom(
        page,
        agentOrigin,
        serviceUrl,
        headers,
        async () => {
          await dialog.getByRole('button', { name: 'Replace message', exact: true }).click();
        },
        'The confirmed destructive Edit turn',
      );
      expect(editTurn.status, 'the confirmed Edit is accepted as a stream').toBe(200);
      expectWellFormedAguiStream(editTurn.stream, 'The confirmed destructive Edit protocol run');
      const editIdentity = protocolIdentityOf(editTurn.stream, 'The confirmed destructive Edit protocol run');
      expect(editIdentity.threadId, 'Edit stays in the same conversation').toBe(threadId);
      const editRunId = editIdentity.durableRunId;
      expect(editRunId, 'Edit admits a new run rather than reusing the retired one').not.toBe(firstRunId);
      expect(editRunId, 'Edit admits a new run rather than reusing the later retired one').not.toBe(secondRunId);
      const editAdmission = singleBranchAdmissionOf(editTurn.requestBody);
      expect(typeof editAdmission.turnId === 'string' && editAdmission.turnId.length > 0,
        'Edit carries the required non-empty turnId').toBe(true);
      expect(editAdmission.expectedRevision, 'Edit sends the canonical revision the Client saw')
        .toBe(historyBeforeEdit.transcriptRevision);
      expect(editAdmission.editTarget, 'Edit names the version-1 canonical user occurrence target')
        .toEqual({ version: 1, targetUserId: firstOccurrenceId });
      expect(editAdmission.retryTarget, 'Edit is not Retry').toBeUndefined();
      expect(editAdmission.reloadTargetPresent, 'Edit never uses the retired reloadTarget').toBe(false);
      expect(editAdmission.trailingUserTexts, 'Edit admits exactly the one edited user turn')
        .toEqual([EDIT_REPLACED_PROMPT]);
      expect(countChatPosts(), 'only the confirmed Replace message sends the Edit POST /chat')
        .toBe(chatPostsBeforeDialog + 1);

      const editPage = await waitForAgentRunPage(
        page.request,
        serviceUrl,
        headers,
        editRunId,
        (candidate) => candidate.terminal && candidate.events.length > 0
          && candidate.events[candidate.events.length - 1].kind === 'RUN_FINISHED',
        {
          timeout: AGENT_RUN_TERMINAL_WAIT_MS,
          description: 'The confirmed Edit reply must reach its terminal status',
        },
      );
      expect(editPage.status, 'the confirmed Edit reply succeeds terminally').toBe('succeeded');
      const historyAfterEdit = await readThreadHistory(page.request, serviceUrl, headers, threadId);
      expect(Number(historyAfterEdit.transcriptRevision),
        'the completed Edit advances the canonical transcript revision twice: admission then terminal canonicalisation')
        .toBe(completedEditTranscriptRevision(historyBeforeEdit.transcriptRevision));
      const usersAfter = historyAfterEdit.entries.filter((entry) => entry.message.role === 'user');
      expect(usersAfter, 'the retired prompts are gone; only the edited occurrence remains')
        .toHaveLength(1);
      expect(usersAfter[0].occurrenceId, 'the edited user message has a new canonical occurrence id')
        .toBe(`user:${editRunId}:0`);
      expect(usersAfter[0].occurrenceId, 'the edited occurrence id permanently retires the earlier target')
        .not.toBe(firstOccurrenceId);
      expect(usersAfter[0].message.id, 'the text-only edited entry uses its new deterministic id')
        .toBe(usersAfter[0].occurrenceId);
      expect(usersAfter[0].message.content, 'the edited text is the remaining user prompt')
        .toBe(EDIT_REPLACED_PROMPT);
      const assistantRunsAfterEdit = [...new Set(historyAfterEdit.entries
        .filter((entry) => entry.message.role === 'assistant')
        .map((entry) => entry.runId))];
      expect(assistantRunsAfterEdit, 'only the Edit run replies in the remaining single branch')
        .toEqual([editRunId]);
      const editReplyText = historyReplyText(historyAfterEdit, editRunId);
      expect(editReplyText.length, 'the Edit run commits a visible replacement reply').toBeGreaterThan(0);
      expect(historyAfterEdit.operations, 'the settled edited conversation still permits send, Edit and Retry')
        .toEqual({ send: true, edit: true, retry: true });

      const historyAfterEditText = JSON.stringify(historyAfterEdit.entries);
      for (const retiredPrompt of [EDIT_FIRST_PROMPT, EDIT_LATER_PROMPT]) {
        expect(historyAfterEditText, `canonical history no longer carries the retired user text ${retiredPrompt}`)
          .not.toContain(retiredPrompt);
      }
      for (const retiredReply of [firstReplyText, secondReplyText]) {
        if (!editReplyText.includes(retiredReply)) {
          expect(historyAfterEditText, 'canonical history no longer carries a distinct retired reply')
            .not.toContain(retiredReply);
        }
      }
      for (const retiredRun of [firstRunId, secondRunId]) {
        expect(historyAfterEditText, 'canonical history no longer names a retired reply run').not.toContain(retiredRun);
      }

      await expect.poll(async () => (await renderedRootReplies(page)).map((reply) => reply.text), {
        timeout: SINGLE_BRANCH_UI_WAIT_MS,
        intervals: [250, 500, 1_000],
      }).toEqual([editReplyText]);
      await expectRenderedTranscript(page, [
        { role: 'user', text: EDIT_REPLACED_PROMPT },
        { role: 'assistant', text: editReplyText },
      ], 'The thread immediately after the destructive Edit');
      await expectSingleBranchReplyControls(page, 'The thread immediately after the destructive Edit');
      await expectNewestRetryOnly(page, 'The thread immediately after the destructive Edit');

      // ---- Retired content is unreadable through JSON and SSE; stale targets are refused. --
      await expectRetiredRun(page, serviceUrl, headers, firstRunId, threadId,
        historyAfterEdit.transcriptRevision, 'application/json',
        'the first retired run after Edit (JSON)');
      await expectRetiredRun(page, serviceUrl, headers, secondRunId, threadId,
        historyAfterEdit.transcriptRevision, 'application/json',
        'the later retired run after Edit (JSON)');
      await expectRetiredRun(page, serviceUrl, headers, firstRunId, threadId,
        historyAfterEdit.transcriptRevision, 'text/event-stream',
        'the first retired run after Edit (SSE)');
      await expectRetiredRun(page, serviceUrl, headers, secondRunId, threadId,
        historyAfterEdit.transcriptRevision, 'text/event-stream',
        'the later retired run after Edit (SSE)');

      const staleEdit = await postRefusedChat(page, serviceUrl, headers, {
        threadId,
        runId: randomUUID(),
        messages: [{ id: randomUUID(), role: 'user', content: 'STALE-TARGET-MUST-NOT-ADMIT' }],
        forwardedProps: {
          turnId: randomUUID(),
          runConfig: {
            anywear: {
              expectedRevision: historyAfterEdit.transcriptRevision,
              editTarget: { version: 1, targetUserId: firstOccurrenceId },
            },
          },
        },
      });
      expect(staleEdit.status, 'a fresh request targeting the retired occurrence answers 409').toBe(409);
      expect(staleEdit.body, 'the stale target refusal is the named edit_target_retired error')
        .toEqual({ error: 'edit_target_retired' });
      const historyAfterStaleEdit = await readThreadHistory(page.request, serviceUrl, headers, threadId);
      expect(historyAfterStaleEdit.transcriptRevision, 'the stale Edit refusal changes no revision')
        .toBe(historyAfterEdit.transcriptRevision);
      expect(historyAfterStaleEdit.entries, 'the stale Edit refusal changes no canonical entry')
        .toEqual(historyAfterEdit.entries);

      // ---- The Client dropped its retired run pointers from persisted chat state. ---------
      await expect.poll(async () => await page.evaluate((retired) => {
        const stored = JSON.stringify(Object.entries(localStorage));
        return retired.filter((value) => stored.includes(value));
      }, [firstRunId, secondRunId, EDIT_FIRST_PROMPT, EDIT_LATER_PROMPT]), {
        timeout: SINGLE_BRANCH_UI_WAIT_MS,
        intervals: [250, 500, 1_000],
      }).toEqual([]);

      // ---- The next ordinary request is built from the surviving prefix + edited text only.
      const next = await completedOrdinaryTurn(
        page, agentOrigin, serviceUrl, headers, EDIT_NEXT_PROMPT,
        'The ordinary turn after the destructive Edit',
      );
      const nextRunId = next.identity.durableRunId;
      expect(next.identity.threadId, 'the next turn stays in the edited conversation').toBe(threadId);
      expect(nextRunId, 'the next ordinary turn creates its own run').not.toBe(editRunId);
      const nextAdmission = singleBranchAdmissionOf(next.turn.requestBody);
      expect(nextAdmission.expectedRevision, 'the next ordinary turn sends the post-Edit canonical revision')
        .toBe(historyAfterEdit.transcriptRevision);
      expect(nextAdmission.editTarget, 'the ordinary next turn is not a stale Edit').toBeUndefined();
      expect(nextAdmission.retryTarget, 'the ordinary next turn is not a Retry').toBeUndefined();
      expect(nextAdmission.trailingUserTexts, 'the ordinary next turn admits only its new prompt')
        .toEqual([EDIT_NEXT_PROMPT]);
      const nextRequestText = nextAdmission.messageTexts.join('\n');
      expect(nextRequestText, 'the next request carries the edited prompt').toContain(EDIT_REPLACED_PROMPT);
      expect(nextRequestText, 'the next request carries the Edit reply').toContain(editReplyText);
      expect(nextRequestText, 'the next request carries its own new prompt').toContain(EDIT_NEXT_PROMPT);
      for (const retiredPrompt of [EDIT_FIRST_PROMPT, EDIT_LATER_PROMPT]) {
        expect(nextRequestText, `the next request carries no retired prompt ${retiredPrompt}`)
          .not.toContain(retiredPrompt);
      }
      for (const retiredReply of [firstReplyText, secondReplyText]) {
        if (!editReplyText.includes(retiredReply)) {
          expect(nextRequestText, 'the next request carries no distinct retired reply').not.toContain(retiredReply);
        }
      }

      const historyAfterNext = await readThreadHistory(page.request, serviceUrl, headers, threadId);
      expect(historyUserTexts(historyAfterNext), 'Option B keeps the edited and next prompts once in order after reload')
        .toEqual([EDIT_REPLACED_PROMPT, EDIT_NEXT_PROMPT]);
      const nextReplyText = historyReplyText(historyAfterNext, nextRunId);
      expect(nextReplyText.length, 'the next ordinary turn commits its visible reply').toBeGreaterThan(0);
      expect([...new Set(historyAfterNext.entries
        .filter((entry) => entry.message.role === 'assistant')
        .map((entry) => entry.runId))], 'the canonical assistant runs are the Edit replacement then the next reply')
        .toEqual([editRunId, nextRunId]);

      await reloadAndOpenStylist(page, SINGLE_BRANCH_UI_WAIT_MS);
      await expectRenderedTranscript(page, [
        { role: 'user', text: EDIT_REPLACED_PROMPT },
        { role: 'assistant', text: editReplyText },
        { role: 'user', text: EDIT_NEXT_PROMPT },
        { role: 'assistant', text: nextReplyText },
      ], 'The reloaded edited conversation and its next turn');
      await expectSingleBranchReplyControls(page, 'The reloaded edited conversation and its next turn');
      await expectNewestRetryOnly(page, 'The reloaded edited conversation and its next turn');
      await expect(stylistLayer(page).getByText(/\b\d+\s*\/\s*\d+\b/),
        'the edited and reloaded conversation renders no branch count').toHaveCount(0);
      await expect.poll(async () => await page.evaluate((retired) => {
        const stored = JSON.stringify(Object.entries(localStorage));
        return retired.filter((value) => stored.includes(value));
      }, [firstRunId, secondRunId, EDIT_FIRST_PROMPT, EDIT_LATER_PROMPT]), {
        timeout: SINGLE_BRANCH_UI_WAIT_MS,
        intervals: [250, 500, 1_000],
      }).toEqual([]);

      productResult = 'passed';
    } finally {
      traffic.stop();
    }
  });
});

test.describe('Retry replaces only the newest committed stylist reply on terminal success @regression @full-stack', () => {
  test.describe.configure({ retries: 0 });
  useAgentChatAttempt();

  test('replaces the newest reply in place without duplicating its parent prompt', async ({ page }) => {
    test.setTimeout(SINGLE_BRANCH_SCENARIO_TIMEOUT_MS);

    const serviceUrl = requireEnvironment('E2E_SERVICE_URL');
    const agentOrigin = agentOriginOf(serviceUrl);
    const headers = serviceHeaders(authorization);
    await openStylist(page, SINGLE_BRANCH_UI_WAIT_MS);
    const traffic = recordAgentTraffic(page, agentOrigin);
    try {
      const first = await completedOrdinaryTurn(
        page, agentOrigin, serviceUrl, headers, RETRY_FIRST_PROMPT,
        'The older ordinary reply that Retry must never target',
      );
      const firstRunId = first.identity.durableRunId;
      const second = await completedOrdinaryTurn(
        page, agentOrigin, serviceUrl, headers, RETRY_SECOND_PROMPT,
        'The newest ordinary reply offered to Retry',
      );
      const threadId = second.identity.threadId;
      const secondRunId = second.identity.durableRunId;
      expect(secondRunId, 'the two ordinary turns have separate reply runs').not.toBe(firstRunId);
      let historyBefore = await readThreadHistory(page.request, serviceUrl, headers, threadId);
      expect(historyBefore.operations, 'the settled conversation permits Retry before the candidate is admitted')
        .toEqual({ send: true, edit: true, retry: true });
      const firstReplyText = historyReplyText(historyBefore, firstRunId);
      const secondReplyText = historyReplyText(historyBefore, secondRunId);
      expect(firstReplyText.length, 'the older committed reply is visible').toBeGreaterThan(0);
      expect(secondReplyText.length, 'the newest committed reply is visible').toBeGreaterThan(0);
      await expect.poll(async () => (await renderedRootReplies(page)).map((reply) => reply.text), {
        timeout: SINGLE_BRANCH_UI_WAIT_MS,
        intervals: [250, 500, 1_000],
      }).toEqual([firstReplyText, secondReplyText]);
      await expectSingleBranchReplyControls(page, 'The two committed replies before Retry');
      await expectNewestRetryOnly(page, 'The two committed replies before Retry');

      // A terminal reload still prefers the journal for the current run when its recovery
      // pointer exists. The rebuilt newest reply therefore exposes the root assistant
      // TEXT_MESSAGE_CONTENT wire messageId (the final text-bearing joined row), not the
      // canonical history:<runId>:<stepNo> id. Derive that same authoritative anchor from
      // the reply run's public journal after the reload has settled the view.
      await reloadAndOpenStylist(page, SINGLE_BRANCH_UI_WAIT_MS);
      historyBefore = await readThreadHistory(page.request, serviceUrl, headers, threadId);
      expect(historyReplyText(historyBefore, secondRunId), 'the reloaded newest reply is still canonical history')
        .toBe(secondReplyText);
      await expectRenderedTranscript(page, [
        { role: 'user', text: RETRY_FIRST_PROMPT },
        { role: 'assistant', text: firstReplyText },
        { role: 'user', text: RETRY_SECOND_PROMPT },
        { role: 'assistant', text: secondReplyText },
      ], 'The reloaded two-reply conversation before Retry');
      await expectSingleBranchReplyControls(page, 'The reloaded two-reply conversation before Retry');
      await expectNewestRetryOnly(page, 'The reloaded two-reply conversation before Retry');
      expect(historyBefore.entries.filter((entry) => entry.message.role === 'assistant'),
        'the two ordinary turns have two assistant history entries').toHaveLength(2);
      const secondJournal = await readAgentRunPage(
        page.request, serviceUrl, secondRunId, headers, 0,
      );
      const newestAssistantId = newestRootVisibleReplyWireId(
        wireEventsOf(secondJournal), 'The second ordinary reply journal at Retry',
      );
      expect(newestAssistantId, 'the rebuilt reply anchor is the journal wire id, not a synthesized history id')
        .not.toMatch(/^history:/);

      // ---- Retry the newest reply only. The wire targets its rebuilt journal-wire anchor. ----
      const retryTurn = await chatTurnFrom(
        page,
        agentOrigin,
        serviceUrl,
        headers,
        async () => {
          await assistantReplyRoot(page, 1).getByRole('button', { name: 'Retry', exact: true }).click();
        },
        'The newest-leaf Retry candidate request',
      );
      expect(retryTurn.status, 'the Retry candidate is accepted as a stream').toBe(200);
      expectWellFormedAguiStream(retryTurn.stream, 'The newest-leaf Retry candidate protocol run');
      const retryIdentity = protocolIdentityOf(retryTurn.stream, 'The newest-leaf Retry candidate protocol run');
      expect(retryIdentity.threadId, 'Retry stays in the same conversation').toBe(threadId);
      const retryRunId = retryIdentity.durableRunId;
      expect(retryRunId, 'Retry admits its own fresh candidate run').not.toBe(firstRunId);
      expect(retryRunId, 'Retry admits its own fresh candidate run rather than the old reply run').not.toBe(secondRunId);
      const retryAdmission = singleBranchAdmissionOf(retryTurn.requestBody);
      expect(typeof retryAdmission.turnId === 'string' && retryAdmission.turnId.length > 0,
        'Retry carries the required non-empty turnId').toBe(true);
      expect(retryAdmission.expectedRevision, 'Retry sends the canonical revision before its admission')
        .toBe(historyBefore.transcriptRevision);
      expect(retryAdmission.retryTarget, 'Retry targets only the newest committed reply anchor')
        .toEqual({ version: 1, targetAssistantId: newestAssistantId });
      expect(retryAdmission.editTarget, 'Retry is not Edit').toBeUndefined();
      expect(retryAdmission.reloadTargetPresent, 'Retry never reuses the retired reloadTarget').toBe(false);
      expect(retryAdmission.trailingUserTexts, 'Retry admits no new user occurrence and reuses the parent prompt')
        .toEqual([]);

      const retryPage = await waitForAgentRunPage(
        page.request,
        serviceUrl,
        headers,
        retryRunId,
        (candidate) => candidate.terminal && candidate.events.length > 0
          && candidate.events[candidate.events.length - 1].kind === 'RUN_FINISHED',
        {
          timeout: AGENT_RUN_TERMINAL_WAIT_MS,
          description: 'The Retry candidate must reach its terminal status with a committed finish',
        },
      );
      expect(['succeeded', 'succeeded_with_tool_errors'],
        'the Retry candidate terminates with an activating success status').toContain(retryPage.status);

      // ---- Terminal success swaps the whole reply once; the parent prompt is not duplicated. -
      const historyAfter = await readThreadHistory(page.request, serviceUrl, headers, threadId);
      expect(Number(historyAfter.transcriptRevision),
        'successful Retry activation advances the transcript revision exactly once')
        .toBe(successfulRetryTranscriptRevision(historyBefore.transcriptRevision));
      expect(historyUserTexts(historyAfter), 'Retry leaves the two canonical user prompts once and unchanged')
        .toEqual([RETRY_FIRST_PROMPT, RETRY_SECOND_PROMPT]);
      expect(historyAfter.entries.filter((entry) => entry.message.role === 'user'),
        'Retry does not admit a duplicate parent user occurrence').toHaveLength(2);
      expect([...new Set(historyAfter.entries
        .filter((entry) => entry.message.role === 'assistant')
        .map((entry) => entry.runId))], 'the activation installs the Retry run in the newest reply position')
        .toEqual([firstRunId, retryRunId]);
      const firstReplyAfter = historyReplyText(historyAfter, firstRunId);
      const retryReplyText = historyReplyText(historyAfter, retryRunId);
      expect(firstReplyAfter, 'the older canonical reply is byte-identical after the newest reply retry')
        .toBe(firstReplyText);
      expect(retryReplyText.length, 'the activated Retry run has a visible committed root reply').toBeGreaterThan(0);
      // Retry reuses the same parent prompt, so its replacement reply can repeat the retired
      // reply's exact token; the assistant-only run-id check remains the discriminator then.
      expect(assistantHistoryPresentsRetiredReply(historyAfter, {
        runId: secondRunId,
        replyText: secondReplyText,
        survivingReplyTexts: [firstReplyAfter, retryReplyText],
      }), 'no assistant-owned canonical history entry still presents the retired reply run or content')
        .toBe(false);
      expect(historyAfter.operations, 'the swapped single branch still permits send, Edit and Retry')
        .toEqual({ send: true, edit: true, retry: true });
      await expectRetiredRun(page, serviceUrl, headers, secondRunId, threadId,
        historyAfter.transcriptRevision, 'application/json',
        'the retired original newest reply after successful Retry');
      await expectRetiredRun(page, serviceUrl, headers, secondRunId, threadId,
        historyAfter.transcriptRevision, 'text/event-stream',
        'the retired original newest reply after successful Retry (SSE)');

      await expect.poll(async () => (await renderedRootReplies(page)).map((reply) => reply.text), {
        timeout: SINGLE_BRANCH_UI_WAIT_MS,
        intervals: [250, 500, 1_000],
      }).toEqual([firstReplyAfter, retryReplyText]);
      await expectRenderedTranscript(page, [
        { role: 'user', text: RETRY_FIRST_PROMPT },
        { role: 'assistant', text: firstReplyAfter },
        { role: 'user', text: RETRY_SECOND_PROMPT },
        { role: 'assistant', text: retryReplyText },
      ], 'The in-place reply replacement after successful Retry');
      await expectSingleBranchReplyControls(page, 'The in-place reply replacement after successful Retry');
      await expectNewestRetryOnly(page, 'The in-place reply replacement after successful Retry');

      await reloadAndOpenStylist(page, SINGLE_BRANCH_UI_WAIT_MS);
      await expectRenderedTranscript(page, [
        { role: 'user', text: RETRY_FIRST_PROMPT },
        { role: 'assistant', text: firstReplyAfter },
        { role: 'user', text: RETRY_SECOND_PROMPT },
        { role: 'assistant', text: retryReplyText },
      ], 'The reloaded conversation after successful Retry');
      await expectSingleBranchReplyControls(page, 'The reloaded conversation after successful Retry');
      await expectNewestRetryOnly(page, 'The reloaded conversation after successful Retry');
      await expect(stylistLayer(page).getByText(/\b\d+\s*\/\s*\d+\b/),
        'the Retry-swapped single-branch layer renders no branch count').toHaveCount(0);

      productResult = 'passed';
    } finally {
      traffic.stop();
    }
  });
});

test.describe('Retry Deny and immediate Stop attempt settle the newest stylist reply as rollback or successful Retry replacement @regression @full-stack', () => {
  test.describe.configure({ retries: 0 });
  useAgentChatAttempt();

  test('settles Retry Deny and an immediate Stop attempt as rollback or successful Retry replacement', async ({ page }) => {
    test.setTimeout(SINGLE_BRANCH_SCENARIO_TIMEOUT_MS);

    const serviceUrl = requireEnvironment('E2E_SERVICE_URL');
    const serviceJson = serviceJsonFor(serviceUrl);
    const agentOrigin = agentOriginOf(serviceUrl);
    const headers = serviceHeaders(authorization);
    const baselineCredits = await dailyCredits(page, serviceUrl, headers);
    expect(Number.isInteger(baselineCredits)).toBe(true);
    expect(baselineCredits).toBeGreaterThan(0);
    // #529: a new run has no zero-argument auto-newest path, so this real try-on gate needs an
    // owned explicit selection. One tagged garment and a saved Outfit of exactly that member are
    // the least fixture that makes the Deny/Stop rollback scenes drive the real approval gate;
    // both Deny paths still spend no credit.
    const garment = await uploadTaggedGarment(page, serviceUrl, serviceJson, headers);
    captured.push({ kind: 'wardrobe_item', id: garment.id });
    const outfit = await saveOneOutfit(page, serviceJson, garment);
    captured.push({ kind: 'outfit', id: outfit.id });
    const tryOnSentence = tryOnOutfitSentence(outfit);
    const expectedSummary = outfitTryOnSummary(outfit);
    await openStylist(page, SINGLE_BRANCH_UI_WAIT_MS);
    const traffic = recordAgentTraffic(page, agentOrigin);
    try {
      await installStopStreamObserver(page, agentOrigin);
      await reloadAndOpenStylist(page, SINGLE_BRANCH_UI_WAIT_MS);
      // An older ordinary reply gives the thread a non-last reply that can never own Retry.
      const prefix = await completedOrdinaryTurn(
        page, agentOrigin, serviceUrl, headers, RETRY_PREFIX_PROMPT,
        'The older ordinary reply before the Retry rollback turns',
      );
      const threadId = prefix.identity.threadId;
      const prefixRunId = prefix.identity.durableRunId;
      const prefixReplyText = historyReplyText(
        await readThreadHistory(page.request, serviceUrl, headers, threadId),
        prefixRunId,
      );
      expect(prefixReplyText.length, 'the older ordinary reply is committed and visible').toBeGreaterThan(0);

      // ---- A real try-on turn parks and is denied, producing the newest committed reply. -----
      const tryOnTurn = await chatTurnFrom(
        page,
        agentOrigin,
        serviceUrl,
        headers,
        async () => {
          await messageInput(page).fill(tryOnSentence);
          assertE2EExecution();
          await sendMessage(page).click();
        },
        'The try-on turn before the Retry tests',
      );
      expect(tryOnTurn.status, 'the try-on turn is accepted as a stream').toBe(200);
      expectWellFormedAguiStream(tryOnTurn.stream, 'The try-on approval park before Retry');
      const tryOnPark = expectInterruptingPark(
        tryOnTurn.stream, 'The try-on approval park before Retry', APPROVAL_TOOL, expectedSummary.message,
      );
      expect(tryOnPark.identity.threadId, 'the try-on turn stays in the prefix conversation').toBe(threadId);
      const tryOnRunId = tryOnPark.identity.durableRunId;
      expect(tryOnRunId, 'the try-on turn is its own run').not.toBe(prefixRunId);
      expect(tryOnPark.interrupts, 'the try-on turn parks on its one start_vto approval').toHaveLength(1);
      const originalGate = await renderedStartVtoGate(
        page, 'The original try-on turn', expectedSummary.message,
      );
      const originalApproval = await waitForPendingApproval(
        page.request,
        serviceUrl,
        headers,
        tryOnPark.interrupts[0].id,
        {
          timeout: AGENT_APPROVAL_ROW_WAIT_MS,
          description: 'The original try-on approval must be listed as pending',
        },
      );
      expect(originalApproval.runId, 'the original pending approval belongs to the try-on run').toBe(tryOnRunId);
      expect(originalApproval.toolName, 'the original pending approval gates start_vto').toBe(APPROVAL_TOOL);
      const denyTurn = await pressDeny(
        page, agentOrigin, serviceUrl, headers, originalGate.gate,
        'The original Deny continuation that creates the newest committed reply',
      );
      expect(denyTurn.status, 'the original Deny continuation is accepted as a stream').toBe(200);
      expectWellFormedAguiStream(denyTurn.stream, 'The original Deny continuation');
      const denyAnswers = expectCoveredResume(
        denyTurn, threadId, tryOnPark.interrupts, 'The original Deny continuation',
      );
      expect(denyAnswers[0].payload, 'the original Deny sends the S1 approved:false payload')
        .toEqual({ approved: false });
      const deniedPage = await waitForAgentRunPage(
        page.request,
        serviceUrl,
        headers,
        tryOnRunId,
        (candidate) => candidate.terminal && candidate.events.length > 0
          && candidate.events[candidate.events.length - 1].kind === 'RUN_FINISHED',
        {
          timeout: AGENT_RUN_TERMINAL_WAIT_MS,
          description: 'the original denied try-on run must reach its terminal status',
        },
      );
      expect(deniedPage.status, 'the original denied try-on ends with its recorded tool error reply')
        .toBe('succeeded_with_tool_errors');

      let historyBeforeRetry = await readThreadHistory(page.request, serviceUrl, headers, threadId);
      const deniedReplyText = historyReplyText(historyBeforeRetry, tryOnRunId);
      expect(deniedReplyText.length, 'the original denied reply is committed and visible').toBeGreaterThan(0);
      expect([...new Set(historyBeforeRetry.entries
        .filter((entry) => entry.message.role === 'assistant')
        .map((entry) => entry.runId))], 'the original thread has the prefix and denied replies in order')
        .toEqual([prefixRunId, tryOnRunId]);
      expect(historyUserTexts(historyBeforeRetry), 'both original user prompts remain canonical before Retry')
        .toEqual([RETRY_PREFIX_PROMPT, tryOnSentence]);
      await expect.poll(async () => (await renderedRootReplies(page)).map((reply) => reply.text), {
        timeout: SINGLE_BRANCH_UI_WAIT_MS,
        intervals: [250, 500, 1_000],
      }).toEqual([prefixReplyText, deniedReplyText]);
      await expectRenderedTranscript(page, [
        { role: 'user', text: RETRY_PREFIX_PROMPT },
        { role: 'assistant', text: prefixReplyText },
        { role: 'user', text: tryOnSentence },
        { role: 'assistant', text: deniedReplyText },
      ], 'The original two-reply conversation before Retry');
      await expectSingleBranchReplyControls(page, 'The original two-reply conversation before Retry');
      await expectNewestRetryOnly(page, 'The original two-reply conversation before Retry');
      // Reload/re-summon settles the terminal view; the current run's journal rows are still
      // preferred, so derive the rebuilt newest reply's wire messageId from its public journal.
      await reloadAndOpenStylist(page, SINGLE_BRANCH_UI_WAIT_MS);
      historyBeforeRetry = await readThreadHistory(page.request, serviceUrl, headers, threadId);
      expect(historyReplyText(historyBeforeRetry, tryOnRunId), 'the reloaded denied reply stays canonical history')
        .toBe(deniedReplyText);
      await expectRenderedTranscript(page, [
        { role: 'user', text: RETRY_PREFIX_PROMPT },
        { role: 'assistant', text: prefixReplyText },
        { role: 'user', text: tryOnSentence },
        { role: 'assistant', text: deniedReplyText },
      ], 'The reloaded two-reply conversation before Retry');
      await expectSingleBranchReplyControls(page, 'The reloaded two-reply conversation before Retry');
      await expectNewestRetryOnly(page, 'The reloaded two-reply conversation before Retry');
      const deniedJournal = await readAgentRunPage(
        page.request, serviceUrl, tryOnRunId, headers, 0,
      );
      const deniedAnchorId = newestRootVisibleReplyWireId(
        wireEventsOf(deniedJournal), 'The original denied reply journal at Retry',
      );
      expect(deniedAnchorId, 'the rebuilt denied reply anchor is the journal wire id, not a synthesized history id')
        .not.toMatch(/^history:/);

      // ---- Retry the newest denied reply: it parks on the same approval. ---------------------
      const retryTurn = await chatTurnFrom(
        page,
        agentOrigin,
        serviceUrl,
        headers,
        async () => {
          await assistantReplyRoot(page, 1).getByRole('button', { name: 'Retry', exact: true }).click();
        },
        'The newest-leaf Retry candidate that parks on approval',
      );
      expect(retryTurn.status, 'the Retry candidate is accepted as a stream').toBe(200);
      expectWellFormedAguiStream(retryTurn.stream, 'The newest-leaf Retry parked candidate');
      const retryPark = expectInterruptingPark(
        retryTurn.stream, 'The newest-leaf Retry candidate approval park', APPROVAL_TOOL, expectedSummary.message,
      );
      expect(retryPark.identity.threadId, 'the Retry candidate stays in the conversation').toBe(threadId);
      const retryRunId = retryPark.identity.durableRunId;
      expect(retryRunId, 'the Retry candidate is a fresh run').not.toBe(prefixRunId);
      expect(retryRunId, 'the Retry candidate is never the old denied reply run').not.toBe(tryOnRunId);
      const retryAdmission = singleBranchAdmissionOf(retryTurn.requestBody);
      expect(typeof retryAdmission.turnId === 'string' && retryAdmission.turnId.length > 0,
        'the Retry candidate carries a non-empty turnId').toBe(true);
      expect(retryAdmission.expectedRevision, 'the Retry candidate uses the pre-admission revision')
        .toBe(historyBeforeRetry.transcriptRevision);
      expect(retryAdmission.retryTarget, 'the Retry request anchors the newest denied reply')
        .toEqual({ version: 1, targetAssistantId: deniedAnchorId });
      expect(retryAdmission.editTarget, 'the Retry request is not an Edit').toBeUndefined();
      expect(retryAdmission.trailingUserTexts, 'Retry admits no new user occurrence').toEqual([]);

      const retryGate = await renderedStartVtoGate(
        page, 'The Retry candidate approval turn', expectedSummary.message,
      );
      const retryApproval = await waitForPendingApproval(
        page.request,
        serviceUrl,
        headers,
        retryPark.interrupts[0].id,
        {
          timeout: AGENT_APPROVAL_ROW_WAIT_MS,
          description: 'The Retry candidate approval must remain an unresolved pending row',
        },
      );
      expect(retryApproval.runId, 'the unresolved approval belongs to the Retry candidate').toBe(retryRunId);
      expect(retryApproval.toolName, 'the unresolved approval gates start_vto').toBe(APPROVAL_TOOL);

      // While parked, the old reply remains canonical and Edit/Retry are unavailable.
      const historyWhileParked = await readThreadHistory(page.request, serviceUrl, headers, threadId);
      expect(historyWhileParked.transcriptRevision, 'Retry admission does not advance the transcript revision')
        .toBe(historyBeforeRetry.transcriptRevision);
      expect(historyWhileParked.entries, 'Retry admission leaves the canonical transcript byte-identical')
        .toEqual(historyBeforeRetry.entries);
      await expect.poll(async () => (await renderedRootReplies(page))
        .some((reply) => reply.text === deniedReplyText), {
        timeout: SINGLE_BRANCH_UI_WAIT_MS,
        intervals: [250, 500, 1_000],
      }).toBe(true);
      await expectReplyActionsUnavailable(page);
      await expectSingleBranchReplyControls(page, 'The parked newest-leaf Retry candidate');

      // ---- Deny the Retry candidate: the server cancels it as retry_denied. -----------------
      const retryDenyTurn = await pressDeny(
        page, agentOrigin, serviceUrl, headers, retryGate.gate,
        'The Deny decision on the newest-leaf Retry candidate',
      );
      expect(retryDenyTurn.status, 'the Retry candidate Deny continuation is accepted as a stream').toBe(200);
      const retryDenyAnswers = expectCoveredResume(
        retryDenyTurn, threadId, retryPark.interrupts, 'The Deny decision on the Retry candidate',
      );
      expect(retryDenyAnswers[0].payload, 'the Retry Deny sends the S1 approved:false answer')
        .toEqual({ approved: false });
      const rejectedPage = await waitForAgentRunPage(
        page.request,
        serviceUrl,
        headers,
        retryRunId,
        (candidate) => candidate.terminal && candidate.status === 'cancelled'
          && candidate.events.length > 0
          && candidate.events[candidate.events.length - 1].kind === 'RUN_FINISHED',
        {
          timeout: AGENT_RUN_TERMINAL_WAIT_MS,
          description: 'the Deny must atomically cancel the Retry candidate without activation',
        },
      );
      expect(rejectedPage.status, 'the denied Retry candidate is terminal cancelled').toBe('cancelled');
      const rejectedEvents = wireEventsOf(rejectedPage);
      expect(rejectedEvents.filter((event) => event.type === 'RUN_ERROR'),
        'the denied Retry candidate has no RUN_ERROR').toEqual([]);
      const deniedRead = await page.request.post(agentURLOf(serviceUrl, `/runs/${retryRunId}/cancel`), {
        headers,
        timeout: AGENT_READ_TIMEOUT_MS,
      });
      expect(deniedRead.status(), 'the idempotent cancel read of the denied candidate answers 200').toBe(200);
      expect(await deniedRead.json(), 'the server recorded the Deny as retry_denied with no pending work')
        .toMatchObject({
          run_id: retryRunId,
          status: 'cancelled',
          terminal: true,
          outcome: 'already_cancelled',
          stop_reason: 'retry_denied',
          error_code: null,
        });
      const historyAfterRetryDeny = await readThreadHistory(page.request, serviceUrl, headers, threadId);
      expect(historyAfterRetryDeny.transcriptRevision, 'a denied Retry leaves the revision unchanged')
        .toBe(historyBeforeRetry.transcriptRevision);
      expect(historyAfterRetryDeny.entries, 'a denied Retry leaves the old reply canonical and byte-identical')
        .toEqual(historyBeforeRetry.entries);
      await expect.poll(async () => (await renderedRootReplies(page)).map((reply) => reply.text), {
        timeout: SINGLE_BRANCH_UI_WAIT_MS,
        intervals: [250, 500, 1_000],
      }).toEqual([prefixReplyText, deniedReplyText]);
      await expectRenderedTranscript(page, [
        { role: 'user', text: RETRY_PREFIX_PROMPT },
        { role: 'assistant', text: prefixReplyText },
        { role: 'user', text: tryOnSentence },
        { role: 'assistant', text: deniedReplyText },
      ], 'The conversation after the Retry Deny rollback');
      await expectNewestRetryOnly(page, 'The conversation after the Retry Deny rollback');
      await expectSingleBranchReplyControls(page, 'The conversation after the Retry Deny rollback');

      // ---- A new delegated turn becomes the newest reply, then its Retry is explicitly stopped.
      const wardrobe = await completedOrdinaryTurn(
        page, agentOrigin, serviceUrl, headers, RETRY_STOP_PROMPT,
        'The delegated ordinary turn used for the Retry Stop rollback',
      );
      const wardrobeRunId = wardrobe.identity.durableRunId;
      expect(wardrobe.identity.threadId, 'the delegated turn remains in the same conversation').toBe(threadId);
      expect(wardrobeRunId, 'the delegated turn is a new canonical reply run').not.toBe(tryOnRunId);
      let historyBeforeStop = await readThreadHistory(page.request, serviceUrl, headers, threadId);
      const wardrobeReplyText = historyReplyText(historyBeforeStop, wardrobeRunId);
      expect(wardrobeReplyText.length, 'the delegated reply has committed root text').toBeGreaterThan(0);
      await expect.poll(async () => (await renderedRootReplies(page)).map((reply) => reply.text), {
        timeout: SINGLE_BRANCH_UI_WAIT_MS,
        intervals: [250, 500, 1_000],
      }).toEqual([prefixReplyText, deniedReplyText, wardrobeReplyText]);
      await expectRenderedTranscript(page, [
        { role: 'user', text: RETRY_PREFIX_PROMPT },
        { role: 'assistant', text: prefixReplyText },
        { role: 'user', text: tryOnSentence },
        { role: 'assistant', text: deniedReplyText },
        { role: 'user', text: RETRY_STOP_PROMPT },
        { role: 'assistant', text: wardrobeReplyText },
      ], 'The three-reply conversation before the Retry Stop');
      await expectSingleBranchReplyControls(page, 'The three-reply conversation before the Retry Stop');
      await expectNewestRetryOnly(page, 'The three-reply conversation before the Retry Stop');
      // The terminal reload keeps the journal row for this current run, so its newest root
      // visible reply is anchored by the final root TEXT_MESSAGE_CONTENT wire messageId.
      await reloadAndOpenStylist(page, SINGLE_BRANCH_UI_WAIT_MS);
      historyBeforeStop = await readThreadHistory(page.request, serviceUrl, headers, threadId);
      expect(historyReplyText(historyBeforeStop, wardrobeRunId), 'the reloaded delegated reply stays canonical history')
        .toBe(wardrobeReplyText);
      await expectRenderedTranscript(page, [
        { role: 'user', text: RETRY_PREFIX_PROMPT },
        { role: 'assistant', text: prefixReplyText },
        { role: 'user', text: tryOnSentence },
        { role: 'assistant', text: deniedReplyText },
        { role: 'user', text: RETRY_STOP_PROMPT },
        { role: 'assistant', text: wardrobeReplyText },
      ], 'The reloaded three-reply conversation before the Retry Stop');
      await expectSingleBranchReplyControls(page, 'The reloaded three-reply conversation before the Retry Stop');
      await expectNewestRetryOnly(page, 'The reloaded three-reply conversation before the Retry Stop');
      const wardrobeJournal = await readAgentRunPage(
        page.request, serviceUrl, wardrobeRunId, headers, 0,
      );
      const wardrobeAnchorId = newestRootVisibleReplyWireId(
        wireEventsOf(wardrobeJournal), 'The completed delegated reply journal at Retry Stop',
      );
      expect(wardrobeAnchorId, 'the rebuilt delegated reply anchor is the journal wire id, not a synthesized history id')
        .not.toMatch(/^history:/);

      const observedStreamBaseline = await stopStreamRecordCount(page);
      const retryAccepted = page.waitForResponse(
        agentResponseMatcher(agentOrigin, { method: 'POST', path: '/chat' }),
      );
      await assistantReplyRoot(page, 2).getByRole('button', { name: 'Retry', exact: true }).click();
      const retryResponse = await retryAccepted;
      expect(retryResponse.status(), 'the Retry candidate whose immediate Stop attempt follows is accepted as a stream').toBe(200);
      const stopRetryAdmission = singleBranchAdmissionOf(requestBodyOf(retryResponse));
      expect(typeof stopRetryAdmission.turnId === 'string' && stopRetryAdmission.turnId.length > 0,
        'the stopped Retry candidate carries a non-empty turnId').toBe(true);
      const protocolRequestRunId = clientRunIdFromRunAgentInput(requestBodyOf(retryResponse));
      expect(protocolRequestRunId, 'the accepted Retry POST /chat carries its non-empty AG-UI protocol runId')
        .not.toBe('');
      expect(stopRetryAdmission.expectedRevision, 'the stopped Retry candidate sends the pre-admission revision')
        .toBe(historyBeforeStop.transcriptRevision);
      expect(stopRetryAdmission.retryTarget, 'the stopped Retry candidate anchors the newest delegated reply')
        .toEqual({ version: 1, targetAssistantId: wardrobeAnchorId });
      expect(stopRetryAdmission.editTarget, 'the stopped Retry request is not an Edit').toBeUndefined();
      expect(stopRetryAdmission.trailingUserTexts, 'the stopped Retry candidate admits no new user occurrence')
        .toEqual([]);
      const stoppedRetryStream = retryResponse.text();
      stoppedRetryStream.catch(() => undefined);

      const stopControl = page.getByRole('button', { name: 'Stop generating', exact: true });
      const stopAttempt = await raceOfficialStopAttempt(
        page,
        agentOrigin,
        serviceUrl,
        headers,
        stopControl,
        stoppedRetryStream,
        traffic,
        observedStreamBaseline,
        'The newest-leaf Retry Stop attempt',
      );
      const stopDecision: StopCancelDecision = stopAttempt.decision;
      const stoppedRetryRunId = stopDecision.runId;
      expect(stoppedRetryRunId, 'the stopped candidate is not the canonical delegated reply run')
        .not.toBe(wardrobeRunId);
      let afterStopReplies: readonly string[];
      let afterStopAssistantRunIds: readonly string[];
      let candidateReplyText = '';
      if (stopDecision.kind === 'cancelled') {
        // ---- The official Stop won and durably cancelled the active Retry candidate. -----
        const stoppedPage = await waitForAgentRunPage(
          page.request,
          serviceUrl,
          headers,
          stoppedRetryRunId,
          (candidate) => candidate.terminal && candidate.status === 'cancelled'
            && candidate.events.length > 0
            && candidate.events[candidate.events.length - 1].kind === 'RUN_FINISHED',
          {
            timeout: AGENT_RUN_TERMINAL_WAIT_MS,
            description: 'the stopped Retry candidate must commit its cancelled root terminator',
          },
        );
        const stoppedEvents = wireEventsOf(stoppedPage);
        expect(
          stopCancelJournalViolations(stopDecision, {
            runId: stoppedPage.runId,
            status: stoppedPage.status,
            terminal: stoppedPage.terminal,
            lastSeq: stoppedPage.lastSeq,
            events: stoppedEvents,
          }, 'The cancelled Retry candidate'),
          'the cancelled Stop branch is the declared cancelled journal with its real last_seq',
        ).toEqual([]);
        expect(stoppedPage.status, 'the stopped Retry candidate is terminal cancelled').toBe('cancelled');
        expect(stoppedEvents.filter((event) => event.type === 'RUN_ERROR'),
          'the stopped Retry candidate is not a failed reply').toEqual([]);

        const historyAfterStop = await readThreadHistory(page.request, serviceUrl, headers, threadId);
        expect(historyAfterStop.transcriptRevision, 'stopping the Retry candidate leaves the revision unchanged')
          .toBe(historyBeforeStop.transcriptRevision);
        expect(historyAfterStop.entries, 'stopping the Retry candidate leaves the old reply canonical, byte-identical')
          .toEqual(historyBeforeStop.entries);
        await expect.poll(async () => (await renderedRootReplies(page)).map((reply) => reply.text), {
          timeout: SINGLE_BRANCH_UI_WAIT_MS,
          intervals: [250, 500, 1_000],
        }).toEqual([prefixReplyText, deniedReplyText, wardrobeReplyText]);
        afterStopReplies = [prefixReplyText, deniedReplyText, wardrobeReplyText];
        afterStopAssistantRunIds = [...new Set(historyAfterStop.entries
          .filter((entry) => entry.message.role === 'assistant')
          .map((entry) => entry.runId))];
        await expectRenderedTranscript(page, [
          { role: 'user', text: RETRY_PREFIX_PROMPT },
          { role: 'assistant', text: prefixReplyText },
          { role: 'user', text: tryOnSentence },
          { role: 'assistant', text: deniedReplyText },
          { role: 'user', text: RETRY_STOP_PROMPT },
          { role: 'assistant', text: wardrobeReplyText },
        ], 'The conversation after the Retry Stop rollback');
      } else {
        // ---- A clicked Stop returned already_terminal, or the stream completed before the click (#547). ----
        // Either positive branch already proves terminal success; no cancel response is invented
        // for the no-click completion path.
        const successPage = await readAgentRunPage(
          page.request, serviceUrl, stoppedRetryRunId, headers, 0,
        );
        const successEvents = wireEventsOf(successPage);
        expect(
          stopCancelJournalViolations(stopDecision, {
            runId: successPage.runId,
            status: successPage.status,
            terminal: successPage.terminal,
            lastSeq: successPage.lastSeq,
            events: successEvents,
          }, 'The successful Retry candidate'),
          'the terminal-success branch is the declared success journal with its real last_seq',
        ).toEqual([]);
        const historyAfterStop = await readThreadHistory(page.request, serviceUrl, headers, threadId);
        expect(historyAfterStop.transcriptRevision,
          'successful Retry activation after the Stop race advances the revision exactly once')
          .toBe(String(successfulRetryTranscriptRevision(historyBeforeStop.transcriptRevision)));
        expect(historyUserTexts(historyAfterStop),
          'the successful Retry candidate keeps the three user prompts once and unchanged')
          .toEqual([RETRY_PREFIX_PROMPT, tryOnSentence, RETRY_STOP_PROMPT]);
        expect(historyAfterStop.entries.filter((entry) => entry.message.role === 'user'),
          'the successful Retry candidate admits no duplicate parent user occurrence').toHaveLength(3);
        afterStopAssistantRunIds = [...new Set(historyAfterStop.entries
          .filter((entry) => entry.message.role === 'assistant')
          .map((entry) => entry.runId))];
        expect(afterStopAssistantRunIds,
          'successful Retry activation installs the candidate run in place of the retired newest reply')
          .toEqual([prefixRunId, tryOnRunId, stoppedRetryRunId]);
        expect(historyReplyText(historyAfterStop, prefixRunId),
          'the older prefix reply is byte-identical after the successful Retry activation')
          .toBe(prefixReplyText);
        expect(historyReplyText(historyAfterStop, tryOnRunId),
          'the denied reply is byte-identical after the successful Retry activation')
          .toBe(deniedReplyText);
        candidateReplyText = historyReplyText(historyAfterStop, stoppedRetryRunId);
        expect(candidateReplyText.length, 'the activated Retry candidate has a visible committed root reply')
          .toBeGreaterThan(0);
        expect(assistantHistoryPresentsRetiredReply(historyAfterStop, {
          runId: wardrobeRunId,
          replyText: wardrobeReplyText,
          survivingReplyTexts: [prefixReplyText, deniedReplyText, candidateReplyText],
        }), 'no assistant-owned canonical entry still presents the retired wardrobe reply run or content').toBe(false);
        expect(historyAfterStop.operations, 'the swapped single branch still permits send, Edit and Retry')
          .toEqual({ send: true, edit: true, retry: true });
        await expectRetiredRun(page, serviceUrl, headers, wardrobeRunId, threadId,
          historyAfterStop.transcriptRevision, 'application/json',
          'the retired wardrobe reply after the successful Retry activation');
        await expectRetiredRun(page, serviceUrl, headers, wardrobeRunId, threadId,
          historyAfterStop.transcriptRevision, 'text/event-stream',
          'the retired wardrobe reply after the successful Retry activation (SSE)');
        await expect.poll(async () => (await renderedRootReplies(page)).map((reply) => reply.text), {
          timeout: SINGLE_BRANCH_UI_WAIT_MS,
          intervals: [250, 500, 1_000],
        }).toEqual([prefixReplyText, deniedReplyText, candidateReplyText]);
        afterStopReplies = [prefixReplyText, deniedReplyText, candidateReplyText];
        await expectRenderedTranscript(page, [
          { role: 'user', text: RETRY_PREFIX_PROMPT },
          { role: 'assistant', text: prefixReplyText },
          { role: 'user', text: tryOnSentence },
          { role: 'assistant', text: deniedReplyText },
          { role: 'user', text: RETRY_STOP_PROMPT },
          { role: 'assistant', text: candidateReplyText },
        ], 'The conversation after the successful Retry activation');
      }
      expect(stopCancelSettledViolations({
        mode: stopDecision.kind === 'cancelled' ? 'cancelled' : 'retry-activated',
        candidateRunId: stoppedRetryRunId,
        repliesBefore: [prefixReplyText, deniedReplyText, wardrobeReplyText],
        repliesAfter: afterStopReplies,
        assistantRunIdsBefore: [prefixRunId, tryOnRunId, wardrobeRunId],
        assistantRunIdsAfter: afterStopAssistantRunIds,
        candidateReplyText,
      }), 'the settled Retry Stop race shows exactly its contract-legal canonical and rendered state').toEqual([]);
      await expectNoDangerBanner(page, 'The conversation after the Retry Stop decision');
      await waitForStopCancelControlsSettled(page, 'The settled Retry Stop race restores the surface controls');
      await expectNewestRetryOnly(page, 'The conversation after the Retry Stop decision');
      await expectSingleBranchReplyControls(page, 'The conversation after the Retry Stop decision');

      // Neither the Retry Deny nor the Stop-attempt decision is a dispatch: the Service's own
      // reads agree that no generation was written and no credit moved despite the seeded outfit.
      // In the successful Retry branch the activated reply is the delegated ordinary reply above,
      // never a VTO generation.
      const generationsAfter = await listGenerations(page, serviceUrl, headers);
      for (const generation of generationsAfter.generations) {
        captured.push({ kind: 'outfit_generation', id: generation.id });
      }
      expect(generationsAfter.total, 'the Deny and Stop-attempt decisions dispatch no VTO generation').toBe(0);
      expect(await dailyCredits(page, serviceUrl, headers), 'the Deny and Stop-attempt decisions spend no credit')
        .toBe(baselineCredits);
      expect((await readOutfit(page, serviceUrl, headers, outfit.id)).generationCount,
        'the seeded outfit keeps no generation row across the denied and stopped Retry attempts').toBe(0);

      productResult = 'passed';
    } finally {
      traffic.stop();
    }
  });
});

// ---------------------------------------------------------------------------------------------
// Server-backed chat sessions (#517): one account, two signed-in browser contexts.
//
// The deployed Client and Agent are both black boxes here. The first admitted turn creates
// the conversation row; the other context discovers it through the real owner-scoped list;
// inline Rename (CAS) and the official Delete chat Dialog cross the real boundaries; the
// deleted conversation's detail, history and journal reads answer the flat 404; and the
// chat attachment and wardrobe item created by the attempt still resolve afterwards.
// ---------------------------------------------------------------------------------------------

const SESSION_SCENARIO_TIMEOUT_MS = 900_000;
const SESSION_UI_WAIT_MS = 120_000;
const SESSION_FIRST_PROMPT = 'Describe this attached garment photo in one sentence and do not call any tools.';
const SESSION_RENAMED_TITLE = 'Shared outfit notes';

interface ChatThreadSummary {
  readonly thread_id: string;
  readonly title: string;
  readonly title_source: string;
  readonly title_version: number;
  readonly latest_run: { readonly run_id: string; readonly status: string; readonly terminal: boolean } | null;
}

interface ChatDeletionReceipt {
  readonly thread_id: string;
  readonly cleanup: { readonly state: string; readonly retryable: boolean; readonly next_retry_at: string | null };
}

function cleanupLabelFor(state: unknown): string {
  if (state === 'failed') return 'Cleanup failed';
  if (state === 'waiting_retention') return 'Cleanup scheduled';
  return 'Cleanup pending';
}

async function listChatThreads(
  page: Page,
  serviceUrl: string,
  headers: Record<string, string>,
): Promise<ChatThreadSummary[]> {
  const response = await page.request.get(agentURLOf(serviceUrl, '/threads?limit=50'), {
    headers: { ...headers, Accept: 'application/json' },
    timeout: AGENT_READ_TIMEOUT_MS,
  });
  expect(response.status(), 'GET /chat/threads must list the signed-in account conversations').toBe(200);
  const body: unknown = await response.json();
  if (!recordOf(body) || !Array.isArray(body.threads)) {
    throw new Error('GET /chat/threads answered a malformed thread page');
  }
  const threads = body.threads as ChatThreadSummary[];
  expect(
    threads.every((thread) => recordOf(thread) && typeof thread.thread_id === 'string' && typeof thread.title === 'string'),
    'every GET /chat/threads row carries a thread_id and a title',
  ).toBe(true);
  return threads;
}

async function expectDeletedThreadNotFound(
  page: Page,
  serviceUrl: string,
  headers: Record<string, string>,
  path: string,
): Promise<void> {
  const response = await page.request.get(agentURLOf(serviceUrl, path), {
    headers: { ...headers, Accept: 'application/json' },
    timeout: AGENT_READ_TIMEOUT_MS,
  });
  expect(response.status(), `GET /chat${path} after the confirmed delete answers 404`).toBe(404);
  expect(
    await response.json(),
    `GET /chat${path} after the confirmed delete answers the flat not_found body`,
  ).toEqual({ error: 'not_found' });
}

test.describe('Chat sessions share one account conversation across signed-in contexts with rename, delete and preserved assets @regression @full-stack', () => {
  // Real model invocation, a paid auto-tagging task and an uploaded chat attachment: no retry.
  test.describe.configure({ retries: 0 });
  useAgentChatAttempt({ deleteOwnedAccountAfterTeardown: true });

  test('shares a conversation across two signed-in contexts, renames it, deletes it and preserves images and wardrobe', async ({ page, browser, workerAccount }) => {
    test.setTimeout(SESSION_SCENARIO_TIMEOUT_MS);

    const serviceUrl = requireEnvironment('E2E_SERVICE_URL');
    const serviceJson = serviceJsonFor(serviceUrl);
    const agentOrigin = agentOriginOf(serviceUrl);
    const headers = serviceHeaders(authorization);

    const capabilities = await page.request.get(agentURLOf(serviceUrl, '/capabilities'), {
      headers: { ...headers, Accept: 'application/json' },
      timeout: AGENT_READ_TIMEOUT_MS,
    });
    expect(capabilities.status(), 'GET /chat/capabilities must answer before the session scenario').toBe(200);
    const capabilitiesBody: unknown = await capabilities.json();
    expect(
      capabilitiesBody,
      'the deployed Agent must advertise the serving conversations capability',
    ).toMatchObject({ conversations: { version: 1, enabled: true } });

    const garment = await uploadTaggedGarment(page, serviceUrl, serviceJson, headers);
    captured.push({ kind: 'wardrobe_item', id: garment.id });
    const garmentDetail = await waitForWardrobeItemReady(
      page,
      serviceUrl,
      headers,
      garment.id,
      'The session wardrobe item',
    );
    const garmentImage = primaryImageOf(garmentDetail, 'The session wardrobe item');

    await openStylist(page);
    const traffic = recordAgentTraffic(page, agentOrigin);
    let secondContext: BrowserContext | undefined;
    try {
      // ---- First ordinary turn in a fresh unsaved draft: its admission creates the row. ----
      const first = await sendAttachedImageTurn(
        page,
        agentOrigin,
        serviceUrl,
        serviceJson,
        headers,
        SESSION_FIRST_PROMPT,
        'The session first ordinary image turn',
      );
      const chatImageId = first.imageId;
      expectWellFormedAguiStream(first.turn.stream, 'The first session protocol run');
      const firstIdentity = protocolIdentityOf(first.turn.stream, 'The first session protocol run');
      const threadId = firstIdentity.threadId;
      const runId = firstIdentity.durableRunId;
      const firstPage = await waitForAgentRunPage(
        page.request,
        serviceUrl,
        headers,
        runId,
        (candidate) => candidate.terminal && candidate.events.length > 0
          && candidate.events[candidate.events.length - 1].kind === 'RUN_FINISHED',
        {
          timeout: AGENT_RUN_TERMINAL_WAIT_MS,
          description: 'The first session turn must reach its terminal status',
        },
      );
      expect(
        ['succeeded', 'succeeded_with_tool_errors'],
        'the first ordinary session turn reaches a successful terminal status',
      ).toContain(firstPage.status);
      await expect.poll(async () => {
        const replies = await renderedRootReplies(page);
        return replies.length === 1 && replies[0].text.length > 0;
      }, { timeout: SESSION_UI_WAIT_MS, intervals: [250, 500, 1_000] }).toBe(true);
      const replyText = (await renderedRootReplies(page))[0].text;

      let thread: ChatThreadSummary | undefined;
      await expect.poll(async () => {
        thread = (await listChatThreads(page, serviceUrl, headers))
          .find((candidate) => candidate.thread_id === threadId);
        return thread?.latest_run?.status ?? null;
      }, { timeout: SESSION_UI_WAIT_MS, intervals: [250, 500, 1_000] })
        .toEqual(expect.stringMatching(/^succeeded/));
      if (thread === undefined) throw new Error('The admitted conversation is missing from GET /chat/threads');
      expect(thread.title_source, 'the first admitted turn stores an automatic title').toBe('auto');
      expect(thread.title_version, 'the new conversation starts at title version 1').toBe(1);
      expect(thread.title.length, 'the automatic title is non-empty').toBeGreaterThan(0);
      const initialTitle = thread.title;
      await expect(
        stylistLayer(page).getByRole('heading', { name: initialTitle, level: 3, exact: true }),
        'the first context shows the admitted conversation title',
      ).toHaveText(initialTitle, { timeout: SESSION_UI_WAIT_MS });
      const pageOneChats = page.getByRole('list', { name: 'Chats' });
      await expect(
        pageOneChats.getByRole('button', { name: initialTitle, exact: true }),
        'the first context lists the newly admitted conversation',
      ).toHaveCount(1, { timeout: SESSION_UI_WAIT_MS });

      // ---- A second signed-in browser context of the same account sees the conversation. ----
      const viewport = page.viewportSize();
      secondContext = await browser.newContext({
        baseURL: new URL(page.url()).origin,
        ...(viewport === null ? {} : { viewport: { width: viewport.width, height: viewport.height } }),
      });
      const secondPage = await secondContext.newPage();
      await login(secondPage, workerAccount);
      await openStylist(secondPage);
      const secondChats = secondPage.getByRole('list', { name: 'Chats' });
      await expect(
        secondChats.getByRole('button', { name: initialTitle, exact: true }),
        'the second signed-in context lists the same newly admitted conversation',
      ).toHaveCount(1, { timeout: SESSION_UI_WAIT_MS });
      await expect(
        stylistLayer(secondPage).getByRole('heading', { name: initialTitle, level: 3, exact: true }),
        'the second context selects the shared conversation',
      ).toHaveText(initialTitle, { timeout: SESSION_UI_WAIT_MS });
      await expect.poll(
        async () => (await renderedRootReplies(secondPage)).map((reply) => reply.text),
        { timeout: SESSION_UI_WAIT_MS, intervals: [250, 500, 1_000] },
      ).toEqual([replyText]);
      expect(
        (await listChatThreads(secondPage, serviceUrl, headers)).filter((candidate) => candidate.thread_id === threadId),
        'the second context reads the one owner-scoped conversation row',
      ).toHaveLength(1);

      // ---- Rename on the first context: row ellipsis → inline Rename → Save (title CAS). -----
      const replyBeforeRename = historyReplyText(
        await readThreadHistory(page.request, serviceUrl, headers, threadId),
        runId,
      );
      expect(replyBeforeRename.length, 'the canonical history holds the first reply before rename').toBeGreaterThan(0);
      await page.getByRole('button', { name: `Chat actions for ${initialTitle}`, exact: true }).click();
      await page.getByRole('menuitem', { name: 'Rename', exact: true }).click();
      const renameInput = page.getByRole('textbox', { name: 'Chat title', exact: true });
      await expect(renameInput, 'row Rename opens the inline Chat title editor').toBeVisible();
      await expect(renameInput, 'the inline editor starts with the automatic title').toHaveValue(initialTitle);
      await renameInput.fill(SESSION_RENAMED_TITLE);
      const renameAccepted = page.waitForResponse(
        agentResponseMatcher(agentOrigin, { method: 'PATCH', path: `/chat/threads/${threadId}` }),
      );
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      const renameResponse = await renameAccepted;
      expect(renameResponse.status(), 'the inline rename PATCH is admitted').toBe(200);
      expect(
        renameResponse.request().postDataJSON(),
        'the inline rename carries the listed title_version in its CAS body',
      ).toEqual({ title: SESSION_RENAMED_TITLE, expected_title_version: thread.title_version });
      const renamedBody: unknown = await renameResponse.json();
      expect(renamedBody).toMatchObject({
        thread: {
          thread_id: threadId,
          title: SESSION_RENAMED_TITLE,
          title_source: 'manual',
          title_version: thread.title_version + 1,
        },
      });
      await expect(
        stylistLayer(page).getByRole('heading', { name: SESSION_RENAMED_TITLE, level: 3, exact: true }),
        'the first context paints the manual title',
      ).toHaveText(SESSION_RENAMED_TITLE, { timeout: SESSION_UI_WAIT_MS });
      await expect(
        page.getByRole('button', { name: `Chat actions for ${SESSION_RENAMED_TITLE}`, exact: true }),
        'the first list row carries the renamed title after the PATCH',
      ).toHaveCount(1, { timeout: SESSION_UI_WAIT_MS });
      const renamedSummary = (await listChatThreads(page, serviceUrl, headers))
        .find((candidate) => candidate.thread_id === threadId);
      expect(renamedSummary?.title, 'the server list returns the renamed title to every device').toBe(SESSION_RENAMED_TITLE);
      expect(renamedSummary?.title_source).toBe('manual');
      expect(renamedSummary?.title_version).toBe(thread.title_version + 1);
      expect(
        historyReplyText(await readThreadHistory(page.request, serviceUrl, headers, threadId), runId),
        'rename leaves the canonical transcript unchanged',
      ).toBe(replyBeforeRename);

      // ---- The other context reads the rename through its own authoritative list/detail read.
      await secondPage.getByRole('button', { name: 'Refresh chats', exact: true }).click();
      await expect(
        secondChats.getByRole('button', { name: SESSION_RENAMED_TITLE, exact: true }),
        'the second context lists the renamed conversation after its list refresh',
      ).toHaveCount(1, { timeout: SESSION_UI_WAIT_MS });
      await expect(secondChats.getByRole('button', { name: initialTitle, exact: true })).toHaveCount(0);
      await secondChats.getByRole('button', { name: SESSION_RENAMED_TITLE, exact: true }).click();
      await expect(
        stylistLayer(secondPage).getByRole('heading', { name: SESSION_RENAMED_TITLE, level: 3, exact: true }),
        'selecting the renamed row re-reads the detail and shows the new title',
      ).toHaveText(SESSION_RENAMED_TITLE, { timeout: SESSION_UI_WAIT_MS });
      await expect.poll(
        async () => (await renderedRootReplies(secondPage)).map((reply) => reply.text),
        { timeout: SESSION_UI_WAIT_MS, intervals: [250, 500, 1_000] },
      ).toEqual([replyText]);

      // ---- Official row menu → Delete chat confirmation Dialog → Cancel, then confirm. --------
      await page.getByRole('button', { name: `Chat actions for ${SESSION_RENAMED_TITLE}`, exact: true }).click();
      await page.getByRole('menuitem', { name: 'Delete', exact: true }).click();
      const dialog = page.getByRole('dialog');
      await expect(dialog, 'row Delete opens the official confirmation Dialog').toBeVisible();
      await expect(dialog).toContainText('Delete this chat?');
      await expect(dialog).toContainText(
        `“${SESSION_RENAMED_TITLE}” will be removed from your chats on all your signed-in devices and can’t be reopened.`,
      );
      await expect(dialog).toContainText(
        'Messages and reply history are removed from AnyWear’s chat records. Limited internal safety and audit records may be kept. Uploaded images, wardrobe items and actions that already completed are not deleted or undone.',
      );
      await expect(dialog).toContainText('If cleanup doesn’t finish, a notice with Retry will appear in Chats.');
      await expect(dialog).not.toContainText('permanently erased');
      await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
      await expect(dialog).toHaveCount(0);
      expect(
        traffic.requests.filter((request) => request.method === 'DELETE'),
        'cancelling the Delete chat Dialog sends no DELETE',
      ).toEqual([]);
      await expect(
        page.getByRole('button', { name: `Chat actions for ${SESSION_RENAMED_TITLE}`, exact: true }),
        'cancelling the Delete chat Dialog keeps the row',
      ).toHaveCount(1);

      await page.getByRole('button', { name: `Chat actions for ${SESSION_RENAMED_TITLE}`, exact: true }).click();
      await page.getByRole('menuitem', { name: 'Delete', exact: true }).click();
      const confirmedDialog = page.getByRole('dialog');
      await expect(confirmedDialog).toBeVisible();
      const deleteAccepted = page.waitForResponse(
        agentResponseMatcher(agentOrigin, { method: 'DELETE', path: `/chat/threads/${threadId}` }),
      );
      await confirmedDialog.getByRole('button', { name: 'Delete chat', exact: true }).click();
      const deleteResponse = await deleteAccepted;
      expect(deleteResponse.status(), 'the confirmed Delete chat is admitted').toBe(200);
      const deleteBody: unknown = await deleteResponse.json();
      expect(deleteBody).toMatchObject({ thread_id: threadId, deleted: true, outcome: 'deleted' });
      if (!recordOf(deleteBody) || !recordOf(deleteBody.cleanup)) {
        throw new Error('The DELETE answer carries no cleanup object');
      }
      expect(typeof deleteBody.deleted_at, 'the DELETE answer names its deletion instant').toBe('string');
      const cleanup = deleteBody.cleanup;
      expect(
        ['pending_cleanup', 'waiting_retention', 'failed', 'complete'],
        'the DELETE reports one of the published cleanup states',
      ).toContain(cleanup.state);
      expect(typeof cleanup.retryable, 'the DELETE cleanup carries the retryable boolean').toBe('boolean');
      if (cleanup.state === 'complete') {
        expect(cleanup.next_retry_at, 'a complete cleanup carries no next retry').toBeNull();
        expect(cleanup.retryable, 'a complete cleanup is not retryable').toBe(false);
      } else {
        expect(cleanup.next_retry_at, 'an unresolved cleanup names its next retry instant')
          .toEqual(expect.any(String));
        expect(cleanup.retryable, 'only a failed cleanup is retryable').toBe(cleanup.state === 'failed');
      }

      await expect(
        page.getByText('Chat deleted. Uploaded images and wardrobe items were not deleted.', { exact: true }),
        'the successful delete shows its truthful success copy',
      ).toBeVisible({ timeout: SESSION_UI_WAIT_MS });
      await expect(
        page.getByRole('list', { name: 'Chats' }).getByRole('button', { name: SESSION_RENAMED_TITLE, exact: true }),
        'the confirmed delete removes the row from the deleting context list',
      ).toHaveCount(0, { timeout: SESSION_UI_WAIT_MS });
      await secondPage.getByRole('button', { name: 'Refresh chats', exact: true }).click();
      await expect(
        secondChats.getByRole('button', { name: SESSION_RENAMED_TITLE, exact: true }),
        'the confirmed delete removes the row from the other context list on its next authoritative read',
      ).toHaveCount(0, { timeout: SESSION_UI_WAIT_MS });
      expect(
        (await listChatThreads(page, serviceUrl, headers)).map((candidate) => candidate.thread_id),
        'the confirmed delete removes the conversation from the authoritative owner list',
      ).not.toContain(threadId);

      // ---- Stale conversation-scoped access is the same flat 404 after the tombstone. --------
      await expectDeletedThreadNotFound(page, serviceUrl, headers, `/threads/${threadId}`);
      await expectDeletedThreadNotFound(page, serviceUrl, headers, `/threads/${threadId}/messages?limit=50`);
      await expectDeletedThreadNotFound(
        page,
        serviceUrl,
        headers,
        `/runs/${encodeURIComponent(runId)}/events?after_seq=0`,
      );

      // ---- The cleanup footer renders the exact owner receipt response the Client read. --------
      const cleanupIssuesButton = page.getByRole('button', { name: 'Cleanup issues', exact: true });
      await expect(cleanupIssuesButton).toBeVisible();
      const cleanupRead = page.waitForResponse(
        agentResponseMatcher(agentOrigin, { method: 'GET', path: '/chat/deletions' }),
        { timeout: SESSION_UI_WAIT_MS },
      );
      await cleanupIssuesButton.click();
      const cleanupResponse = await cleanupRead;
      expect(cleanupResponse.status(), 'the Cleanup issues footer reads the owner receipt list').toBe(200);
      const cleanupBody: unknown = await cleanupResponse.json();
      if (!recordOf(cleanupBody) || !Array.isArray(cleanupBody.deletions)) {
        throw new Error('GET /chat/deletions answered a malformed receipt page');
      }
      const cleanupReceipts = cleanupBody.deletions as ChatDeletionReceipt[];
      expect(
        cleanupReceipts.every((receipt) => recordOf(receipt) && typeof receipt.thread_id === 'string'
          && recordOf(receipt.cleanup)),
        'every GET /chat/deletions receipt carries a thread_id and a cleanup object',
      ).toBe(true);
      await expect(cleanupIssuesButton).toHaveAttribute('aria-expanded', 'true');
      const cleanupReceipt = cleanupReceipts.find((candidate) => candidate.thread_id === threadId);
      if (cleanupReceipt === undefined) {
        await expect(
          page.getByText('No cleanup issues', { exact: true }),
          'the footer renders no issue when the response the UI read listed no unresolved receipt',
        ).toBeVisible({ timeout: SESSION_UI_WAIT_MS });
        await expect(
          page.locator('[data-slot="cleanup-receipt"]'),
          'no cleanup receipt row is rendered for that empty UI response',
        ).toHaveCount(0);
      } else {
        expect(
          ['pending_cleanup', 'waiting_retention', 'failed'],
          'GET /chat/deletions lists only unresolved receipts',
        ).toContain(cleanupReceipt.cleanup.state);
        expect(
          cleanupReceipt.cleanup.retryable,
          'the owner receipt marks only a failed cleanup retryable',
        ).toBe(cleanupReceipt.cleanup.state === 'failed');
        const shown = page.locator('[data-slot="cleanup-receipt"]');
        await expect(
          shown,
          'the footer renders the one unresolved receipt from the exact response the UI read',
        ).toHaveCount(1, { timeout: SESSION_UI_WAIT_MS });
        const text = (await shown.first().innerText()).replace(/\s+/g, ' ');
        expect(text, 'the cleanup receipt names the deleted chat').toContain('Deleted chat');
        expect(
          text,
          'the cleanup receipt renders the state from the exact response the UI read',
        ).toContain(cleanupLabelFor(cleanupReceipt.cleanup.state));
        const retry = shown.first().getByRole('button', { name: 'Retry cleanup', exact: true });
        if (cleanupReceipt.cleanup.state === 'failed' && cleanupReceipt.cleanup.retryable) {
          await expect(
            retry,
            'a failed retryable receipt exposes Retry cleanup',
          ).toBeVisible({ timeout: SESSION_UI_WAIT_MS });
        } else {
          await expect(
            retry,
            'only a failed retryable receipt exposes Retry cleanup',
          ).toHaveCount(0);
        }
      }

      // ---- The attachment and wardrobe item survive the conversation deletion. ----------------
      const wardrobeAfter = await page.request.get(`${serviceUrl}/wardrobe/items/${garment.id}`, { headers });
      expect(wardrobeAfter.status(), 'the wardrobe item survives conversation deletion').toBe(200);
      const wardrobeBody: unknown = await wardrobeAfter.json();
      expect(
        recordOf(wardrobeBody) && wardrobeBody.id === garment.id,
        'the surviving wardrobe item is the attempt\'s own item',
      ).toBe(true);
      const wardrobeImageAnswer = imageUrlsAnswerOf(
        await postImageUrls(page, serviceUrl, headers, [garmentImage.imageId]),
        garmentImage.imageId,
      );
      expect(
        wardrobeImageAnswer?.status,
        'the wardrobe item\'s gallery image still resolves after conversation deletion',
      ).toBe('ok');
      const attachmentAnswer = imageUrlsAnswerOf(
        await postImageUrls(page, serviceUrl, headers, [chatImageId]),
        chatImageId,
      );
      expect(
        attachmentAnswer?.status,
        'the uploaded chat attachment image still resolves after conversation deletion',
      ).toBe('ok');
      const signedOriginal = attachmentAnswer?.urls?.original;
      expect(typeof signedOriginal, 'the surviving chat attachment carries a signed original URL').toBe('string');
      if (typeof signedOriginal === 'string') {
        const signedResponse = await page.request.get(signedOriginal, { timeout: AGENT_READ_TIMEOUT_MS });
        expect(signedResponse.status(), 'the signed chat-attachment URL still resolves after conversation deletion')
          .toBe(200);
      }
      const wardrobeListResponse = await page.request.get(`${serviceUrl}/wardrobe`, { headers });
      expect(wardrobeListResponse.status()).toBe(200);
      const wardrobeList: unknown = await wardrobeListResponse.json();
      expect(
        Array.isArray(wardrobeList)
        && (wardrobeList as { readonly id?: unknown }[]).some((item) => item.id === garment.id),
        'the wardrobe list still holds the item after conversation deletion',
      ).toBe(true);

      expect(
        traffic.requests.filter((request) => (
          request.method === 'DELETE' && request.path === `/chat/threads/${threadId}`
        )),
        'the confirmed Dialog sends exactly one DELETE for the conversation',
      ).toHaveLength(1);

      // The product assertion stands on its own; DirectTeardown and the account-deletion
      // attachment cleanup run separately in afterEach.
      productResult = 'passed';
    } finally {
      traffic.stop();
      await secondContext?.close();
    }
  });
});
// ---------------------------------------------------------------------------------------------
// Explicit chat try-on selection (#529).
//
// The Agent exposes a root-only `start_vto` with exactly one explicit selector, and the
// selection summary is server-derived from owner-scoped Service reads. These three deployed
// scenes prove the user's chosen clothes, not the newest: the older named saved Outfit, a
// direct ordered garment choice revised in the card before Allow, and clarifications or
// whole-selection refusals that open no gate. Client and Service stay black boxes; every
// oracle is the Agent's public AG-UI/HTTP wire or the Service's own public read model.
//
// The approved E2E plan item 4 also names double Allow, unknown, grant/restart, legacy `{}`
// retirement and phone/keyboard/touch. The deployed scenarios below cover the double Allow,
// stale-approval and restart assertions that have a public ingress; the deterministic unknown,
// grant-wake and legacy stored-park branches stay in the Agent's real-PostgreSQL integration
// suite, and phone/keyboard/touch stay in the Client browser suite (E2E has no phone project).
// ---------------------------------------------------------------------------------------------

const SELECTION_SCENARIO_TIMEOUT_MS = 1_800_000;
const TRY_ON_SUMMARY_GROUP_NAME = 'Try-on selection summary';
const CHANGE_SELECTION_LABEL = 'Change selection';
const UPDATE_SELECTION_LABEL = 'Update selection';
const CHANGE_SELECTION_DIALOG_NAME = 'Change try-on selection';
const SELECTION_STATUS_SLOT = '[data-slot="stylist-vto-selection-status"]';

/** The caller's complete saved-Outfit list through the Service's own read. */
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

/**
 * Register every generation and saved Outfit the Service now lists, best effort, before
 * teardown.
 *
 * A red assertion after an approved dispatch must still dispose of the generation it created
 * and the Outfit that owns it: the attempt-scoped teardown only deletes the refs captured in
 * `captured`, and an Outfit must be released after its generations.
 */
async function captureAllSelectionEffectsBestEffort(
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
    // The scenario's own assertion is the result; a capture read must not mask it.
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
 * Create one named saved Outfit through the existing Service route as a fixture.
 *
 * This is setup, not the flow under test: the unchanged Fitting Room save path is already
 * covered by `tests/vto.spec.ts`. A named fixture lets a real prompt reference an older Outfit
 * by name and lets the test prove the Agent's summary is derived from owned records.
 */
async function createNamedOutfit(
  page: Page,
  serviceUrl: string,
  headers: Record<string, string>,
  name: string,
  memberIds: readonly string[],
): Promise<Outfit> {
  const response = await page.request.post(`${serviceUrl}/outfits`, {
    headers,
    data: { name, wearable_item_ids: [...memberIds] },
  });
  expect([200, 201], `POST /outfits for "${name}" answers the Outfit read model`).toContain(response.status());
  const outfit = await readServiceJson<Outfit>(response);
  expect(outfit.name, `the created fixture Outfit keeps the name "${name}"`).toBe(name);
  expect([...outfit.wearableItems.map((member) => member.id)].sort(),
    `the created fixture Outfit holds exactly its requested members`).toEqual([...memberIds].sort());
  expect(outfit.generationCount, `the created fixture Outfit "${name}" starts without a generation`).toBe(0);
  return outfit;
}

/**
 * Assert the one current app-owned selection summary beside the official gate, and return it.
 *
 * The summary is the only place #529 adds user-visible selection facts: it must state the exact
 * server-derived message the interrupt carried, offer `Change selection`, add no form field of
 * its own, and leave the official `Allow`/`Deny` controls operable.
 */
async function expectCurrentSelectionGate(
  page: Page,
  expectedMessage: string,
  description: string,
): Promise<Locator> {
  const summary = page.getByRole('group', { name: TRY_ON_SUMMARY_GROUP_NAME, exact: true });
  await expect(summary, `${description}: exactly one app-owned selection summary is current`)
    .toHaveCount(1, { timeout: AGENT_CARD_WAIT_MS });
  await expect(summary, `${description}: the summary is visible`).toBeVisible();
  await expect(summary, `${description}: the summary states the exact server-derived selection message`)
    .toContainText(expectedMessage);
  await expect(summary.getByRole('button', { name: CHANGE_SELECTION_LABEL, exact: true }),
    `${description}: the current gate offers Change selection`).toBeEnabled();
  await expect(summary.locator('input, textarea, select'),
    `${description}: the summary adds no clothing-unrelated form field`).toHaveCount(0);
  const gates = page.locator(TOOL_FALLBACK_APPROVAL);
  await expect(gates, `${description}: exactly one official approval gate is current`)
    .toHaveCount(1, { timeout: AGENT_CARD_WAIT_MS });
  await expect(gates.first().getByRole('button', { name: ALLOW_LABEL, exact: true }),
    `${description}: the official Allow control stays operable`).toBeEnabled();
  await expect(gates.first().getByRole('button', { name: DENY_LABEL, exact: true }),
    `${description}: the official Deny control stays operable`).toBeEnabled();
  return summary;
}

/**
 * Assert the chat adds none of the exclusions AC11 names: no base-photo, Style Prompt, fitting
 * room or session control. Supporting inspection only; the frozen selector is proven by the
 * `start_vto` arguments and the Service effect assertions.
 */
async function expectNoChatTryOnExtras(page: Page, description: string): Promise<void> {
  const layer = stylistLayer(page);
  const excluded = /base photo|style prompt|fitting room|\broom\b|\bsession\b/i;
  for (const role of ['button', 'checkbox', 'combobox', 'textbox'] as const) {
    await expect(layer.getByRole(role, { name: excluded }),
      `${description}: the chat exposes no base-photo, Style Prompt, room or session ${role}`).toHaveCount(0);
  }
}

/** Wait for the visible last committed reply and return its rendered text. */
async function lastCommittedReplyText(page: Page, description: string): Promise<string> {
  let replyText = '';
  await expect.poll(async () => {
    const replies = await renderedRootReplies(page);
    replyText = replies[replies.length - 1]?.text ?? '';
    return replyText.length;
  }, { timeout: AGENT_CARD_WAIT_MS, intervals: [100, 250, 500, 1_000] }).toBeGreaterThan(0);
  expect(replyText, `${description}: the thread shows a committed explanation`).not.toBe('');
  return replyText;
}

/**
 * Drive one real prompt that must end as a clarification or whole-selection refusal.
 *
 * No approval interrupt, no pending approval row and no approval gate may appear; a tool error
 * from the Agent's pre-gate validation is allowed (the run then ends
 * `succeeded_with_tool_errors`) and is returned for the caller's reason assertion.
 */
async function sendNoGateTryOnTurn(
  page: Page,
  agentOrigin: string,
  serviceUrl: string,
  headers: Record<string, string>,
  prompt: string,
  description: string,
): Promise<{
  readonly replyText: string;
  readonly runId: string;
  readonly threadId: string;
  readonly events: readonly AguiEvent[];
}> {
  const turn = await chatTurnFrom(
    page,
    agentOrigin,
    serviceUrl,
    headers,
    async () => {
      await messageInput(page).fill(prompt);
      assertE2EExecution();
      await sendMessage(page).click();
    },
    description,
  );
  expect(turn.status, `${description}: the chat turn is accepted as a stream`).toBe(200);
  expectWellFormedAguiStream(turn.stream, `${description}: the protocol run`);
  const identity = protocolIdentityOf(turn.stream, `${description}: the protocol run`);
  const terminator = turn.stream.events[turn.stream.events.length - 1];
  expect(terminator.type, `${description}: a no-gate reply ends with RUN_FINISHED`).toBe('RUN_FINISHED');
  expect(outcomeTypeOf(terminator), `${description}: no approval interrupt is opened`).not.toBe('interrupt');
  expect(interruptsOf(terminator), `${description}: the finish names no approval gate`).toEqual([]);
  expect(turn.stream.events.filter((event) => event.type === 'RUN_ERROR'),
    `${description}: the no-gate reply is not a failed stream`).toEqual([]);

  const run = await waitForAgentRunPage(page.request, serviceUrl, headers, identity.durableRunId,
    (candidate) => candidate.terminal && candidate.events.length > 0, {
      timeout: AGENT_RUN_TERMINAL_WAIT_MS,
      description: `${description}: the run must reach its terminal status`,
    });
  expect(['succeeded', 'succeeded_with_tool_errors'], `${description}: the run settles as an ordinary reply`)
    .toContain(run.status);
  const events = wireEventsOf(run);
  expect(events.filter((event) => event.type === 'RUN_ERROR'), `${description}: no RUN_ERROR is committed`)
    .toEqual([]);
  expect(
    events.filter((event) => event.type === 'RUN_FINISHED')
      .flatMap((event) => interruptsOf(event)),
    `${description}: no committed RUN_FINISHED publishes an approval gate`,
  ).toEqual([]);
  expectClosedSubagentsBalanced(protocolRunsOf(identity.durableRunId, events), description);
  expect(
    (await readPendingApprovals(page.request, serviceUrl, headers))
      .filter((approval) => approval.runId === identity.durableRunId),
    `${description}: no approval row is pending for the run`,
  ).toEqual([]);

  const replyText = await lastCommittedReplyText(page, description);
  await expect(page.locator(TOOL_FALLBACK_APPROVAL),
    `${description}: no official approval gate is rendered`).toHaveCount(0);
  await expect(page.getByRole('group', { name: TRY_ON_SUMMARY_GROUP_NAME, exact: true }),
    `${description}: no try-on summary is rendered without a gate`).toHaveCount(0);
  return { replyText, runId: identity.durableRunId, threadId: identity.threadId, events };
}

test.describe('Stylist chat try-on selects the named older saved Outfit over the newest @regression @full-stack', () => {
  test.describe.configure({ retries: 0 });
  useAgentChatAttempt();

  test('tries on the named older Outfit over the newest, then reuses it for direct garments', async ({ page }) => {
    test.setTimeout(SELECTION_SCENARIO_TIMEOUT_MS);

    const serviceUrl = requireEnvironment('E2E_SERVICE_URL');
    const serviceJson = serviceJsonFor(serviceUrl);
    const agentOrigin = agentOriginOf(serviceUrl);
    const headers = serviceHeaders(authorization);

    const baselineCredits = await dailyCredits(page, serviceUrl, headers);
    expect(Number.isInteger(baselineCredits)).toBe(true);
    expect(baselineCredits).toBeGreaterThan(0);

    // Two tagged garments and two named saved Outfits: "Weekend Casual" is older and
    // "Evening Look" is the newest. The model must choose the Outfit named in the prompt.
    const firstGarment = await uploadTaggedGarment(page, serviceUrl, serviceJson, headers);
    captured.push({ kind: 'wardrobe_item', id: firstGarment.id });
    const secondGarment = await uploadTaggedGarment(page, serviceUrl, serviceJson, headers);
    captured.push({ kind: 'wardrobe_item', id: secondGarment.id });

    const olderOutfit = await createNamedOutfit(page, serviceUrl, headers, 'Weekend Casual', [firstGarment.id]);
    captured.push({ kind: 'outfit', id: olderOutfit.id });
    await new Promise((resolve) => setTimeout(resolve, 100));
    const newerOutfit = await createNamedOutfit(page, serviceUrl, headers, 'Evening Look', [secondGarment.id]);
    captured.push({ kind: 'outfit', id: newerOutfit.id });
    const seededOutfits = await listOutfits(page, serviceUrl, headers);
    expect(seededOutfits.map((outfit) => outfit.id),
      'the seeded Outfits keep creation order, so the chosen older Outfit is not the newest').toEqual([
      olderOutfit.id, newerOutfit.id,
    ]);
    expect(seededOutfits.every((outfit) => outfit.generationCount === 0),
      'no seeded Outfit has a generation before the try-on').toBe(true);

    const capability = await readAgentTryOnSelectionCapability(page.request, serviceUrl, headers);
    expect(capability.version, 'the deployed Agent advertises try-on selection capability version 1')
      .toBe(TRY_ON_SELECTION_VERSION);
    expect(capability.minClientVersion, 'the capability minimum is the #529 Client version 24')
      .toBe(TRY_ON_SELECTION_MIN_CLIENT_VERSION);
    const agentHealth = await assertAgentHealthy(page.request, serviceUrl);
    const belowMinimum = capability.minClientVersion - 1;
    expect(belowMinimum, 'the below-minimum Allow probe passes the deployed global Client floor')
      .toBeGreaterThanOrEqual(agentHealth.minimumClientVersion);

    await openStylist(page);
    const traffic = recordAgentTraffic(page, agentOrigin);
    try {
      const tryOnSentence = tryOnOutfitSentence(olderOutfit);
      const expectedSummary = outfitTryOnSummary(olderOutfit);
      expect(expectedSummary.item_count, 'the expected summary states the chosen Outfit\'s member count').toBe(1);
      expect(expectedSummary.message, 'the expected summary names the chosen older Outfit')
        .toContain('Weekend Casual');
      expect(expectedSummary.message, 'the expected summary keeps the one-credit cost')
        .toContain(START_VTO_CREDIT_COST);
      expect(expectedSummary.message, 'the expected summary keeps the #527 policy copy')
        .toContain(START_VTO_APPROVAL_POLICY);

      const park = await chatTurnFrom(
        page,
        agentOrigin,
        serviceUrl,
        headers,
        async () => {
          await messageInput(page).fill(tryOnSentence);
          assertE2EExecution();
          await sendMessage(page).click();
        },
        'The older-Outfit try-on turn',
      );
      expect(park.status, 'the older-Outfit try-on turn is accepted as a stream').toBe(200);
      expectWellFormedAguiStream(park.stream, 'The older-Outfit parked protocol run');
      const parked = expectInterruptingPark(
        park.stream, 'The older-Outfit parked protocol run', APPROVAL_TOOL, expectedSummary.message,
      );
      expect(parked.interrupts, 'the older-Outfit park names exactly one open approval').toHaveLength(1);
      const interrupt = parked.interrupts[0];
      expect(toolCallArgumentsOf(park.stream.events, interrupt.toolCallId ?? '',
        'The older-Outfit parked protocol run'),
        'the root start_vto call carries exactly the older Outfit id, never the newest').toEqual({
        outfit_id: olderOutfit.id,
      });

      const rendered = await readRenderedApproval(
        page, serviceUrl, headers, parked.interrupts, expectedSummary.message,
      );
      expect(rendered.runId, 'the approvals row names the parked older-Outfit run')
        .toBe(parked.identity.durableRunId);
      const summaryGroup = await expectCurrentSelectionGate(
        page, expectedSummary.message, 'The older-Outfit gate',
      );
      await expect(summaryGroup).not.toContainText('"Evening Look"');
      await expectNoChatTryOnExtras(page, 'The older-Outfit gate');

      // Nothing may happen before Allow: no generation, no debit, and every saved Outfit is
      // unchanged. The newest Outfit exists here and is as valid a possible target as the older.
      expect((await listGenerations(page, serviceUrl, headers)).total,
        'the older-Outfit gate starts no generation before Allow').toBe(0);
      expect(await dailyCredits(page, serviceUrl, headers),
        'the older-Outfit gate spends no credit before Allow').toBe(baselineCredits);
      expect((await listOutfits(page, serviceUrl, headers)).map((outfit) => outfit.generationCount),
        'the older-Outfit gate leaves every Outfit generationCount unchanged').toEqual([0, 0]);

      // A current-credential client below the per-gate minimum may still pass the global floor:
      // its approved:true must be refused before any approval CAS or write, and Deny/expiry works.
      const refusedAllow = await postRunAgentInputRefusal(
        page.request,
        serviceUrl,
        agentSelectionHeaders(headers, belowMinimum),
        {
          threadId: parked.identity.threadId,
          runId: randomUUID(),
          messages: [],
          resume: [{ interruptId: interrupt.id, status: 'resolved', payload: { approved: true } }],
        },
        'The below-minimum explicit-selection Allow',
      );
      expect(refusedAllow.status, 'the below-minimum Allow is a 200 AG-UI refusal stream').toBe(200);
      expect(refusedAllow.runErrors, 'the below-minimum Allow gets exactly one RUN_ERROR').toHaveLength(1);
      expect(refusedAllow.runErrors[0].code, 'the per-gate version guard refuses approval before any write')
        .toBe('interrupt_answer_invalid');
      expect(String(refusedAllow.runErrors[0].message), 'the refusal names the explicit try-on selection')
        .toContain('cannot Allow an explicit try-on selection');
      expect(String(refusedAllow.runErrors[0].message), 'the refusal states the Client minimum')
        .toContain(`version ${capability.minClientVersion} or newer`);
      expect((await readPendingApprovals(page.request, serviceUrl, headers))
        .some((approval) => approval.id === interrupt.id),
      'the below-minimum Allow leaves the gate pending').toBe(true);
      expect((await listGenerations(page, serviceUrl, headers)).total,
        'the below-minimum Allow dispatches no generation').toBe(0);
      expect(await dailyCredits(page, serviceUrl, headers),
        'the below-minimum Allow spends no credit').toBe(baselineCredits);

      // A newer Outfit saved after the gate must not replace what the card already shows.
      const laterOutfit = await createNamedOutfit(
        page, serviceUrl, headers, 'Later Look', [firstGarment.id, secondGarment.id],
      );
      captured.push({ kind: 'outfit', id: laterOutfit.id });
      const withLater = await listOutfits(page, serviceUrl, headers);
      expect(withLater.at(-1)?.id, 'the Outfit saved after the gate is now the newest').toBe(laterOutfit.id);
      expect(withLater.every((outfit) => outfit.generationCount === 0),
        'creating the later Outfit starts no generation').toBe(true);

      // Restart: reload the Workbench and re-summon the layer. The current gate is rebuilt from
      // the journal and remains the same public approval id with the same selection summary.
      await reloadAndOpenStylist(page);
      const rebuilt = await renderedStartVtoGate(
        page, 'The cold rebuilt older-Outfit gate', expectedSummary.message,
      );
      const rebuiltSummary = await expectCurrentSelectionGate(
        page, expectedSummary.message, 'The cold rebuilt older-Outfit gate',
      );
      await expect(rebuiltSummary).not.toContainText('"Later Look"');
      expect((await readPendingApprovals(page.request, serviceUrl, headers))
        .filter((approval) => approval.runId === rendered.runId).map((approval) => approval.id),
      'the cold rebuild still exposes only the same current pending approval').toEqual([interrupt.id]);

      const allowed = await pressAllow(
        page, agentOrigin, serviceUrl, headers, rebuilt.gate,
        'The older-Outfit Allow continuation',
      );
      expect(allowed.status, 'the older-Outfit Allow continuation is accepted as a stream').toBe(200);
      expectWellFormedAguiStream(allowed.stream, 'The older-Outfit Allow continuation protocol run');
      expectAllowResume(allowed, parked.identity.threadId, parked.interrupts,
        'The older-Outfit Allow continuation');
      const continued = protocolIdentityOf(allowed.stream, 'The older-Outfit Allow continuation protocol run');
      expect(continued.threadId, 'the Allow continuation stays on the parked thread')
        .toBe(parked.identity.threadId);
      expect(continued.durableRunId, 'the Allow continuation resumes the same durable run')
        .toBe(parked.identity.durableRunId);
      expect(continued.attempt, 'one Allow invocation bumps the durable attempt exactly once')
        .toBe(parked.identity.attempt + 1);

      const run = await waitForAgentRunPage(page.request, serviceUrl, headers, rendered.runId,
        (candidate) => candidate.terminal && candidate.events.length > 0
          && candidate.events[candidate.events.length - 1].kind === 'RUN_FINISHED', {
          timeout: AGENT_RUN_TERMINAL_WAIT_MS,
          description: 'the chosen older-Outfit run must reach its terminal status',
        });
      expect(run.status, 'the chosen older Outfit is tried on successfully').toBe('succeeded');
      const terminalEvents = wireEventsOf(run);
      const terminalRuns = protocolRunsOf(rendered.runId, terminalEvents);
      expect(terminalRuns.map((candidate) => statusOfTerminator(candidate.terminator)),
        'the older-Outfit turn publishes its park and then its terminal success')
        .toEqual(['waiting_approval', 'succeeded']);
      expect(terminalEvents.filter((event) => event.type === 'RUN_ERROR'),
        'the chosen older-Outfit run carries no RUN_ERROR').toHaveLength(0);
      expectClosedSubagentsBalanced(terminalRuns, 'The older-Outfit try-on run');

      const approvedResults = terminalEvents.filter((event) => (
        event.type === 'TOOL_CALL_RESULT' && event.payload.toolCallId === interrupt.toolCallId
      ));
      expect(approvedResults, 'the chosen older-Outfit call records exactly one tool result').toHaveLength(1);
      const approvedPayload = toolResultPayloadOf(approvedResults[0]);
      const approvedGenerationId = approvedPayload === undefined ? undefined : textOf(approvedPayload.generationId);
      expect(typeof approvedGenerationId, 'the approved result names its generation handle').toBe('string');

      // One effect on the chosen older Outfit only: one generation the owner-scoped Outfit read
      // names as its latest, one credit, no new Outfit and no generation on the newer or later
      // Outfits. The VTO history item exposes no outfitId, so ownership is read from the Outfit
      // read model's own latestGeneration relationship.
      const generations = await listGenerations(page, serviceUrl, headers);
      for (const generation of generations.generations) {
        captured.push({ kind: 'outfit_generation', id: generation.id });
      }
      expect(generations.total, 'the chosen older Outfit executes exactly one generation').toBe(1);
      expect(generations.generations).toHaveLength(1);
      expect(generations.generations[0].id, 'the recorded generation matches the approved handle')
        .toBe(approvedGenerationId);
      expect(await dailyCredits(page, serviceUrl, headers),
        'the chosen older Outfit spends exactly one credit').toBe(baselineCredits - 1);
      const outfitsAfterAllow = await listOutfits(page, serviceUrl, headers);
      expect(outfitsAfterAllow.map((outfit) => outfit.id),
        'a saved-Outfit try-on creates no Outfit').toEqual([
        olderOutfit.id, newerOutfit.id, laterOutfit.id,
      ]);
      expect(outfitsAfterAllow.find((outfit) => outfit.id === olderOutfit.id)?.latestGeneration?.id,
        'the owner-scoped Outfit read names the approved generation as the chosen older Outfit\'s latest')
        .toBe(approvedGenerationId);
      expect(outfitsAfterAllow.find((outfit) => outfit.id === newerOutfit.id)?.latestGeneration,
        'the newest Outfit saved before the gate has no generation').toBeNull();
      expect(outfitsAfterAllow.find((outfit) => outfit.id === laterOutfit.id)?.latestGeneration,
        'the Outfit saved after the gate has no generation').toBeNull();
      expect(outfitsAfterAllow.find((outfit) => outfit.id === olderOutfit.id)?.generationCount,
        'the chosen older Outfit gains one generation row').toBe(1);
      expect(outfitsAfterAllow.find((outfit) => outfit.id === newerOutfit.id)?.generationCount,
        'the newest Outfit saved before the gate is untouched').toBe(0);
      expect(outfitsAfterAllow.find((outfit) => outfit.id === laterOutfit.id)?.generationCount,
        'the Outfit saved after the gate is untouched').toBe(0);

      await expect(page.locator(TOOL_FALLBACK_APPROVAL),
        'Allow settles the older-Outfit gate with no open approval controls').toHaveCount(0);
      await expect(page.getByRole('group', { name: TRY_ON_SUMMARY_GROUP_NAME, exact: true }),
        'Allow removes the older-Outfit selection summary').toHaveCount(0);
      await expectNoDangerBanner(page, 'The older-Outfit try-on turn');
      expect((await readPendingApprovals(page.request, serviceUrl, headers))
        .filter((approval) => approval.runId === rendered.runId),
      'the older-Outfit approval is no longer listed as pending').toEqual([]);

      // A duplicate Allow after the first winner is refused before any write and changes
      // nothing: still one generation and one credit.
      const duplicateAllow = await postRunAgentInputRefusal(
        page.request,
        serviceUrl,
        agentSelectionHeaders(headers),
        {
          threadId: parked.identity.threadId,
          runId: randomUUID(),
          messages: [],
          resume: [{ interruptId: interrupt.id, status: 'resolved', payload: { approved: true } }],
        },
        'The duplicate Allow after completion',
      );
      expect(duplicateAllow.status, 'the duplicate Allow answers a 200 refusal stream').toBe(200);
      expect(duplicateAllow.runErrors, 'the duplicate Allow gets one RUN_ERROR').toHaveLength(1);
      expect(duplicateAllow.runErrors[0].code, 'the finished run has no open interrupt to answer')
        .toBe('run_not_interruptible');
      expect((await listGenerations(page, serviceUrl, headers)).total,
        'the duplicate Allow creates no second generation').toBe(1);
      expect(await dailyCredits(page, serviceUrl, headers),
        'the duplicate Allow spends no second credit').toBe(baselineCredits - 1);

      // ---- Reuse: a direct 1-garment selection matches an existing saved Outfit. -----------
      const reuseSummary = garmentTryOnSummary([firstGarment]);
      const reusePrompt = `Please try on these wardrobe garments: "${reuseSummary.items[0].display_name}" (id ${firstGarment.id}).`;
      const reusePark = await chatTurnFrom(
        page,
        agentOrigin,
        serviceUrl,
        headers,
        async () => {
          await messageInput(page).fill(reusePrompt);
          assertE2EExecution();
          await sendMessage(page).click();
        },
        'The direct-garment reuse turn',
      );
      expect(reusePark.status, 'the reuse turn is accepted as a stream').toBe(200);
      expectWellFormedAguiStream(reusePark.stream, 'The direct-garment reuse parked protocol run');
      const reuseParked = expectInterruptingPark(
        reusePark.stream, 'The direct-garment reuse parked protocol run', APPROVAL_TOOL, reuseSummary.message,
      );
      expect(reuseParked.interrupts, 'the reuse park names exactly one open approval').toHaveLength(1);
      const reuseInterrupt = reuseParked.interrupts[0];
      expect(toolCallArgumentsOf(reusePark.stream.events, reuseInterrupt.toolCallId ?? '',
        'The direct-garment reuse parked protocol run'),
        'the direct garment call carries the exact ordered selector').toEqual({
        wearable_item_ids: [firstGarment.id],
      });
      const reuseRendered = await readRenderedApproval(
        page, serviceUrl, headers, reuseParked.interrupts, reuseSummary.message,
      );
      await expectCurrentSelectionGate(page, reuseSummary.message, 'The direct-garment reuse gate');
      expect((await listGenerations(page, serviceUrl, headers)).total,
        'the reuse proposal starts no generation before Allow').toBe(1);
      expect(await dailyCredits(page, serviceUrl, headers),
        'the reuse proposal spends no credit before Allow').toBe(baselineCredits - 1);

      const reuseAllowed = await pressAllow(
        page, agentOrigin, serviceUrl, headers, reuseRendered.gate,
        'The direct-garment reuse Allow continuation',
      );
      expect(reuseAllowed.status, 'the reuse Allow continuation is accepted as a stream').toBe(200);
      expectWellFormedAguiStream(reuseAllowed.stream, 'The direct-garment reuse Allow continuation protocol run');
      expectAllowResume(reuseAllowed, reuseParked.identity.threadId, reuseParked.interrupts,
        'The direct-garment reuse Allow continuation');
      const reuseRun = await waitForAgentRunPage(page.request, serviceUrl, headers, reuseRendered.runId,
        (candidate) => candidate.terminal && candidate.events.length > 0
          && candidate.events[candidate.events.length - 1].kind === 'RUN_FINISHED', {
          timeout: AGENT_RUN_TERMINAL_WAIT_MS,
          description: 'the direct-garment reuse run must reach its terminal status',
        });
      expect(reuseRun.status, 'the reused existing Outfit is tried on successfully').toBe('succeeded');
      const reuseGenerations = await listGenerations(page, serviceUrl, headers);
      for (const generation of reuseGenerations.generations) {
        if (!captured.some((ref) => ref.kind === 'outfit_generation' && ref.id === generation.id)) {
          captured.push({ kind: 'outfit_generation', id: generation.id });
        }
      }
      expect(reuseGenerations.total, 'the direct garment reuse executes one more generation').toBe(2);
      expect(reuseGenerations.generations).toHaveLength(2);
      const reusedGeneration = reuseGenerations.generations.find((generation) => (
        generation.id !== approvedGenerationId
      ));
      const reusedGenerationId = reusedGeneration?.id;
      expect(typeof reusedGenerationId, 'the direct reuse produces a distinct second generation').toBe('string');
      if (reusedGenerationId === undefined) {
        throw new AgentWireFailure('the direct reuse turn names no second generation');
      }
      expect(await dailyCredits(page, serviceUrl, headers),
        'the direct garment reuse spends one more credit').toBe(baselineCredits - 2);
      const outfitsAfterReuse = await listOutfits(page, serviceUrl, headers);
      expect(outfitsAfterReuse.map((outfit) => outfit.id),
        'the matching saved Outfit is reused rather than a new Outfit created').toEqual([
        olderOutfit.id, newerOutfit.id, laterOutfit.id,
      ]);
      expect(outfitsAfterReuse.find((outfit) => outfit.id === olderOutfit.id)?.latestGeneration?.id,
        'the reused Outfit\'s owner read names the new generation as its latest').toBe(reusedGenerationId);
      expect(outfitsAfterReuse.find((outfit) => outfit.id === olderOutfit.id)?.generationCount,
        'the reused Outfit gains the second generation row').toBe(2);

      await expect(page.locator(TOOL_FALLBACK_APPROVAL),
        'the reuse Allow settles with no open approval controls').toHaveCount(0);
      await expectNoDangerBanner(page, 'The direct-garment reuse turn');

      expect(traffic.responses.filter((entry) => entry.status < 200 || entry.status >= 300),
        'every chat response of the selection scene must be 2xx').toEqual([]);
      expect(traffic.requests.filter((entry) => entry.method === 'POST' && entry.path.startsWith('/chat/approvals/')),
        'nothing may post to the deleted POST /chat/approvals/{id}').toEqual([]);
      expect(traffic.responses.filter((entry) => entry.method === 'POST' && entry.path === '/chat'),
        'the two try-on turns and their two Allow continuations are the browser\'s four chat POSTs')
        .toHaveLength(4);

      productResult = 'passed';
    } finally {
      await captureAllSelectionEffectsBestEffort(page, serviceUrl, headers);
      traffic.stop();
    }
  });
});

test.describe('Stylist chat try-on Change selection revises the gate to the final garments @regression @full-stack', () => {
  test.describe.configure({ retries: 0 });
  useAgentChatAttempt();

  test('revises a direct garment selection in the card and dispatches only the final approved order', async ({ page }) => {
    test.setTimeout(SELECTION_SCENARIO_TIMEOUT_MS);

    const serviceUrl = requireEnvironment('E2E_SERVICE_URL');
    const serviceJson = serviceJsonFor(serviceUrl);
    const agentOrigin = agentOriginOf(serviceUrl);
    const headers = serviceHeaders(authorization);

    const baselineCredits = await dailyCredits(page, serviceUrl, headers);
    expect(Number.isInteger(baselineCredits)).toBe(true);
    expect(baselineCredits).toBeGreaterThan(0);

    const firstGarment = await uploadTaggedGarment(page, serviceUrl, serviceJson, headers);
    captured.push({ kind: 'wardrobe_item', id: firstGarment.id });
    const secondGarment = await uploadTaggedGarment(page, serviceUrl, serviceJson, headers);
    captured.push({ kind: 'wardrobe_item', id: secondGarment.id });

    expect((await listOutfits(page, serviceUrl, headers)),
      'the direct-garment scene starts with no saved Outfit').toEqual([]);
    expect((await listGenerations(page, serviceUrl, headers)).total,
      'the direct-garment scene starts with no generation').toBe(0);

    const capability = await readAgentTryOnSelectionCapability(page.request, serviceUrl, headers);
    expect(capability.version).toBe(TRY_ON_SELECTION_VERSION);
    expect(capability.minClientVersion).toBe(TRY_ON_SELECTION_MIN_CLIENT_VERSION);

    await openStylist(page);
    const traffic = recordAgentTraffic(page, agentOrigin);
    try {
      const firstSummary = garmentTryOnSummary([firstGarment, secondGarment]);
      const reorderedSummary = garmentTryOnSummary([secondGarment, firstGarment]);
      expect(firstSummary.reuse, 'a direct garment summary uses the truthful reuse-or-new wording')
        .toBe('existing_or_new_outfit');
      expect(firstSummary.message, 'the initial summary names both garment display names in order')
        .toContain(`${firstSummary.items[0].display_name}, ${firstSummary.items[1].display_name}`);
      const initialPrompt = `Please try on these two wardrobe garments in this exact order: first "${firstSummary.items[0].display_name}" (id ${firstGarment.id}), then "${firstSummary.items[1].display_name}" (id ${secondGarment.id}). Use both ids and keep this order.`;
      const park = await chatTurnFrom(
        page,
        agentOrigin,
        serviceUrl,
        headers,
        async () => {
          await messageInput(page).fill(initialPrompt);
          assertE2EExecution();
          await sendMessage(page).click();
        },
        'The initial direct-garment selection turn',
      );
      expect(park.status, 'the initial direct-garment turn is accepted as a stream').toBe(200);
      expectWellFormedAguiStream(park.stream, 'The initial direct-garment parked protocol run');
      const parked = expectInterruptingPark(
        park.stream, 'The initial direct-garment parked protocol run', APPROVAL_TOOL, firstSummary.message,
      );
      expect(parked.interrupts, 'the initial direct-garment park names one open approval').toHaveLength(1);
      const interrupt = parked.interrupts[0];
      expect(toolCallArgumentsOf(park.stream.events, interrupt.toolCallId ?? '',
        'The initial direct-garment parked protocol run'),
        'the initial start_vto call carries exactly the two ordered garment ids').toEqual({
        wearable_item_ids: [firstGarment.id, secondGarment.id],
      });
      const rendered = await readRenderedApproval(
        page, serviceUrl, headers, parked.interrupts, firstSummary.message,
      );
      await expectCurrentSelectionGate(page, firstSummary.message, 'The initial direct-garment gate');
      await expectNoChatTryOnExtras(page, 'The initial direct-garment gate');
      expect((await listOutfits(page, serviceUrl, headers)),
        'no direct garment combination is saved before Allow').toEqual([]);
      expect((await listGenerations(page, serviceUrl, headers)).total,
        'no direct garment generation starts before Allow').toBe(0);
      expect(await dailyCredits(page, serviceUrl, headers),
        'no direct garment credit is spent before Allow').toBe(baselineCredits);

      const historyBeforeRevision = await readThreadHistory(
        page.request, serviceUrl, headers, parked.identity.threadId,
      );

      // ---- In-card Change selection: choose the same two garments in the opposite order. ---
      await page.getByRole('button', { name: CHANGE_SELECTION_LABEL, exact: true }).click();
      const dialog = page.getByRole('dialog', { name: CHANGE_SELECTION_DIALOG_NAME, exact: true });
      await expect(dialog, 'Change selection opens the app-owned accessible picker dialog').toBeVisible();
      await dialog.getByRole('tab', { name: 'Garments', exact: true }).click();
      const secondChoice = dialog.locator(`[data-testid="vto-garment-option-${secondGarment.id}"]`)
        .getByRole('checkbox');
      const firstChoice = dialog.locator(`[data-testid="vto-garment-option-${firstGarment.id}"]`)
        .getByRole('checkbox');
      await expect(secondChoice, 'the picker lists the attempt\'s second garment').toBeEnabled({
        timeout: AGENT_CARD_WAIT_MS,
      });
      await secondChoice.click();
      await firstChoice.click();
      await expect(dialog.getByText('Selected order · 2 of 5', { exact: true }),
        'the picker shows the ordered two-garment selection').toBeVisible();
      const selectedOrder = dialog.getByRole('list', { name: 'Selected garment order', exact: true });
      await expect(selectedOrder.getByRole('listitem'),
        'the ordered selection holds exactly two chosen garments').toHaveCount(2);

      const revisionWait = page.waitForResponse(agentResponseMatcher(agentOrigin, {
        method: 'POST',
        path: selectionRevisionPath(parked.identity.durableRunId, interrupt.id),
      }));
      await dialog.getByRole('button', { name: UPDATE_SELECTION_LABEL, exact: true }).click();
      const revisionResponse = await revisionWait;
      expect(revisionResponse.status(), 'the non-decision revision answers 200').toBe(200);
      expect(requestBodyOf(revisionResponse), 'the picker sends only the typed ordered items selector')
        .toEqual({ mode: 'items', wearable_item_ids: [secondGarment.id, firstGarment.id] });
      const revisionBody: Record<string, unknown> | undefined = await revisionResponse.json();
      if (revisionBody === undefined || !recordOf(revisionBody)) {
        throw new AgentWireFailure('the selection revision answered no JSON object');
      }
      const newApprovalId = textOf(revisionBody.approval_id);
      expect(newApprovalId, 'the revision returns a new public approval id').toBeDefined();
      expect(newApprovalId, 'the new public approval id is not the superseded id').not.toBe(interrupt.id);
      expect(revisionBody.tool_call_id, 'the revision keeps the original rendered wire tool call id')
        .toBe(interrupt.toolCallId);
      expect(revisionBody.summary, 'the revision returns the exact server-derived ordered summary')
        .toEqual(reorderedSummary);
      expect(revisionBody.credit_cost, 'the revision states the one-credit cost').toBe(START_VTO_CREDIT_COST);
      expect(revisionBody.expires_at, 'revision inherits the gate expiry and never extends it')
        .toBe(interrupt.expiresAt);
      expect(typeof revisionBody.last_seq, 'the revision reports its last journal sequence').toBe('number');

      // The Client re-reads the projection after 200: only the new gate/summary is actionable.
      await expect(page.locator(SELECTION_STATUS_SLOT), 'the Client announces the refreshed proposal')
        .toHaveText('Selection updated. Review the new try-on summary, then choose Allow or Deny.', {
          timeout: AGENT_CARD_WAIT_MS,
        });
      await expectCurrentSelectionGate(page, reorderedSummary.message, 'The revised garment gate');
      await expect(page.getByText(firstSummary.message, { exact: true }),
        'the superseded ordered summary is no longer rendered').toHaveCount(0);
      const pendingAfterRevision = await readPendingApprovals(page.request, serviceUrl, headers);
      expect(
        pendingAfterRevision.filter((approval) => approval.runId === rendered.runId).map((approval) => approval.id),
        'GET /chat/approvals exposes only the new current approval as pending',
      ).toEqual([newApprovalId]);

      const revisedPage = await waitForAgentRunPage(
        page.request, serviceUrl, headers, rendered.runId,
        (candidate) => candidate.lastSeq >= Number(revisionBody.last_seq),
        {
          timeout: AGENT_READ_TIMEOUT_MS,
          description: 'the revised run page must reach the revision\'s last sequence',
        },
      );
      const revisedEvents = wireEventsOf(revisedPage);
      const revisedFinish = [...revisedEvents].reverse().find((event) => event.type === 'RUN_FINISHED');
      if (revisedFinish === undefined) throw new AgentWireFailure('the revised journal names no RUN_FINISHED');
      expect(outcomeTypeOf(revisedFinish), 'the appended current-gate projection is an interrupt')
        .toBe('interrupt');
      const revisedInterrupts = interruptsOf(revisedFinish);
      expect(revisedInterrupts, 'the appended projection names only the new current gate').toHaveLength(1);
      expect(revisedInterrupts[0].id, 'the appended interrupt id is the revision\'s new approval id')
        .toBe(newApprovalId);
      expect(revisedInterrupts[0].toolCallId, 'the revised gate keeps the original rendered toolCallId')
        .toBe(interrupt.toolCallId);
      expect(revisedInterrupts[0].message, 'the appended gate message is the ordered revision summary')
        .toBe(reorderedSummary.message);
      expect(revisedInterrupts[0].expiresAt, 'the appended gate keeps the inherited expiry')
        .toBe(interrupt.expiresAt);
      expect(revisedInterrupts[0].responseSchema, 'the revised gate keeps the unchanged S1 schema')
        .toEqual(APPROVAL_RESPONSE_SCHEMA);

      // A selection revision is not a conversation branch: no new message, turn, run or revision.
      const historyAfterRevision = await readThreadHistory(
        page.request, serviceUrl, headers, parked.identity.threadId,
      );
      expect(historyAfterRevision.transcriptRevision, 'the selection revision leaves transcript_revision unchanged')
        .toBe(historyBeforeRevision.transcriptRevision);
      expect(historyAfterRevision.entries, 'the selection revision leaves the canonical transcript byte-identical')
        .toEqual(historyBeforeRevision.entries);

      // The old tab cannot revise or Allow its superseded id. Both answers leave the new gate,
      // the Service reads and the credit balance unchanged.
      const staleRevision = await postSelectionRevision(
        page.request, serviceUrl, headers, rendered.runId, interrupt.id,
        { mode: 'items', wearable_item_ids: [firstGarment.id, secondGarment.id] },
      );
      expect(staleRevision.status, 'a revision against the superseded approval id answers 409').toBe(409);
      expect(staleRevision.body, 'the stale revision is a typed selection conflict')
        .toMatchObject({ error: 'selection_conflict', reason: 'approval_superseded' });
      const staleAllow = await postRunAgentInputRefusal(
        page.request,
        serviceUrl,
        agentSelectionHeaders(headers),
        {
          threadId: parked.identity.threadId,
          runId: randomUUID(),
          messages: [],
          resume: [{ interruptId: interrupt.id, status: 'resolved', payload: { approved: true } }],
        },
        'The stale-tab Allow of the superseded approval',
      );
      expect(staleAllow.status, 'the stale Allow answers a 200 refusal stream').toBe(200);
      expect(staleAllow.runErrors, 'the stale Allow gets one RUN_ERROR').toHaveLength(1);
      expect(staleAllow.runErrors[0].code, 'the superseded approval id is unknown to the current open set')
        .toBe('interrupt_unknown');
      expect((await listGenerations(page, serviceUrl, headers)).total,
        'neither the stale revision nor the stale Allow creates a generation').toBe(0);
      expect((await listOutfits(page, serviceUrl, headers)),
        'neither the stale revision nor the stale Allow saves an Outfit').toEqual([]);
      expect(await dailyCredits(page, serviceUrl, headers),
        'neither the stale revision nor the stale Allow spends a credit').toBe(baselineCredits);

      // Restart: after reload/re-summon only the revised current gate is rebuilt and actionable.
      await reloadAndOpenStylist(page);
      const rebuilt = await renderedStartVtoGate(
        page, 'The cold rebuilt revised garment gate', reorderedSummary.message,
      );
      await expectCurrentSelectionGate(page, reorderedSummary.message, 'The cold rebuilt revised garment gate');
      await expect(page.getByText(firstSummary.message, { exact: true }),
        'the cold rebuild no longer renders the superseded initial summary').toHaveCount(0);

      const allowed = await pressAllow(
        page, agentOrigin, serviceUrl, headers, rebuilt.gate,
        'The revised garment Allow continuation',
      );
      expect(allowed.status, 'the revised garment Allow continuation is accepted as a stream').toBe(200);
      expectWellFormedAguiStream(allowed.stream, 'The revised garment Allow continuation protocol run');
      expectAllowResume(allowed, parked.identity.threadId, revisedInterrupts,
        'The revised garment Allow continuation');
      const continued = protocolIdentityOf(allowed.stream, 'The revised garment Allow continuation protocol run');
      expect(continued.threadId, 'the revised Allow stays on the parked thread').toBe(parked.identity.threadId);
      expect(continued.durableRunId, 'the revised Allow resumes the same durable run')
        .toBe(parked.identity.durableRunId);

      const run = await waitForAgentRunPage(page.request, serviceUrl, headers, rendered.runId,
        (candidate) => candidate.terminal && candidate.events.length > 0
          && candidate.events[candidate.events.length - 1].kind === 'RUN_FINISHED', {
          timeout: AGENT_RUN_TERMINAL_WAIT_MS,
          description: 'the revised garment run must reach its terminal status',
        });
      expect(run.status, 'the final revised direct-garment selection succeeds').toBe('succeeded');
      const terminalEvents = wireEventsOf(run);
      expect(terminalEvents.filter((event) => event.type === 'RUN_ERROR'),
        'the revised garment run carries no RUN_ERROR').toHaveLength(0);
      const finalFinish = terminalEvents.filter((event) => event.type === 'RUN_FINISHED').at(-1);
      if (finalFinish === undefined) throw new AgentWireFailure('the revised run journal names no RUN_FINISHED');
      expect(statusOfTerminator(finalFinish), 'the revised run terminates succeeded').toBe('succeeded');

      // Effect: one credit, one generation, one Mode B Outfit created only after Allow.
      const generations = await listGenerations(page, serviceUrl, headers);
      for (const generation of generations.generations) {
        captured.push({ kind: 'outfit_generation', id: generation.id });
      }
      expect(generations.total, 'the final revised selection executes exactly one generation').toBe(1);
      expect(generations.generations).toHaveLength(1);
      const generation = generations.generations[0];
      expect(await dailyCredits(page, serviceUrl, headers),
        'the final revised selection spends exactly one credit').toBe(baselineCredits - 1);
      const outfitsAfter = await listOutfits(page, serviceUrl, headers);
      // Capture the owning Outfit as soon as the Service read shows it, before any assertion can
      // fail: this Allow is the only path that creates it and the attempt's own teardown must be
      // able to release it on a red path too.
      for (const outfit of outfitsAfter) {
        if (!captured.some((ref) => ref.kind === 'outfit' && ref.id === outfit.id)) {
          captured.push({ kind: 'outfit', id: outfit.id });
        }
      }
      expect(outfitsAfter, 'the final revised direct-garment selection saves one Outfit only after Allow')
        .toHaveLength(1);
      const createdOutfit = outfitsAfter[0];
      expect(createdOutfit.latestGeneration?.id,
        'the newly saved Outfit\'s owner read names the approved generation as its latest')
        .toBe(generation.id);
      expect([...createdOutfit.wearableItems.map((member) => member.id)].sort(),
        'the saved Outfit holds both approved garment ids').toEqual(
        [firstGarment.id, secondGarment.id].sort(),
      );
      expect(createdOutfit.generationCount, 'the newly saved Outfit has its one generation row').toBe(1);

      await expect(page.locator(TOOL_FALLBACK_APPROVAL),
        'the revised Allow settles with no open approval controls').toHaveCount(0);
      await expect(page.getByRole('group', { name: TRY_ON_SUMMARY_GROUP_NAME, exact: true }),
        'the revised Allow removes the selection summary').toHaveCount(0);
      await expectNoDangerBanner(page, 'The revised garment try-on turn');
      expect((await readPendingApprovals(page.request, serviceUrl, headers))
        .filter((approval) => approval.runId === rendered.runId),
      'the revised approval is no longer listed as pending').toEqual([]);

      expect(traffic.responses.filter((entry) => entry.status < 200 || entry.status >= 300),
        'every chat response of the revision scene must be 2xx').toEqual([]);
      expect(traffic.requests.filter((entry) => entry.method === 'POST' && entry.path.startsWith('/chat/approvals/')),
        'nothing may post to the deleted POST /chat/approvals/{id}').toEqual([]);
      expect(traffic.responses.filter((entry) => entry.method === 'POST' && entry.path === '/chat'),
        'only the initial turn and its final Allow continuation are chat POSTs').toHaveLength(2);
      expect(traffic.responses.filter((entry) => entry.method === 'POST'
        && entry.path === selectionRevisionPath(rendered.runId, interrupt.id)),
      'the in-card revision is the one non-decision revision POST').toHaveLength(1);

      productResult = 'passed';
    } finally {
      await captureAllSelectionEffectsBestEffort(page, serviceUrl, headers);
      traffic.stop();
    }
  });
});

test.describe('Stylist chat try-on clarifies bare and ambiguous references and rejects archived selections @regression @full-stack', () => {
  test.describe.configure({ retries: 0 });
  useAgentChatAttempt();

  test('asks for a real choice on bare and ambiguous references and rejects archived selections before any gate', async ({ page }) => {
    test.setTimeout(SELECTION_SCENARIO_TIMEOUT_MS);

    const serviceUrl = requireEnvironment('E2E_SERVICE_URL');
    const serviceJson = serviceJsonFor(serviceUrl);
    const agentOrigin = agentOriginOf(serviceUrl);
    const headers = serviceHeaders(authorization);

    const baselineCredits = await dailyCredits(page, serviceUrl, headers);
    expect(Number.isInteger(baselineCredits)).toBe(true);
    expect(baselineCredits).toBeGreaterThan(0);

    const firstGarment = await uploadTaggedGarment(page, serviceUrl, serviceJson, headers);
    captured.push({ kind: 'wardrobe_item', id: firstGarment.id });
    const secondGarment = await uploadTaggedGarment(page, serviceUrl, serviceJson, headers);
    captured.push({ kind: 'wardrobe_item', id: secondGarment.id });

    // Two saved Outfits share the exact name "Weekend Casual" but hold different members; a
    // third unique Outfit must also use a distinct member set because the existing Service
    // `POST /outfits` is find-or-create by member signature and would return (and keep the stored
    // name of) an already-existing Outfit for the same set. It holds both garments, so once the
    // first garment is archived that Outfit's whole member set is invalid under the Agent rules.
    const sharedOne = await createNamedOutfit(page, serviceUrl, headers, 'Weekend Casual', [firstGarment.id]);
    captured.push({ kind: 'outfit', id: sharedOne.id });
    const sharedTwo = await createNamedOutfit(page, serviceUrl, headers, 'Weekend Casual', [secondGarment.id]);
    captured.push({ kind: 'outfit', id: sharedTwo.id });
    const archivedOutfit = await createNamedOutfit(
      page, serviceUrl, headers, 'Archived Jacket Look', [firstGarment.id, secondGarment.id],
    );
    captured.push({ kind: 'outfit', id: archivedOutfit.id });
    const seeded = await listOutfits(page, serviceUrl, headers);
    expect(seeded.map((outfit) => outfit.id), 'the three fixture Outfits exist in creation order').toEqual([
      sharedOne.id, sharedTwo.id, archivedOutfit.id,
    ]);
    expect(new Set(seeded.map((outfit) => [...outfit.wearableItems.map((member) => member.id)].sort().join(','))).size,
      'the three fixture Outfits use three distinct member signatures').toBe(3);
    expect(seeded.filter((outfit) => outfit.name === 'Weekend Casual'),
      'two distinct saved Outfits carry the same ambiguous name').toHaveLength(2);

    const firstDisplayName = startVtoGarmentDisplayName(firstGarment.name);
    const secondDisplayName = startVtoGarmentDisplayName(secondGarment.name);
    const realCandidateNames = ['Weekend Casual', 'Archived Jacket Look', firstDisplayName, secondDisplayName];

    await openStylist(page);
    const traffic = recordAgentTraffic(page, agentOrigin);
    try {
      // 1. A bare "try this on" must ask, with real candidate names, and open no gate.
      const barePrompt = 'Try this on.';
      const bare = await sendNoGateTryOnTurn(
        page, agentOrigin, serviceUrl, headers, barePrompt, 'The bare try-on request',
      );
      expect(
        realCandidateNames.some((name) => bare.replyText.includes(name)),
        `the bare request's clarification names a real owner candidate (reply ${JSON.stringify(bare.replyText)})`,
      ).toBe(true);
      expect(/which|would you like|did you mean|choose|clarif|\?/i.test(bare.replyText),
        'the bare request asks a clarifying question instead of opening a gate').toBe(true);

      // 2. Two saved Outfits share the referenced name: the Agent asks which real one, with no gate.
      const ambiguousPrompt = 'Please try on my saved Outfit "Weekend Casual".';
      const ambiguous = await sendNoGateTryOnTurn(
        page, agentOrigin, serviceUrl, headers, ambiguousPrompt, 'The ambiguous duplicate-name request',
      );
      expect(ambiguous.replyText, 'the ambiguous reference clarification repeats the referenced Outfit name')
        .toContain('Weekend Casual');
      expect(
        ambiguous.replyText.includes(firstDisplayName) || ambiguous.replyText.includes(secondDisplayName),
        `the ambiguous reference clarification names a real member so the two candidates differ (reply ${JSON.stringify(ambiguous.replyText)})`,
      ).toBe(true);
      expect(/which|would you like|did you mean|choose|clarif|\?/i.test(ambiguous.replyText),
        'the ambiguous reference asks a clarifying question instead of opening a gate').toBe(true);

      // 3. The referenced Outfit now has an archived member: the Agent rejects the whole
      // selection before any receipt or gate. Archive through the Service, then read it back.
      const archivedItem = await archiveWardrobeItem(page, serviceUrl, headers, firstGarment.id);
      expect(archivedItem.id).toBe(firstGarment.id);
      expect(archivedItem.archivedAt, 'the selected member reads back archived before the invalid turn').not.toBeNull();
      const archivedPrompt = 'Please try on my saved Outfit "Archived Jacket Look".';
      const archivedTurn = await sendNoGateTryOnTurn(
        page, agentOrigin, serviceUrl, headers, archivedPrompt, 'The archived-Outfit request',
      );
      const archivedToolError = archivedTurn.events
        .filter((event) => event.type === 'TOOL_CALL_RESULT' && event.payload.toolCallId !== undefined)
        .map((event) => toolResultPayloadOf(event))
        .find((payload) => payload !== undefined && typeof payload.error === 'string');
      const archivedReasonVisible = archivedToolError !== undefined
        ? /archiv|storage box/i.test(String(archivedToolError.error))
        : /archiv|storage box|no longer available/i.test(archivedTurn.replyText);
      expect(archivedReasonVisible, 'the whole-selection refusal explains the archived member').toBe(true);

      // 4. A direct selection that includes the archived garment is also rejected whole.
      const archivedDirectPrompt = `Please try on these two wardrobe garments together: "${firstDisplayName}" (id ${firstGarment.id}) and "${secondDisplayName}" (id ${secondGarment.id}).`;
      const archivedDirect = await sendNoGateTryOnTurn(
        page, agentOrigin, serviceUrl, headers, archivedDirectPrompt, 'The archived-garment direct request',
      );
      const directToolError = archivedDirect.events
        .filter((event) => event.type === 'TOOL_CALL_RESULT' && event.payload.toolCallId !== undefined)
        .map((event) => toolResultPayloadOf(event))
        .find((payload) => payload !== undefined && typeof payload.error === 'string');
      const directReasonVisible = directToolError !== undefined
        ? /archiv|storage box/i.test(String(directToolError.error))
        : /archiv|storage box|no longer available/i.test(archivedDirect.replyText);
      expect(directReasonVisible, 'the direct whole-selection refusal explains the archived garment').toBe(true);

      // No clarification/refusal turn may have produced a gate, a generation, a credit debit
      // or a Mode B Outfit/save: the Service\'s own reads still show three seeded Outfits only.
      expect(await dailyCredits(page, serviceUrl, headers),
        'no clarification or whole-selection refusal spends a credit').toBe(baselineCredits);
      const generations = await listGenerations(page, serviceUrl, headers);
      for (const generation of generations.generations) {
        captured.push({ kind: 'outfit_generation', id: generation.id });
      }
      expect(generations.total, 'no clarification or whole-selection refusal starts a generation').toBe(0);
      const outfitsAfter = await listOutfits(page, serviceUrl, headers);
      expect(outfitsAfter.map((outfit) => outfit.id),
        'no clarification or whole-selection refusal creates or saves an Outfit').toEqual([
        sharedOne.id, sharedTwo.id, archivedOutfit.id,
      ]);
      expect(outfitsAfter.every((outfit) => outfit.generationCount === 0),
        'every seeded Outfit still has no generation').toBe(true);
      expect(await readPendingApprovals(page.request, serviceUrl, headers),
        'no clarification or whole-selection refusal leaves a pending approval').toEqual([]);

      expect(traffic.responses.filter((entry) => entry.status < 200 || entry.status >= 300),
        'every chat response of the clarification scene must be 2xx').toEqual([]);
      expect(traffic.responses.filter((entry) => entry.method === 'POST' && entry.path === '/chat'),
        'four no-gate turns were accepted as streams').toHaveLength(4);
      expect(traffic.requests.filter((entry) => entry.method === 'POST' && entry.path.startsWith('/chat/approvals/')),
        'nothing may post to the deleted POST /chat/approvals/{id}').toEqual([]);

      productResult = 'passed';
    } finally {
      await captureAllSelectionEffectsBestEffort(page, serviceUrl, headers);
      traffic.stop();
    }
  });
});
