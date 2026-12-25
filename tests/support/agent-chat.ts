import { expect } from '@playwright/test';
import type { APIRequestContext, APIResponse, Page, Response } from '@playwright/test';
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import { isJsonContentType } from './service-json-response.mjs';
import { normalizeTranscriptWhitespace } from './assistant-root-prose.ts';
import { CLIENT_VERSION_HEADER } from './client-version.ts';

export { normalizeTranscriptWhitespace };

/**
 * The deployed chat agent's own AG-UI surface (#460).
 *
 * The agent is a separate deployable (`AnyWear-Agent`) with its own ECS service and its own
 * database, but it is served by the **same** CloudFront origin as the Service: `/chat` and
 * `/chat/*` route to the agent target group. `AnyWear-Infra`'s gate job (`e2e-hold` before
 * #491's rename to `e2e-gate`) already uses that origin as `AGENT_URL`, so the suite needs no
 * new environment variable — the agent origin is the `E2E_SERVICE_URL` origin, and no workflow
 * surface changes.
 *
 * What the wire is, and therefore what this module can read:
 *
 *  - `POST /chat` takes an AG-UI `RunAgentInput` (`threadId`, `runId`, `messages`, `resume[]`,
 *    `state`, `forwardedProps.turnId`) and answers `text/event-stream` of **AG-UI 1.0 events**
 *    (`AnyWear-Meta` ADR-0045 §1). There is no `id: <seq>` frame field and no `data: [DONE]`:
 *    a stream ends with `RUN_FINISHED` or `RUN_ERROR`, and every persisted event carries its
 *    journal position in `metadata.anywear.seq` (ADR-0045 §6). The transport keepalive is an
 *    SSE **comment**, `: anywear-keepalive`, written at least once every 15 s and never more
 *    than 60 s apart while a stream is open, because CloudFront's origin read timeout and the
 *    ALB's idle timeout are both 60 s.
 *  - `GET /chat/runs/{id}/events?after_seq=<seq>` is the journal read that a reattach names.
 *    Its JSON page carries the *wire* events only — no audit kind appears in either form — so
 *    the recovery drill reads the protocol run identity (`runId` is `${durableRunId}#${attempt}`)
 *    rather than the retired `run_recovered` audit fact.
 *  - `GET /chat/approvals` remains the read-only reconciliation read a freshly mounted client
 *    uses to build a covered `resume[]`. `POST /chat/approvals/{id}` **does not exist**:
 *    `RunAgentInput.resume[]` is the only public decision ingress (ADR-0045 §5).
 *
 * The vocabulary is not redeclared here. Nothing in this repository imports `@ag-ui/core`; the
 * events are read structurally by their `type`, exactly as the deployed Client and Agent read
 * them, and a shape this module does not recognise is a named failure rather than a silent
 * empty observation.
 *
 * Every wait is a bounded `expect.poll` and never a latency assertion: each bound states the
 * platform behaviour it outlasts, and a wait that expires fails by name with what it last
 * observed, because the repository requires a required CI gate to fail clearly instead of
 * skipping. The Service's own user data (`GET /vto/generations`, `GET /outfits`,
 * `GET /users/me`, `POST /wardrobe/items/{id}/archive`) stays in the scenarios that own it.
 */

/** The agent's route prefix on the shared origin; the whole surface is under it. */
export const AGENT_CHAT_PREFIX = '/chat';

/** The AG-UI tool-approval gate reason a Path A approval park carries on the wire. */
export const APPROVAL_INTERRUPT_REASON = 'tool_call';

/** The one interrupt reason a credential park carries on the wire. */
export const AUTHORIZATION_INTERRUPT_REASON = 'anywear:authorization_required';

/**
 * S1: the seam-answerable approval response schema the Path A gate publishes
 * (`AnyWear-Agent` `src/agui/approval.ts`). It is the one schema the official
 * assistant-ui tool-approval seam answers: `approved` is required and `reason`
 * is an optional string. A bespoke schema would hide the whole gate batch.
 */
export const APPROVAL_RESPONSE_SCHEMA = Object.freeze({
  type: 'object',
  properties: Object.freeze({
    approved: Object.freeze({ type: 'boolean' }),
    reason: Object.freeze({ type: 'string' }),
  }),
  required: Object.freeze(['approved']),
});

/**
 * The #529 explicit try-on selection contract, as the Agent derives it from
 * owner-scoped Service reads.
 *
 * These are the exact literals the Agent's own summary builder emits
 * (`AnyWear-Agent` `src/tools/start-vto-selection.ts` and the delivered #527
 * policy copy in `src/agui/approval.ts`). The deployed scenario compares the
 * interrupt's `message`, rendered gate summary and revision-route `summary`
 * against these values; no Client-side display name, count or cost is ever
 * taken as the oracle.
 */
export const START_VTO_CREDIT_COST = 'one daily AI credit' as const;
export const START_VTO_APPROVAL_POLICY = 'The virtual try-on starts only when you choose Allow. Nothing is generated or charged without your approval.';
export const START_VTO_APPROVAL_MESSAGE_MAX_LENGTH = 2_048;
export const TRY_ON_SELECTION_VERSION = 1;
export const TRY_ON_SELECTION_MIN_CLIENT_VERSION = 24;

/** One member fact in an Agent try-on approval summary. */
export interface StartVtoSummaryItem {
  readonly id: string;
  readonly name: string | null;
  readonly display_name: string;
  readonly category: string | null;
  readonly archived: boolean;
  readonly has_image: boolean;
}

/** The server-derived `summary` of an explicit-selection gate. */
export interface StartVtoApprovalSummary {
  readonly kind: 'outfit' | 'garments';
  readonly outfit_name: string | null;
  readonly outfit_display_name: string | null;
  readonly items: readonly StartVtoSummaryItem[];
  readonly item_count: number;
  readonly reuse: 'saved_outfit' | 'existing_or_new_outfit';
  readonly credit_cost: typeof START_VTO_CREDIT_COST;
  readonly message: string;
}

/** One member fact as the E2E read it from the Service's own read model. */
export interface StartVtoSummaryItemFact {
  readonly id: string;
  readonly name: string | null;
  readonly category: string | null;
  readonly archived: boolean;
  readonly hasImage: boolean;
}

/** The Agent's whitespace/control normalization of a server-derived display name. */
function cleanStartVtoDisplayText(value: string): string {
  let cleaned = '';
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 32 || code === 127 || /\s/.test(char)) {
      if (!cleaned.endsWith(' ')) cleaned += ' ';
    } else {
      cleaned += char;
    }
  }
  return cleaned.trim();
}

export function startVtoOutfitDisplayName(name: string | null): string {
  if (name === null) return 'Untitled Outfit';
  const cleaned = cleanStartVtoDisplayText(name);
  return cleaned === '' ? 'Untitled Outfit' : cleaned;
}

export function startVtoGarmentDisplayName(name: string | null): string {
  if (name === null) return 'Wardrobe item';
  const cleaned = cleanStartVtoDisplayText(name);
  return cleaned === '' ? 'Wardrobe item' : cleaned;
}

function startVtoSummaryItems(facts: readonly StartVtoSummaryItemFact[]): readonly StartVtoSummaryItem[] {
  return facts.map((fact) => ({
    id: fact.id,
    name: fact.name,
    display_name: startVtoGarmentDisplayName(fact.name),
    category: fact.category,
    archived: fact.archived,
    has_image: fact.hasImage,
  }));
}

/**
 * Mirror the Agent's bounded message: the prefix keeps as much exact selection
 * as fits while the credit sentence and the #527 policy copy always remain.
 */
function boundedStartVtoApprovalMessage(prefix: string): string {
  const tail = ` One daily AI credit is the estimated cost when you choose Allow. ${START_VTO_APPROVAL_POLICY}`;
  const budget = START_VTO_APPROVAL_MESSAGE_MAX_LENGTH - tail.length;
  const head = prefix.length <= budget ? prefix : `${prefix.slice(0, Math.max(0, budget - 1))}…`;
  return `${head}${tail}`;
}

function pluralStartVto(count: number, one: string, many: string): string {
  return count === 1 ? one : many;
}

/** The exact saved-Outfit gate summary for the given owner facts. */
export function startVtoOutfitSummary(
  outfitName: string | null,
  facts: readonly StartVtoSummaryItemFact[],
): StartVtoApprovalSummary {
  const items = startVtoSummaryItems(facts);
  const displayName = startVtoOutfitDisplayName(outfitName);
  const names = items.map((item) => item.display_name);
  const prefix = `Try on saved Outfit "${displayName}" — ${items.length} ${pluralStartVto(items.length, 'garment', 'garments')}: ${names.join(', ')}.`;
  return {
    kind: 'outfit',
    outfit_name: outfitName,
    outfit_display_name: displayName,
    items,
    item_count: items.length,
    reuse: 'saved_outfit',
    credit_cost: START_VTO_CREDIT_COST,
    message: boundedStartVtoApprovalMessage(prefix),
  };
}

/** The exact ordered direct-garment gate summary for the given owner facts. */
export function startVtoGarmentSummary(
  facts: readonly StartVtoSummaryItemFact[],
): StartVtoApprovalSummary {
  const items = startVtoSummaryItems(facts);
  const names = items.map((item) => item.display_name);
  const prefix = `Try on ${items.length} selected ${pluralStartVto(items.length, 'garment', 'garments')}: ${names.join(', ')}. After you choose Allow, the existing Service reuses a matching saved Outfit if one exists; otherwise it creates and saves a new Outfit, then starts one try-on generation.`;
  return {
    kind: 'garments',
    outfit_name: null,
    outfit_display_name: null,
    items,
    item_count: items.length,
    reuse: 'existing_or_new_outfit',
    credit_cost: START_VTO_CREDIT_COST,
    message: boundedStartVtoApprovalMessage(prefix),
  };
}

/** The `try_on_selection` capability `GET /chat/capabilities` advertises. */
export interface AgentTryOnSelectionCapability {
  readonly version: 1;
  readonly minClientVersion: number;
}

/**
 * Read the deployed Agent's `try_on_selection` capability member.
 *
 * A missing or malformed member is a named failure: the picker and the
 * per-gate Allow floor are the feature under test, never an optional detail.
 */
export async function readAgentTryOnSelectionCapability(
  request: APIRequestContext,
  serviceUrl: string,
  headers: Record<string, string>,
): Promise<AgentTryOnSelectionCapability> {
  const url = agentURLOf(serviceUrl, '/capabilities');
  const capabilities = await readAgentCapabilities(request, serviceUrl, headers);
  const capability = capabilities.tryOnSelection;
  if (capability === undefined || capability.version !== TRY_ON_SELECTION_VERSION || capability.minClientVersion < 1) {
    throw new Error(
      `The deployed agent capabilities precondition failed: GET ${url} answered a malformed try_on_selection `
      + `(try_on_selection ${JSON.stringify(capability)})`,
    );
  }
  return { version: TRY_ON_SELECTION_VERSION, minClientVersion: capability.minClientVersion };
}

/** One typed selector the non-decision revision route accepts. */
export type StartVtoSelectionRequest =
  | { readonly mode: 'outfit'; readonly outfit_id: string }
  | { readonly mode: 'items'; readonly wearable_item_ids: readonly string[] };

/** One direct revision-route answer: its HTTP status and parsed JSON body. */
export interface SelectionRevisionAnswer {
  readonly status: number;
  readonly body: unknown;
}

/** The one revision route path. Nothing is appended after the approval id. */
export function selectionRevisionPath(runId: string, approvalId: string): string {
  return `/chat/runs/${encodeURIComponent(runId)}/approvals/${encodeURIComponent(approvalId)}/selection`;
}

/**
 * Post one non-decision selection revision directly (the stale-id probes).
 *
 * The browser's own revision is read from the response it received; this
 * direct caller only proves what an old id, an old tab or a concurrent loser
 * gets from the deployed Agent.
 */
export async function postSelectionRevision(
  request: APIRequestContext,
  serviceUrl: string,
  headers: Record<string, string>,
  runId: string,
  approvalId: string,
  selection: StartVtoSelectionRequest,
): Promise<SelectionRevisionAnswer> {
  const response = await request.post(agentURLOf(serviceUrl, selectionRevisionPath(runId, approvalId)), {
    headers: { ...withAgentClientVersion(headers), Accept: 'application/json', 'Content-Type': 'application/json' },
    data: JSON.stringify(selection),
    timeout: AGENT_READ_TIMEOUT_MS,
  });
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    body = undefined;
  }
  return { status: response.status(), body };
}

/**
 * A `POST /chat` answer that terminates in a pre-write refusal instead of a
 * journaled run: the bridge writes one unsequenced `RUN_ERROR` frame.
 */
export interface RunRefusalAnswer {
  readonly status: number;
  readonly body: string;
  readonly runErrors: readonly Record<string, unknown>[];
}

/**
 * Post one RunAgentInput whose answer is expected to be a refusal.
 *
 * `chatStreamOf` deliberately requires a persisted `metadata.anywear.seq`, so
 * the unsequenced `RUN_ERROR` refusal stream is read through the SSE framing
 * directly. Every refusal the scenarios assert is checked for both its HTTP
 * status (200 with a `RUN_ERROR` frame, or the typed 4xx JSON) and its code.
 */
export async function postRunAgentInputRefusal(
  request: APIRequestContext,
  serviceUrl: string,
  headers: Record<string, string>,
  body: DirectRunAgentInputBody,
  description: string,
): Promise<RunRefusalAnswer> {
  const response = await request.post(agentURLOf(serviceUrl, ''), {
    headers: { ...withAgentClientVersion(headers), Accept: 'text/event-stream', 'Content-Type': 'application/json' },
    data: JSON.stringify(body),
    timeout: AGENT_STREAM_BODY_TIMEOUT_MS,
  });
  const status = response.status();
  const raw = await response.text();
  if (status !== 200) return { status, body: raw, runErrors: [] };
  const runErrors: Record<string, unknown>[] = [];
  for (const frame of parseSseFrames(raw)) {
    for (const field of frame.fields) {
      if (field.name !== 'data') continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(field.value);
      } catch {
        throw new AgentWireFailure(`${description}: the refusal stream carries a data frame that is not JSON`);
      }
      if (isRecord(parsed) && parsed.type === 'RUN_ERROR') runErrors.push(parsed);
    }
  }
  return { status, body: raw, runErrors };
}

/** The JSON payload of one `TOOL_CALL_RESULT` content string, when it is an object. */
export function toolResultPayloadOf(event: AguiEvent): Record<string, unknown> | undefined {
  if (event.type !== 'TOOL_CALL_RESULT') return undefined;
  const content = event.payload.content;
  if (typeof content !== 'string') return undefined;
  try {
    const parsed: unknown = JSON.parse(content);
    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/** The transport keepalive comment's payload, without the leading `: `. */
export const KEEPALIVE_COMMENT = 'anywear-keepalive';

/**
 * The distinct root of the delivered #508 I+B one-slot pending reply.
 *
 * The #517/#528 summoned layer renders live, parked and settled
 * assistant replies as `aui_assistant-message-root` and does not render this marker. The
 * selector survives because `renderedAssistantTranscript` reads both shapes and the delivered
 * `/stylist` route still uses the pending slot until the Client rollout replaces it.
 */
export const PENDING_ASSISTANT_REPLY_SLOT = '[data-slot="aui_assistant-message-pending"]';

/**
 * The agent origin: the Service origin, because the edge routes `/chat` and `/chat/*` to the
 * agent target group. There is no separate `AGENT_URL` variable to add or read.
 */
export function agentOriginOf(serviceUrl: string): string {
  return new URL(serviceUrl).origin;
}

/** One absolute agent URL on that origin, such as `/chat/health` or `/chat/runs/<id>/events`. */
export function agentURLOf(serviceUrl: string, path: string): string {
  return agentOriginOf(serviceUrl) + AGENT_CHAT_PREFIX + path;
}

/**
 * A browser-response predicate scoped to the agent, for one method and path.
 *
 * It deliberately differs from `serviceResponseMatcher`: the chat stream answers
 * `text/event-stream`, so requiring a JSON content type (which the Service's own predicate
 * does) would never match the `POST /chat` stream. The origin scope and the
 * document-navigation exclusion are the two properties that keep the Client SPA's own
 * fallback document from satisfying a race.
 */
export function agentResponseMatcher(
  agentOrigin: string,
  criteria: { method?: string; path?: string | RegExp } = {},
): (response: Response) => boolean {
  return (response) => {
    const request = response.request();
    if (request.resourceType() === 'document') return false;
    if (criteria.method !== undefined && request.method() !== criteria.method) return false;
    const url = new URL(response.url());
    if (url.origin !== agentOrigin) return false;
    if (criteria.path === undefined) return true;
    return typeof criteria.path === 'string' ? url.pathname === criteria.path : criteria.path.test(url.pathname);
  };
}

/** The JSON answer of one agent read, or `undefined` when the body is not JSON. */
async function agentJsonBody(response: APIResponse): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return undefined;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function textOf(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function numberOf(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) ? value : undefined;
}

/** A Service-shaped agent error code from a JSON body, or `undefined` when the body is not that shape. */
function errorCodeOf(body: unknown): string | undefined {
  if (!isRecord(body)) return undefined;
  return textOf(body.error);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The bound on the public identity read; a health read is one unauthenticated GET. */
export const AGENT_HEALTH_TIMEOUT_MS = 15_000;

/** The bound on one run-page read or one approvals read. */
export const AGENT_READ_TIMEOUT_MS = 30_000;

/**
 * The per-scenario bounds, as the waits that enforce them.
 *
 * Each is a ceiling on the platform behaviour it outlasts, never a measurement of observed
 * latency: the official approval gate, the decision's dispatch, the run's terminal status, the
 * observation of a refused tool call, and the first eligible sweep after a killed lease
 * expires. A wait that reaches its ceiling fails by name with what it last observed.
 */
export const AGENT_CARD_WAIT_MS = 120_000;
export const AGENT_APPROVAL_ROW_WAIT_MS = 15_000;
export const AGENT_DECISION_WAIT_MS = 15_000;
export const AGENT_RUN_TERMINAL_WAIT_MS = 300_000;
export const AGENT_TOOL_FAILURE_WAIT_MS = 15_000;
export const AGENT_RECOVERY_SETTLED_WAIT_MS = 180_000;

/**
 * The 60 s idle window the keepalive exists to stay inside.
 *
 * CloudFront's origin read timeout and the ALB's idle timeout are both 60 s, so a stream that
 * goes this long without a byte is closed by the edge. The bridge writes `: anywear-keepalive`
 * at a 15 s cadence, which is what makes the assertion below a statement about the platform
 * bound rather than a measurement of the observed cadence.
 */
export const AGENT_IDLE_WINDOW_MS = 60_000;

/**
 * How long one journal tail is read while the keepalive is observed.
 *
 * Two full 60 s windows would be 120 s; 90 s is enough to observe a keepalive that respects the
 * bound (the cadence is 15 s) and still lets a stream that never writes one be reported as the
 * violation it is, rather than as a read that timed out.
 */
export const AGENT_KEEPALIVE_OBSERVE_MS = 90_000;

/**
 * The bound on the body of one `POST /chat` stream.
 *
 * A chat stream is not idle: it carries the model's events and ends with its terminator, so
 * this is a ceiling on the deployment answering at all. A stream that never terminates is a
 * named failure.
 */
export const AGENT_STREAM_BODY_TIMEOUT_MS = 180_000;

/**
 * The bound on a created generation becoming deletable.
 *
 * `DELETE /vto/generations/{id}` refuses a generation that is still `Pending` or `Processing`,
 * so the attempt's teardown waits inside the scenario's own budget. It is deliberately shorter
 * than the VTO platform's 900 s worker-recovery floor: the scene budgets are the binding bounds,
 * and a generation a worker replacement interrupts past this wait is reported as the separate
 * teardown-gate failure the repository already owns rather than extending the scenario by a
 * recovery floor.
 */
export const AGENT_GENERATION_DELETABLE_WAIT_MS = 120_000;

/**
 * The agent's public identity, as `GET /chat/health` states it.
 *
 * The scenarios never assert a revision — that is the gate's `preflight` — they assert that the
 * deployed agent answered with a usable identity at all, so a conversation that fails later is
 * never confused with an agent that was not wired.
 */
export interface AgentHealth {
  readonly status: string;
  readonly agentCommit: string;
  readonly agentImageDigest: string;
  readonly minimumClientVersion: number;
}

/**
 * The scenarios' precondition: the deployed agent answered `GET /chat/health` with its identity.
 *
 * A refusal here is a **named failure**, never a skip: a gate whose agent is unreachable must
 * be red for that reason, and the message names the URL, the status and the typed body code the
 * agent answered with. It reads no environment itself, so `playwright test --list` can load a
 * spec that imports this module with no E2E environment.
 */
export async function assertAgentHealthy(
  request: APIRequestContext,
  serviceUrl: string,
): Promise<AgentHealth> {
  const url = agentURLOf(serviceUrl, '/health');
  let response: APIResponse;
  try {
    response = await request.get(url, {
      headers: { Accept: 'application/json' },
      timeout: AGENT_HEALTH_TIMEOUT_MS,
    });
  } catch (error) {
    throw new Error(
      `The deployed agent health precondition failed: GET ${url} could not be read (${messageOf(error)}). `
      + 'The chat scenarios never skip this precondition, so this attempt is red for an environment reason',
      { cause: error },
    );
  }
  const status = response.status();
  const body = await agentJsonBody(response);
  if (status !== 200) {
    const code = errorCodeOf(body);
    throw new Error(
      `The deployed agent health precondition failed: GET ${url} answered HTTP ${status}${code === undefined ? '' : ` (${code})`}. `
      + 'The agent was not readable, so no conversation could be driven against it',
    );
  }
  if (!isRecord(body)) {
    throw new Error(`The deployed agent health precondition failed: GET ${url} answered 200 with no JSON identity`);
  }
  const agentCommit = textOf(body.agent_commit);
  const agentImageDigest = textOf(body.agent_image_digest);
  const minimumClientVersion = body.minimum_client_version;
  if (agentCommit === undefined || agentImageDigest === undefined
    || typeof minimumClientVersion !== 'number' || !Number.isSafeInteger(minimumClientVersion)) {
    throw new Error(
      `The deployed agent health precondition failed: GET ${url} answered a malformed identity `
      + `(agent_commit ${JSON.stringify(body.agent_commit)}, agent_image_digest ${JSON.stringify(body.agent_image_digest)}, `
      + `minimum_client_version ${JSON.stringify(body.minimum_client_version)})`,
    );
  }
  return {
    status: textOf(body.status) ?? 'ok',
    agentCommit,
    agentImageDigest,
    minimumClientVersion,
  };
}

/** The `native_thread_tree` capability the Phase 2 contract advertises. */
export interface AgentNativeThreadTreeCapability {
  readonly version: 1;
  readonly minClientVersion: number;
}

/** The capability facts the suite reads from `GET /chat/capabilities`. */
export interface AgentCapabilities {
  readonly nativeThreadTree: AgentNativeThreadTreeCapability;
  readonly tryOnSelection: {
    readonly version: number;
    readonly minClientVersion: number;
  } | undefined;
}

/**
 * Validate the deployed Agent's capability declaration (#549 Option A).
 *
 * The native thread tree is the Phase 2 live contract: its member must exist with version 1
 * and a positive integer floor. The retired #528 flags (`edit`, `retry`, `revision_cursor`)
 * must be absent, never merely false. A missing, malformed or stale capability is a named
 * failure: the suite never guesses a protocol or falls back to the removed single-branch one.
 */
export function parseAgentCapabilities(body: unknown, where: string): AgentCapabilities {
  if (!isRecord(body)) {
    throw new Error(`${where}: the capabilities body is not a JSON object`);
  }
  for (const retired of ['edit', 'retry', 'revision_cursor']) {
    if (Object.prototype.hasOwnProperty.call(body, retired)) {
      throw new Error(
        `${where}: the retired #528 capability ${retired} is still advertised; `
        + 'the native thread-tree contract removes it',
      );
    }
  }
  const rawTree = body.native_thread_tree;
  if (!isRecord(rawTree) || rawTree.version !== 1) {
    throw new Error(
      `${where}: no native_thread_tree capability version 1 is advertised `
      + `(native_thread_tree ${JSON.stringify(rawTree)})`,
    );
  }
  const minClientVersion = rawTree.min_client_version;
  if (typeof minClientVersion !== 'number' || !Number.isSafeInteger(minClientVersion) || minClientVersion < 1) {
    throw new Error(
      `${where}: native_thread_tree.min_client_version is ${JSON.stringify(minClientVersion)} `
      + 'instead of a positive integer',
    );
  }
  let tryOnSelection: AgentCapabilities['tryOnSelection'];
  if (body.try_on_selection !== undefined) {
    const rawSelection = body.try_on_selection;
    const selectionMin = isRecord(rawSelection) ? rawSelection.min_client_version : undefined;
    if (!isRecord(rawSelection) || typeof rawSelection.version !== 'number'
      || typeof selectionMin !== 'number' || !Number.isSafeInteger(selectionMin) || selectionMin < 0) {
      throw new Error(`${where}: try_on_selection is malformed (${JSON.stringify(rawSelection)})`);
    }
    tryOnSelection = { version: rawSelection.version, minClientVersion: selectionMin };
  }
  return {
    nativeThreadTree: { version: 1, minClientVersion },
    tryOnSelection,
  };
}

/** The floor every direct Agent request in this suite presents once the capabilities resolve it. */
let agentClientVersionFloor: number | undefined;

/** The resolved native thread-tree floor, or a named failure before it was resolved. */
export function resolveAgentClientVersionFloor(): number {
  if (agentClientVersionFloor === undefined) {
    throw new Error(
      'No native_thread_tree.min_client_version has been resolved from the deployed Agent; '
      + 'refusing to guess a direct Agent request version floor',
    );
  }
  return agentClientVersionFloor;
}

/**
 * Replace the Service floor with the resolved native thread-tree floor for an Agent request.
 *
 * Direct Service requests keep `minimum-supported-client.json` through `CLIENT_VERSION_HEADERS`.
 * Agent stateful `/chat/**` reads and writes present the floor the Agent itself advertises in
 * `native_thread_tree.min_client_version`, which can be higher than the Service floor. A
 * request made before that capability is resolved is a named failure, never a 21/25 guess.
 */
export function withAgentClientVersion(headers: Record<string, string>): Record<string, string> {
  return { ...headers, [CLIENT_VERSION_HEADER]: String(resolveAgentClientVersionFloor()) };
}

/**
 * Adopt an explicit floor for an offline wire-reader unit test.
 *
 * Deployed scenarios must use {@link resolveAndAdoptAgentClientVersionFloor}, which requires
 * the live `native_thread_tree` capability. This explicit setter exists only so a Node unit
 * test with a fake request context can exercise the headers a reader sends; it never reads a
 * capability or guesses a deployed value.
 */
export function adoptAgentClientVersionFloorForOfflineTest(floor: number): void {
  if (!Number.isSafeInteger(floor) || floor < 1) {
    throw new RangeError(`An offline Agent client-version floor must be a positive integer, got ${String(floor)}`);
  }
  agentClientVersionFloor = floor;
}

/**
 * Read the live Client's compiled version from its public build metadata.
 *
 * The Client is the deployed consumer this tuple qualifies; its own version is the probe the
 * browser presents. It is read from the same `build-metadata.json` the gate preflight reads.
 */
export async function readLiveClientVersion(
  request: APIRequestContext,
  clientUrl: string,
): Promise<number> {
  const metadataUrl = new URL('/build-metadata.json', `${clientUrl.replace(/\/+$/, '')}/`).toString();
  let response: APIResponse;
  try {
    response = await request.get(metadataUrl, {
      headers: { Accept: 'application/json' },
      timeout: AGENT_READ_TIMEOUT_MS,
    });
  } catch (error) {
    throw new Error(
      `The deployed Client version read failed: GET ${metadataUrl} could not be read (${messageOf(error)})`,
      { cause: error },
    );
  }
  if (response.status() !== 200) {
    throw new Error(`The deployed Client version read failed: GET ${metadataUrl} answered HTTP ${response.status()}`);
  }
  const body = await agentJsonBody(response);
  const version = isRecord(body) ? body.client_version : undefined;
  if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 1) {
    throw new Error(
      `The deployed Client version read failed: ${metadataUrl} states client_version ${JSON.stringify(version)} `
      + 'instead of a positive integer',
    );
  }
  return version;
}

/**
 * Read `GET /chat/capabilities` at the resolved native thread-tree floor.
 *
 * Every direct Agent capability read is made at the floor the tree contract requires; the
 * returned object has already been validated against the Option A shape.
 */
export async function readAgentCapabilities(
  request: APIRequestContext,
  serviceUrl: string,
  headers: Record<string, string>,
): Promise<AgentCapabilities> {
  const url = agentURLOf(serviceUrl, '/capabilities');
  const response = await request.get(url, {
    headers: { ...withAgentClientVersion(headers), Accept: 'application/json' },
    timeout: AGENT_READ_TIMEOUT_MS,
  });
  if (response.status() !== 200) {
    throw new Error(`The deployed agent capabilities precondition failed: GET ${url} answered HTTP ${response.status()}`);
  }
  return parseAgentCapabilities(await agentJsonBody(response), `GET ${url}`);
}

/**
 * Resolve the direct-Agent version floor from the deployed capability.
 *
 * The probe uses the live Client's own compiled version, because an Agent request must already
 * carry some version before the capability (which advertises the floor) can be read. A refusal
 * or a missing/malformed `native_thread_tree` member fails by name; a Client lower than the
 * advertised floor also fails by name. The selected floor is exactly
 * `native_thread_tree.min_client_version`, never the Service's general floor.
 */
export async function resolveAndAdoptAgentClientVersionFloor(
  request: APIRequestContext,
  serviceUrl: string,
  authorization: string,
  clientUrl: string,
): Promise<number> {
  const clientVersion = await readLiveClientVersion(request, clientUrl);
  const url = agentURLOf(serviceUrl, '/capabilities');
  const response = await request.get(url, {
    headers: {
      Authorization: authorization,
      [CLIENT_VERSION_HEADER]: String(clientVersion),
      Accept: 'application/json',
    },
    timeout: AGENT_READ_TIMEOUT_MS,
  });
  const status = response.status();
  const body = await agentJsonBody(response);
  if (status !== 200) {
    const detail = isRecord(body)
      ? JSON.stringify({
        error: body.error,
        minimum_client_version: body.minimum_client_version,
        received_client_version: body.received_client_version,
      })
      : '(the refusal carried no JSON object)';
    throw new Error(
      `The deployed Agent capabilities probe at the live Client version ${clientVersion} failed: `
      + `GET ${url} answered HTTP ${status} ${detail}. The native thread-tree floor cannot be selected `
      + 'without a readable native_thread_tree capability',
    );
  }
  const capabilities = parseAgentCapabilities(body, `GET ${url}`);
  const floor = capabilities.nativeThreadTree.minClientVersion;
  if (clientVersion < floor) {
    throw new Error(
      `The deployed Client version ${clientVersion} is below the Agent's native_thread_tree.min_client_version ${floor}; `
      + 'the tuple cannot present the floor the tree contract requires',
    );
  }
  agentClientVersionFloor = floor;
  return floor;
}

// ---------------------------------------------------------------------------------------------
// The AG-UI wire model.
//
// An event is read by its published `type`, as the deployed ends read it: nothing below lists
// the vocabulary, and a shape this module cannot place is reported by name instead of being
// dropped, so a page whose shape moved can never read as "zero events".
// ---------------------------------------------------------------------------------------------

/** One committed wire event, as the run page reports it and as its own payload restates it. */
export interface AguiEvent {
  /** The journal position: `chat.events.seq`, also carried as `metadata.anywear.seq`. */
  readonly seq: number;
  /** The event's published `type` (`RUN_STARTED`, `TOOL_CALL_RESULT`, …). */
  readonly type: string;
  /** The complete AG-UI event this row stored. */
  readonly payload: Record<string, unknown>;
}

/** One committed event on the run's page, before its payload is placed on the wire. */
export interface AgentRunEvent {
  readonly seq: number;
  readonly kind: string;
  readonly childRunId: string | null;
  readonly payload: unknown;
  readonly createdAt: string;
}

/** The run's own event page (`GET /chat/runs/{id}/events`, `Accept: application/json`). */
export interface AgentRunPage {
  readonly runId: string;
  readonly status: string;
  readonly terminal: boolean;
  /** The page's own `last_seq`; a reattach names it and a positioned read is checked against it. */
  readonly lastSeq: number;
  readonly events: readonly AgentRunEvent[];
}

/** A run-page continuation this read cannot follow safely (ADR-0045 §6, `events-page.ts`). */
export class AgentRunPageFailure extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AgentRunPageFailure';
  }
}

/**
 * The most run pages one `readAgentRunPage` call follows.
 *
 * A page carries up to 1,000 events and a run's journal is bounded by its own terminal
 * recording, so 100 pages is far beyond any complete read. The bound exists so a cursor that
 * advances while still claiming there is more can never make the helper loop indefinitely.
 */
export const AGENT_RUN_PAGE_MAX_PAGES = 100;

type AgentRunPageContinuationReason = 'event_limit' | 'byte_limit' | 'event_too_large';

interface AgentRunPageContinuation {
  readonly reason: AgentRunPageContinuationReason;
  readonly nextSeq: number;
  readonly accept: 'application/json' | 'text/event-stream';
}

const AGENT_RUN_PAGE_CONTINUATION_ACCEPT: Record<
  AgentRunPageContinuationReason,
  'application/json' | 'text/event-stream'
> = {
  event_limit: 'application/json',
  byte_limit: 'application/json',
  event_too_large: 'text/event-stream',
};

function parseRunEvent(value: unknown): AgentRunEvent | undefined {
  if (!isRecord(value)) return undefined;
  const seq = numberOf(value.seq);
  const kind = textOf(value.kind);
  if (seq === undefined || kind === undefined) return undefined;
  const childRunId = value.child_run_id;
  return {
    seq,
    kind,
    childRunId: typeof childRunId === 'string' ? childRunId : null,
    payload: value.payload,
    createdAt: textOf(value.created_at) ?? '',
  };
}

/** Validate one `continuation` marker against the Agent's `events-page.ts` contract. */
function parseAgentRunPageContinuation(
  value: unknown,
  url: string,
  lastSeq: number,
): AgentRunPageContinuation {
  if (!isRecord(value)) {
    throw new AgentRunPageFailure(
      `The deployed agent's run page read failed: GET ${url} answered a continuation that is not an object `
      + `(${JSON.stringify(value)})`,
    );
  }
  const reason = value.reason;
  if (reason !== 'event_limit' && reason !== 'byte_limit' && reason !== 'event_too_large') {
    throw new AgentRunPageFailure(
      `The deployed agent's run page read failed: GET ${url} answered continuation reason `
      + `${JSON.stringify(value.reason)}; expected event_limit, byte_limit or event_too_large`,
    );
  }
  const nextSeq = numberOf(value.next_seq);
  if (nextSeq === undefined || nextSeq <= lastSeq) {
    throw new AgentRunPageFailure(
      `The deployed agent's run page read failed: GET ${url} answered continuation next_seq `
      + `${JSON.stringify(value.next_seq)} for last_seq ${lastSeq}; next_seq must be greater than last_seq`,
    );
  }
  const accept = AGENT_RUN_PAGE_CONTINUATION_ACCEPT[reason];
  if (value.accept !== accept) {
    throw new AgentRunPageFailure(
      `The deployed agent's run page read failed: GET ${url} answered continuation accept `
      + `${JSON.stringify(value.accept)} for reason ${reason}; expected ${accept}`,
    );
  }
  return { reason, nextSeq, accept };
}

/**
 * One run read from `afterSeq` through the journal's end, following every JSON continuation.
 *
 * `afterSeq` is the warm reattach's own parameter: a client that lost a stream reconnects with
 * the position it last applied, and the read answers only what is committed after it. Each
 * JSON page is bounded by the agent (1,000 events or 204,800 bytes), so a page stopped at
 * either bound carries a `continuation`; the read follows it at `after_seq=last_seq`, never
 * `next_seq`, which names the first event that page did not deliver. The next request sends
 * `Accept: continuation.accept`, every page's events are accumulated in order, and the
 * returned status, terminal and `lastSeq` are the final page's. A malformed or
 * non-progressing continuation is a named `AgentRunPageFailure`; `event_too_large` is refused
 * by name because this JSON-only read does not implement the SSE replay that continuation
 * asks for.
 */
export async function readAgentRunPage(
  request: APIRequestContext,
  serviceUrl: string,
  runId: string,
  headers: Record<string, string>,
  afterSeq = 0,
): Promise<AgentRunPage> {
  const events: AgentRunEvent[] = [];
  let requestAfterSeq = afterSeq;
  let accept = 'application/json';
  for (let pageNumber = 1; ; pageNumber += 1) {
    if (pageNumber > AGENT_RUN_PAGE_MAX_PAGES) {
      throw new AgentRunPageFailure(
        `The deployed agent's run page read for ${runId} exceeded the ${AGENT_RUN_PAGE_MAX_PAGES}-page bound `
        + `at after_seq=${requestAfterSeq}`,
      );
    }
    const url = agentURLOf(serviceUrl, `/runs/${encodeURIComponent(runId)}/events?after_seq=${requestAfterSeq}`);
    const response = await request.get(url, {
      headers: { ...withAgentClientVersion(headers), Accept: accept },
      timeout: AGENT_READ_TIMEOUT_MS,
    });
    const status = response.status();
    if (status !== 200) {
      const code = errorCodeOf(await agentJsonBody(response));
      throw new Error(
        `The deployed agent's run page read failed: GET ${url} answered HTTP ${status}${code === undefined ? '' : ` (${code})`}`,
      );
    }
    const contentType = response.headers()['content-type'];
    if (!isJsonContentType(contentType)) {
      throw new Error(
        `The deployed agent's run page read failed: GET ${url} answered content-type ${String(contentType)} instead of JSON`,
      );
    }
    const body: unknown = await agentJsonBody(response);
    if (!isRecord(body)) {
      throw new Error(`The deployed agent's run page read failed: GET ${url} answered no JSON object`);
    }
    const observedRunId = textOf(body.run_id);
    const runStatus = textOf(body.status);
    const terminal = body.terminal;
    const lastSeq = numberOf(body.last_seq);
    const rawEvents = body.events;
    if (observedRunId !== runId || runStatus === undefined || typeof terminal !== 'boolean'
      || lastSeq === undefined || !Array.isArray(rawEvents)) {
      throw new Error(
        `The deployed agent's run page read failed: GET ${url} answered a malformed page `
        + `(run_id ${JSON.stringify(body.run_id)}, status ${JSON.stringify(body.status)}, `
        + `terminal ${JSON.stringify(body.terminal)}, last_seq ${JSON.stringify(body.last_seq)}, `
        + `events ${Array.isArray(body.events) ? 'array' : JSON.stringify(body.events)})`,
      );
    }
    for (const value of rawEvents) {
      const event = parseRunEvent(value);
      if (event === undefined) {
        throw new Error(`The deployed agent's run page read failed: GET ${url} answered an event without a seq and kind`);
      }
      events.push(event);
    }
    if (body.continuation === undefined) {
      return { runId: observedRunId, status: runStatus, terminal, lastSeq, events };
    }
    const continuation = parseAgentRunPageContinuation(body.continuation, url, lastSeq);
    if (continuation.reason === 'event_too_large') {
      throw new AgentRunPageFailure(
        `The deployed agent's run page read stopped for ${runId} at after_seq=${requestAfterSeq} with `
        + `event_too_large at last_seq=${lastSeq} (next_seq ${continuation.nextSeq}); `
        + `Accept: ${continuation.accept} would replay it over SSE, which readAgentRunPage does not support`,
      );
    }
    if (lastSeq <= requestAfterSeq) {
      throw new AgentRunPageFailure(
        `The deployed agent's run page read for ${runId} did not make progress: GET ${url} answered `
        + `last_seq ${lastSeq} with a continuation, which is not beyond the request's after_seq=${requestAfterSeq}`,
      );
    }
    requestAfterSeq = lastSeq;
    accept = continuation.accept;
  }
}

/** The run page's events placed on the wire: `kind` is the payload's own `type`, `seq` is `metadata.anywear.seq`. */
export function wireEventsOf(page: AgentRunPage): AguiEvent[] {
  return page.events.map((event) => {
    if (!isRecord(event.payload)) {
      throw new AgentWireFailure(
        `The run page for ${page.runId} carries a ${event.kind} row (seq ${event.seq}) whose payload is not a JSON object`,
      );
    }
    const type = textOf(event.payload.type);
    if (type === undefined) {
      throw new AgentWireFailure(
        `The run page for ${page.runId} carries a seq ${event.seq} row whose payload names no event type`,
      );
    }
    if (type !== event.kind) {
      throw new AgentWireFailure(
        `The run page for ${page.runId} carries a seq ${event.seq} row whose column kind ${event.kind} `
        + `disagrees with its payload type ${type}`,
      );
    }
    const position = seqOfEvent(event.payload);
    if (position === undefined) {
      throw new AgentWireFailure(
        `The run page for ${page.runId} carries a ${type} row (seq ${event.seq}) without metadata.anywear.seq, `
        + 'so a reattach cannot name the position it applied',
      );
    }
    if (position !== event.seq) {
      throw new AgentWireFailure(
        `The run page for ${page.runId} carries a ${type} row at seq ${event.seq} whose metadata.anywear.seq is ${position}`,
      );
    }
    return { seq: event.seq, type, payload: event.payload };
  });
}

/** The journal position one event carries in `metadata.anywear.seq`. */
export function seqOfEvent(event: unknown): number | undefined {
  if (!isRecord(event) || !isRecord(event.metadata)) return undefined;
  const anywear = event.metadata.anywear;
  if (!isRecord(anywear)) return undefined;
  return numberOf(anywear.seq);
}

/**
 * One protocol run: a `RUN_STARTED` and the events up to and including its terminator.
 *
 * The protocol run is one *invocation*, not one conversation turn: a parked run closes its run
 * with an interrupting `RUN_FINISHED`, and the continuation is a **new** protocol run on the
 * same `threadId` whose `runId` is `${durableRunId}#${attempt}` (ADR-0045 §4). Its identity is
 * therefore how many invocations the run took and what each one did.
 */
export interface ProtocolRun {
  /** The wire `runId`, `${durableRunId}#${attempt}`. */
  readonly runId: string;
  /** `chat.runs.conversation_id`: the same value on every invocation of one conversation. */
  readonly threadId: string;
  /** The attempt suffix `chat.runs.attempt` states for this invocation. */
  readonly attempt: number;
  /** The events from `RUN_STARTED` through the terminator, in journal order. */
  readonly events: readonly AguiEvent[];
  /** The terminator: `RUN_FINISHED` or `RUN_ERROR`. */
  readonly terminator: AguiEvent;
}

/** The protocol run's attempt suffix, from its `${durableRunId}#${attempt}` identity. */
export function attemptOfRunId(runId: string): number | undefined {
  const hash = runId.lastIndexOf('#');
  if (hash < 0) return undefined;
  const suffix = runId.slice(hash + 1);
  return /^(0|[1-9][0-9]*)$/.test(suffix) ? Number(suffix) : undefined;
}

/** The durable run one wire `runId` names: `${durableRunId}#${attempt}` -> `${durableRunId}`. */
export function durableRunIdOfRunId(runId: string): string | undefined {
  const hash = runId.lastIndexOf('#');
  return hash <= 0 ? undefined : runId.slice(0, hash);
}

/**
 * The raw messages the run's last `MESSAGES_SNAPSHOT` carried.
 *
 * A parked run publishes one before its interrupting `RUN_FINISHED`. After #500's
 * conversation-wide history decision this is the **current run's** transcript only: a cold
 * rebuild restores prior runs from the stored parented tree's committed nodes (the active
 * durable run has no terminal assistant node yet), and native resume replays this run's
 * journal/snapshot. Snapshot length is therefore not an upper bound on the assistant messages a
 * rebuilt thread may render; use
 * the ordered complete-transcript helper below for that claim.
 */
export function snapshotMessagesOf(events: readonly AguiEvent[]): readonly unknown[] {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (event.type !== 'MESSAGES_SNAPSHOT') continue;
    const messages = event.payload.messages;
    return Array.isArray(messages) ? messages : [];
  }
  return [];
}

/** One assistant reply root's stable, render-normalized transcript identity. */
export interface AssistantTranscriptMessage {
  /** Rendered prose after markdown formatting is removed and whitespace is normalized. */
  readonly text: string;
  /** Tool names in the message's own tool-call order (pending and completed alike). */
  readonly toolCalls: readonly string[];
}

/** The expected rebuilt assistant transcript, grouped by source and in display order. */
export interface ExpectedAssistantTranscript {
  /** One coalesced committed root per prior run, restored by the conversation-wide history read. */
  readonly prior: readonly AssistantTranscriptMessage[];
  /**
   * Assistant messages of the active parked run: text from its journal's last snapshot and
   * (for the single current reply) complete ordered root tool names from the replayed journal.
   */
  readonly current: readonly AssistantTranscriptMessage[];
  /** The complete ordered transcript: prior runs followed by the active run. */
  readonly ordered: readonly AssistantTranscriptMessage[];
}

interface MarkdownNode {
  readonly type: string;
  readonly value?: string;
  readonly alt?: string | null;
  readonly children?: readonly MarkdownNode[];
}

const markdownProcessor = unified().use(remarkParse).use(remarkGfm);

/**
 * Approximate the visible text a GFM renderer paints for an Assistant reply: paragraphs,
 * emphasis/strong/delete, inline code, links, images (alt), headings, quotes, simple lists,
 * code blocks (fenced and indented, including inside blockquote/list containers) and GFM
 * tables. The AST comes from remark-parse + remark-gfm, so code and table block context is
 * decided before any marker is stripped: literal pipes and delimiter-shaped lines inside code
 * stay visible, prose pipes are not table separators, and a GFM table delimiter row (absent
 * from the AST) never reaches the text while every header/data cell does (escaped pipes too).
 */
export function assistantMarkdownAsRenderedText(source: string): string {
  const tree = markdownProcessor.parse(source) as unknown as MarkdownNode;
  return normalizeTranscriptWhitespace(renderedTextOfMarkdownNode(tree));
}

/** Concatenate the visible text of one mdast node: inline children join tightly, blocks spaced. */
function renderedTextOfMarkdownNode(node: MarkdownNode): string {
  const children = node.children ?? [];
  switch (node.type) {
    case 'root':
    case 'blockquote':
    case 'list':
    case 'listItem':
    case 'table':
    case 'tableRow':
      return children.map(renderedTextOfMarkdownNode).filter((text) => text.length > 0).join(' ');
    case 'paragraph':
    case 'heading':
    case 'tableCell':
    case 'emphasis':
    case 'strong':
    case 'delete':
    case 'link':
    case 'linkReference':
      return children.map(renderedTextOfMarkdownNode).join('');
    case 'text':
    case 'inlineCode':
    case 'code':
    case 'html':
      return node.value ?? '';
    case 'image':
    case 'imageReference':
      return node.alt ?? '';
    case 'break':
      return ' ';
    case 'thematicBreak':
    case 'definition':
    case 'footnoteDefinition':
      return '';
    default:
      if (children.length > 0) return children.map(renderedTextOfMarkdownNode).join('');
      return node.value ?? '';
  }
}

function assistantTranscriptOfMessage(message: unknown, where: string): AssistantTranscriptMessage {
  if (!isRecord(message) || message.role !== 'assistant') {
    throw new Error(`${where}: expected an AG-UI assistant message`);
  }
  if (typeof message.content !== 'string') {
    throw new Error(`${where}: the assistant message content is not a string`);
  }
  const toolCalls: string[] = [];
  if (message.toolCalls !== undefined) {
    if (!Array.isArray(message.toolCalls)) {
      throw new Error(`${where}: the assistant message toolCalls member is not an array`);
    }
    for (const [index, call] of message.toolCalls.entries()) {
      if (!isRecord(call)) throw new Error(`${where}: toolCalls[${index}] is not an object`);
      const fn = isRecord(call.function) ? call.function : undefined;
      const name = textOf(fn?.name) ?? textOf(call.name);
      if (name === undefined) throw new Error(`${where}: toolCalls[${index}] names no tool`);
      toolCalls.push(name);
    }
  }
  return { text: assistantMarkdownAsRenderedText(message.content), toolCalls };
}

/**
 * The root-scope tool names a parked run's replayed journal carries, in seq order.
 *
 * A parked run's last `MESSAGES_SNAPSHOT` describes the pending assistant message's final
 * step only (for example the gate's `start_vto`); a root tool call that completed earlier in
 * the same native reply (for example `list_tryon_candidates`) is present only in the
 * replayed `TOOL_CALL_START` frames. The journal is therefore the authority for the current
 * reply's complete ordered tool names. Child-scoped frames are excluded by their
 * `subagentRunId`, exactly like the adopted-wire identity reader.
 */
export function replayedToolCallNamesOf(events: readonly AguiEvent[]): string[] {
  const names: string[] = [];
  for (const event of events) {
    if (event.type !== 'TOOL_CALL_START') continue;
    const subagentRunId = event.payload.subagentRunId;
    if (typeof subagentRunId === 'string' && subagentRunId.length > 0) continue;
    const name = textOf(event.payload.toolCallName);
    if (name === undefined) {
      throw new AgentWireFailure(
        `The replayed run journal has a root TOOL_CALL_START at seq ${event.seq} without a toolCallName`,
      );
    }
    names.push(name);
  }
  return names;
}

/**
 * Build the complete expected assistant transcript for a cold rebuild during a park.
 *
 * The conversation-history read returns one assistant message per committed root step of
 * every prior run (the active durable run is excluded, exactly as the Client does). #509's
 * approved same-run coalescing renders those steps as ONE committed root per run: the Client
 * converts each run's history records together and joins adjacent assistant steps. This
 * helper therefore groups prior-run assistant entries by run id, in first-seen run order,
 * concatenating their rendered text in record order (joined and normalized exactly like the
 * DOM transcript comparator) and their ordered tool names. Distinct runs remain distinct
 * roots in order.
 *
 * Canonical history may persist a delegated child transcript inside the same assistant node,
 * with the standard optional `subagentRunId` on each child record. Those records are not root
 * reply text and are skipped here and in the parked-snapshot current signature below; no
 * product-specific scope field is invented.
 *
 * The active parked run's snapshot messages are kept as separate text signatures in snapshot
 * order. The last snapshot is the pending reply's final step; its root tool calls are taken
 * from the replayed journal instead, because a completed non-gate tool call earlier in the
 * same native reply is absent from that snapshot (but is rendered in the reply's tool group).
 * Each signature carries normalized text plus ordered tool names, so the earlier completed
 * reply and the current tool-only gated reply have distinct identities. Comparing the
 * ordered array rejects a duplicate of any root, either omission, reordering and text or
 * tool-call substitution rather than merely bounding the total count.
 */
export function expectedAssistantTranscript(input: {
  readonly historyEntries: readonly {
    readonly runId: string;
    readonly message: Readonly<Record<string, unknown>>;
  }[];
  readonly currentRunId: string;
  readonly parkedEvents: readonly AguiEvent[];
}): ExpectedAssistantTranscript {
  const priorRuns: { readonly texts: string[]; readonly toolCalls: string[] }[] = [];
  const priorRunIndex = new Map<string, number>();
  for (const entry of input.historyEntries) {
    if (entry.runId === input.currentRunId) continue;
    if (entry.message.role !== 'assistant') continue;
    if (textOf(entry.message.subagentRunId) !== undefined) continue;
    const id = typeof entry.message.id === 'string' ? entry.message.id : '(no id)';
    const signature = assistantTranscriptOfMessage(
      entry.message,
      `History assistant message ${id} of run ${entry.runId}`,
    );
    let index = priorRunIndex.get(entry.runId);
    if (index === undefined) {
      index = priorRuns.length;
      priorRunIndex.set(entry.runId, index);
      priorRuns.push({ texts: [], toolCalls: [] });
    }
    const root = priorRuns[index];
    root.texts.push(signature.text);
    root.toolCalls.push(...signature.toolCalls);
  }
  const prior: AssistantTranscriptMessage[] = priorRuns.map((root) => ({
    text: normalizeTranscriptWhitespace(root.texts.join('\n')),
    toolCalls: root.toolCalls,
  }));
  const current: AssistantTranscriptMessage[] = [];
  for (const [index, message] of snapshotMessagesOf(input.parkedEvents).entries()) {
    if (!isRecord(message) || message.role !== 'assistant') continue;
    if (textOf(message.subagentRunId) !== undefined) continue;
    const id = typeof message.id === 'string' ? message.id : '(no id)';
    current.push(assistantTranscriptOfMessage(message, `Parked snapshot assistant message ${id} (index ${index})`));
  }
  const replayedToolCalls = replayedToolCallNamesOf(input.parkedEvents);
  if (replayedToolCalls.length > 0 && current.length === 1) {
    // The single parked assistant signature owns the one native current reply (the runtime
    // joins adjacent assistant messages). Replace its snapshot-only tool list rather than
    // unioning, so the replayed order and completeness remain exact assertions.
    current[0] = { ...current[0], toolCalls: replayedToolCalls };
  }
  return { prior, current, ordered: [...prior, ...current] };
}

/**
 * Expand every collapsed top-level native tool group before reading the rendered transcript.
 *
 * The native ToolGroup is a Collapsible: until its official trigger opens, the ToolFallback
 * children (and their trigger labels naming the tool) are not mounted. The transcript reader
 * opens those top-level groups to compare against the authoritative visible expanded state.
 * A task card owns a nested child transcript, so its own tool groups are never expanded here.
 */
async function expandCollapsedTranscriptToolGroups(page: Page): Promise<void> {
  await expect.poll(async () => await page.evaluate(() => {
    const triggers = Array.from(document.querySelectorAll(
      '[data-slot="aui_assistant-message-content"] [data-slot="tool-group-trigger"][aria-expanded="false"]',
    )).filter((trigger) => trigger.closest('[data-slot="stylist-task"]') === null);
    for (const trigger of triggers) {
      if (trigger instanceof HTMLElement) trigger.click();
    }
    return triggers.length;
  }), {
    timeout: AGENT_CARD_WAIT_MS,
    intervals: [100, 250, 500, 1_000],
    message: 'a collapsed top-level native tool group must open so its ToolFallback trigger label is readable',
  }).toBe(0);
}

/**
 * Read the deployed Thread's rendered assistant messages in DOM order as the same stable
 * signature as {@link expectedAssistantTranscript}.
 *
 * The reader accepts both the delivered #508 I+B one-slot pending reply
 * (`aui_assistant-message-pending`) and the #517/#528 summoned layer transcript,
 * which renders the live/parked/settled assistant reply as
 * `aui_assistant-message-root`. In DOM order the reader therefore covers either the parked
 * pending slot after the committed prefix or the session's own root, so the rebuilt transcript
 * can be compared with prior history plus the parked snapshot. The committed reply readers
 * (`renderedRootReplies`, `renderedTopLevelReplyCount`) still select only
 * `aui_assistant-message-root`.
 *
 * Prose comes only from the official Markdown renderer's `.aui-md` wrappers via the browser's
 * rendered `innerText`, so paragraph/emphasis markup follows the display output. Tool identity
 * comes from the official `ToolFallback` trigger's `<b>` name after opening every collapsed
 * top-level native ToolGroup (a collapsed group does not mount that label). A top-level
 * `stylist-task` card is counted as its root tool name `task` (SessionThread routes a task
 * call with child messages through the TaskGroup instead of ToolFallback); labels and task
 * cards inside a task card's nested child transcript are excluded. Entries are compared in
 * DOM order. No product test hook supplies a message id.
 */
export async function renderedAssistantTranscript(page: Page): Promise<readonly AssistantTranscriptMessage[]> {
  await expandCollapsedTranscriptToolGroups(page);
  const raw = await page.locator(
    `[data-slot="aui_assistant-message-root"][data-role="assistant"], ${PENDING_ASSISTANT_REPLY_SLOT}`,
  ).evaluateAll((roots) => roots.map((root) => {
    const content = root.querySelector('[data-slot="aui_assistant-message-content"]');
    if (!(content instanceof HTMLElement)) {
      throw new Error('an assistant message has no official content root');
    }
    const text = Array.from(content.querySelectorAll('.aui-md')).map((node) => (
      node instanceof HTMLElement ? node.innerText : (node.textContent ?? '')
    )).join('\n');
    const toolEntries: { node: Element; name: string }[] = [];
    for (const label of Array.from(
      content.querySelectorAll('[data-slot="tool-fallback-trigger-label"] b'),
    )) {
      if (label.closest('[data-slot="stylist-task"]') !== null) continue;
      const name = (label.textContent ?? '').trim();
      if (name.length > 0) toolEntries.push({ node: label, name });
    }
    for (const task of Array.from(content.querySelectorAll('[data-slot="stylist-task"]'))) {
      // A top-level task card is the native Thread's rendering of the message's own root
      // `task` tool call (SessionThread's group-task branch). Cards nested inside another
      // task card are child transcript chrome and must not count as root tool entries.
      if (task.parentElement?.closest('[data-slot="stylist-task"]') !== null) continue;
      toolEntries.push({ node: task, name: 'task' });
    }
    toolEntries.sort((left, right) => {
      const position = left.node.compareDocumentPosition(right.node);
      if ((position & Node.DOCUMENT_POSITION_FOLLOWING) !== 0) return -1;
      if ((position & Node.DOCUMENT_POSITION_PRECEDING) !== 0) return 1;
      return 0;
    });
    const toolCalls = toolEntries.map((entry) => entry.name);
    return { text, toolCalls };
  }));
  return raw.map((message) => ({
    text: normalizeTranscriptWhitespace(message.text),
    toolCalls: message.toolCalls,
  }));
}

/** The tool call ids the events of one type name, in journal order. */
export function toolCallIdsOf(events: readonly AguiEvent[], type: string): string[] {
  const ids: string[] = [];
  for (const event of events) {
    if (event.type !== type) continue;
    const id = textOf(event.payload.toolCallId);
    if (id !== undefined) ids.push(id);
  }
  return ids;
}

/**
 * The error text one `TOOL_CALL_RESULT` carries.
 *
 * The bridge writes a tool result as one bounded JSON string, so a failed call's own words
 * arrive as `{"error":"…"}` inside `content`. A result that is not that shape has no error
 * text, which is how a *successful* tool result is told from a refused one.
 */
export function toolResultErrorOf(event: AguiEvent): string | undefined {
  if (event.type !== 'TOOL_CALL_RESULT') return undefined;
  const content = event.payload.content;
  if (typeof content !== 'string') return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    return undefined;
  }
  return isRecord(parsed) ? textOf(parsed.error) : undefined;
}

/** One invocation a killed driver left with no terminator: the fault the recovery drill injects. */
export interface OpenInvocation {
  readonly runId: string;
  readonly threadId: string;
  readonly attempt: number;
  readonly events: readonly AguiEvent[];
}

/** One run page split into the invocations that closed and the ones still open at the page's end. */
export interface InvocationScan {
  readonly closed: readonly ProtocolRun[];
  readonly open: readonly OpenInvocation[];
}

/**
 * Scan one run's wire events into its invocations, tolerating an invocation that never closed.
 *
 * A `RUN_STARTED` opens an invocation and its terminator closes it. A terminator before any
 * opener, or an opener followed by another opener, is a named failure: every one of them breaks
 * the claim that one invocation is one AG-UI run. An invocation still open at the end of the page
 * is a different fact — it is what a killed driver leaves in the journal — so it is reported
 * separately and `protocolRunsOf` is the strict form that refuses it.
 */
export function scanInvocations(runId: string, events: readonly AguiEvent[]): InvocationScan {
  const closed: ProtocolRun[] = [];
  const open: OpenInvocation[] = [];
  let current: { runId: string; threadId: string; attempt: number; events: AguiEvent[] } | undefined;
  for (const event of events) {
    if (event.type === 'RUN_STARTED') {
      if (current !== undefined) {
        throw new AgentWireFailure(
          `The run ${runId} opens protocol run ${current.runId} at seq ${current.events[0].seq} and then opens `
          + `${String(event.payload.runId)} at seq ${event.seq} without a terminator between them`,
        );
      }
      const wireRunId = textOf(event.payload.runId);
      const threadId = textOf(event.payload.threadId);
      if (wireRunId === undefined || threadId === undefined) {
        throw new AgentWireFailure(`The run ${runId} carries a RUN_STARTED at seq ${event.seq} without a runId and threadId`);
      }
      const attempt = attemptOfRunId(wireRunId);
      if (attempt === undefined) {
        throw new AgentWireFailure(
          `The run ${runId} carries a RUN_STARTED whose runId ${wireRunId} is not ${runId}#<attempt>`,
        );
      }
      current = { runId: wireRunId, threadId, attempt, events: [event] };
      continue;
    }
    if (event.type === 'RUN_FINISHED' || event.type === 'RUN_ERROR') {
      if (current === undefined) {
        throw new AgentWireFailure(`The run ${runId} carries a ${event.type} at seq ${event.seq} with no open protocol run`);
      }
      current.events.push(event);
      closed.push({
        runId: current.runId,
        threadId: current.threadId,
        attempt: current.attempt,
        events: current.events,
        terminator: event,
      });
      current = undefined;
      continue;
    }
    if (current === undefined) {
      throw new AgentWireFailure(
        `The run ${runId} carries a ${event.type} at seq ${event.seq} outside any protocol run`,
      );
    }
    current.events.push(event);
  }
  if (current !== undefined) {
    open.push({
      runId: current.runId,
      threadId: current.threadId,
      attempt: current.attempt,
      events: current.events,
    });
  }
  return { closed, open };
}

/**
 * Split one run's wire events into its protocol runs, requiring every invocation to have closed.
 *
 * It is the strict form of `scanInvocations`: a page with an invocation still open is a named
 * failure here, because the scenes that use it assert that every invocation answered its caller.
 */
export function protocolRunsOf(runId: string, events: readonly AguiEvent[]): ProtocolRun[] {
  const scan = scanInvocations(runId, events);
  if (scan.open.length > 0) {
    const [unterminated] = scan.open;
    throw new AgentWireFailure(
      `The run ${runId} opens protocol run ${unterminated.runId} at seq ${unterminated.events[0].seq} and never terminates it`,
    );
  }
  return [...scan.closed];
}

/** The `metadata.anywear.status` a terminator states, when it states one. */
export function statusOfTerminator(event: AguiEvent): string | undefined {
  if (!isRecord(event.payload.metadata) || !isRecord(event.payload.metadata.anywear)) return undefined;
  return textOf(event.payload.metadata.anywear.status);
}

/** One interrupt the interrupting `RUN_FINISHED` named, as the protocol publishes it. */
export interface WireInterrupt {
  /** The public interrupt id: the durable `chat.approvals.id` ADR-0045 §4 names. */
  readonly id: string;
  readonly reason: string;
  readonly toolCallId: string | null;
  readonly expiresAt: string | null;
  readonly message: string | null;
  /** The response schema the gate publishes; an approval gate must carry S1. */
  readonly responseSchema: unknown;
}

/** The `outcome.type` a `RUN_FINISHED` states: `success` or `interrupt`. */
export function outcomeTypeOf(event: AguiEvent): string | undefined {
  if (event.type !== 'RUN_FINISHED' || !isRecord(event.payload.outcome)) return undefined;
  return textOf(event.payload.outcome.type);
}

/**
 * The interrupts one interrupting `RUN_FINISHED` names, or `[]` for a success terminator.
 *
 * The continuation must answer **every** one of them (ADR-0045 §5), so this list is the
 * coverage set a `resume[]` is checked against.
 */
export function interruptsOf(event: AguiEvent): WireInterrupt[] {
  if (outcomeTypeOf(event) !== 'interrupt' || !isRecord(event.payload.outcome)) return [];
  const raw = event.payload.outcome.interrupts;
  if (!Array.isArray(raw)) {
    throw new AgentWireFailure(
      `The run's interrupting RUN_FINISHED at seq ${event.seq} names an interrupt outcome with no interrupts array`,
    );
  }
  const interrupts: WireInterrupt[] = [];
  for (const value of raw) {
    if (!isRecord(value)) continue;
    const id = textOf(value.id);
    const reason = textOf(value.reason);
    if (id === undefined || reason === undefined) {
      throw new AgentWireFailure(
        `The run's interrupting RUN_FINISHED at seq ${event.seq} carries an interrupt without an id and reason`,
      );
    }
    interrupts.push({
      id,
      reason,
      toolCallId: textOf(value.toolCallId) ?? null,
      expiresAt: textOf(value.expiresAt) ?? null,
      message: textOf(value.message) ?? null,
      responseSchema: value.responseSchema,
    });
  }
  return interrupts;
}

/** One `SUBAGENT_STARTED`/`SUBAGENT_FINISHED`/`SUBAGENT_ERROR` fact, as the wire carries it. */
export interface SubagentFact {
  readonly type: string;
  /** The durable `chat.child_runs.id`, which the projection carries as `subagentRunId`. */
  readonly subagentRunId: string;
  readonly name: string | null;
  readonly seq: number;
}

/** The subagent triple's facts, in journal order. */
export function subagentFactsOf(events: readonly AguiEvent[]): SubagentFact[] {
  const facts: SubagentFact[] = [];
  for (const event of events) {
    if (event.type !== 'SUBAGENT_STARTED' && event.type !== 'SUBAGENT_FINISHED' && event.type !== 'SUBAGENT_ERROR') continue;
    const subagentRunId = textOf(event.payload.subagentRunId);
    if (subagentRunId === undefined) {
      throw new AgentWireFailure(`The run carries a ${event.type} at seq ${event.seq} without a subagentRunId`);
    }
    facts.push({ type: event.type, subagentRunId, name: textOf(event.payload.name) ?? null, seq: event.seq });
  }
  return facts;
}

/** The subagent ids one protocol run leaves open at its terminator. */
export function subagentsOpenAtTerminator(run: ProtocolRun): string[] {
  const open = new Set<string>();
  for (const fact of subagentFactsOf(run.events)) {
    if (fact.type === 'SUBAGENT_STARTED') {
      open.add(fact.subagentRunId);
      continue;
    }
    open.delete(fact.subagentRunId);
  }
  return [...open];
}

/** One `resume[]` entry, as `RunAgentInput` carries it. */
export interface ResumeEntry {
  readonly interruptId: string;
  readonly status: 'resolved' | 'cancelled';
  readonly payload?: unknown;
}

/** The `resume[]` a body carries, or `undefined` when the body is not a run input. */
export function resumeOfRunInput(body: unknown): ResumeEntry[] | undefined {
  if (!isRecord(body) || !Array.isArray(body.resume)) return undefined;
  const entries: ResumeEntry[] = [];
  for (const value of body.resume) {
    if (!isRecord(value)) return undefined;
    const interruptId = textOf(value.interruptId);
    const status = value.status;
    if (interruptId === undefined || (status !== 'resolved' && status !== 'cancelled')) return undefined;
    entries.push({
      interruptId,
      status,
      ...(value.payload === undefined ? {} : { payload: value.payload }),
    });
  }
  return entries;
}

/** The `threadId` a `RunAgentInput` names, or `undefined` when the body is not a run input. */
export function threadIdOfRunInput(body: unknown): string | undefined {
  if (!isRecord(body)) return undefined;
  return textOf(body.threadId);
}

/** One AG-UI wire message on a browser `POST /chat` branch path. */
export interface NativeTreeWireMessage {
  readonly id: string | undefined;
  readonly role: string | undefined;
  readonly text: string | undefined;
}

/**
 * The native thread-tree admission fields Option A carries on `RunAgentInput`.
 *
 * The whole branch command is the standard AG-UI `messages` path: a trailing new user wire
 * message is a turn or Edit (a root Edit is one new root user), and a path ending at an
 * existing user message with no new user is a Reload. Only the idempotency key
 * `forwardedProps.turnId` remains. The retired #528 fields are read only to prove absence.
 */
export interface NativeTreeAdmission {
  readonly turnId: string | undefined;
  /** The raw AG-UI path, including stored reasoning records sent by the pinned runtime. */
  readonly wireMessages: readonly NativeTreeWireMessage[];
  /**
   * The node-bearing messages (`user` and `assistant`) in path order.
   *
   * The Agent ignores non-user records such as stored reasoning and matches only the known
   * node ids against the stored ancestor chain. Role/id-order assertions use this filtered
   * view so legitimate reasoning records do not alter the node path.
   */
  readonly nodeMessages: readonly NativeTreeWireMessage[];
  /** Consecutive user messages at the raw path end (a new turn user or a Reload parent user). */
  readonly trailingUserTexts: readonly string[];
  readonly messageTexts: readonly string[];
  readonly retiredFieldPresent: boolean;
}

function messageTextOf(value: unknown): string | undefined {
  if (!isRecord(value)) return undefined;
  if (typeof value.content === 'string') return value.content;
  if (!Array.isArray(value.content)) return undefined;
  const parts: string[] = [];
  for (const part of value.content) {
    if (!isRecord(part) || part.type !== 'text' || typeof part.text !== 'string') continue;
    parts.push(part.text);
  }
  return parts.join('');
}

/**
 * Read the native thread-tree admission fields from one browser `POST /chat` body.
 *
 * This is a structural read of the published AG-UI wire: `messages` is the branch path and
 * `forwardedProps.turnId` is the only admission control. The removed #528 revision and
 * edit/retry/reload target names are checked for presence so a scenario can fail by name if
 * a retired shape returns.
 */
export function nativeTreeAdmissionOf(body: unknown): NativeTreeAdmission {
  const forwardedProps = isRecord(body) && isRecord(body.forwardedProps) ? body.forwardedProps : undefined;
  const rawMessages = isRecord(body) && Array.isArray(body.messages) ? body.messages : [];
  const wireMessages: NativeTreeWireMessage[] = [];
  for (const message of rawMessages) {
    if (!isRecord(message)) {
      wireMessages.push({ id: undefined, role: undefined, text: undefined });
      continue;
    }
    wireMessages.push({
      id: textOf(message.id),
      role: textOf(message.role),
      text: messageTextOf(message),
    });
  }
  const nodeMessages = wireMessages.filter((message) => (
    message.role === 'user' || message.role === 'assistant'
  ));
  const trailing: string[] = [];
  for (let index = rawMessages.length - 1; index >= 0; index -= 1) {
    const message = rawMessages[index];
    if (!isRecord(message) || message.role !== 'user') break;
    const text = messageTextOf(message);
    if (text === undefined) continue;
    trailing.unshift(text);
  }
  const messageTexts = nodeMessages.flatMap((message) => (
    message.text === undefined ? [] : [message.text]
  ));
  const retired = new Set(['expectedRevision', 'editTarget', 'retryTarget', 'reloadTarget']);
  const hasRetiredField = (value: unknown): boolean => {
    if (Array.isArray(value)) return value.some(hasRetiredField);
    if (!isRecord(value)) return false;
    return Object.entries(value).some(([key, child]) => retired.has(key) || hasRetiredField(child));
  };
  return {
    turnId: forwardedProps === undefined ? undefined : textOf(forwardedProps.turnId),
    wireMessages,
    nodeMessages,
    trailingUserTexts: trailing,
    messageTexts,
    retiredFieldPresent: hasRetiredField(forwardedProps),
  };
}

/**
 * The assistant wire message identity the native runtime adopts for one root reply.
 *
 * Mirrors the Agent's TREE-ID-01 rule over the public journal: the first root-scope
 * `TEXT_MESSAGE_START`/`TEXT_MESSAGE_CONTENT`/`TEXT_MESSAGE_END` messageId, or the first root
 * `TOOL_CALL_START.parentMessageId`, in seq order. Reasoning, child and activity frames report
 * no adopted identity, so a terminal attempt without one is ephemeral and creates no node.
 */
export function adoptedAssistantWireIdOf(events: readonly AguiEvent[]): string | undefined {
  for (const event of events) {
    const payload = event.payload;
    const subagentRunId = payload.subagentRunId;
    if (typeof subagentRunId === 'string' && subagentRunId.length > 0) continue;
    if (event.type === 'TEXT_MESSAGE_START' || event.type === 'TEXT_MESSAGE_CONTENT'
      || event.type === 'TEXT_MESSAGE_END') {
      const messageId = textOf(payload.messageId);
      if (messageId !== undefined) return messageId;
      continue;
    }
    if (event.type === 'TOOL_CALL_START') {
      const parentMessageId = textOf(payload.parentMessageId);
      if (parentMessageId !== undefined) return parentMessageId;
    }
  }
  return undefined;
}

// ---------------------------------------------------------------------------------------------
// The SSE framing, as the bridge writes it.
//
// A frame is either an event frame (`data: <one AG-UI event>`) or a keepalive comment
// (`: anywear-keepalive`). Neither carries an `id:` field and no frame carries `[DONE]`.
// ---------------------------------------------------------------------------------------------

/** One SSE frame: a comment (a line starting with `:`) or a set of `field: value` lines. */
export interface SseFrame {
  /** The comment's own text, without the leading `: `, or `null` for an event frame. */
  readonly comment: string | null;
  /** The frame's `field: value` lines, in the order written. */
  readonly fields: ReadonlyArray<{ readonly name: string; readonly value: string }>;
}

/**
 * Parse one SSE body into its frames.
 *
 * It is deliberately strict about the framing vocabulary: SSE names exactly four fields
 * (`data`, `event`, `id`, `retry`) and a line that is neither a comment nor one of them is a
 * malformed frame, which the caller reports rather than ignoring.
 */
export function parseSseFrames(body: string): SseFrame[] {
  const frames: SseFrame[] = [];
  let current: { comment: string | null; fields: { name: string; value: string }[] } | undefined;
  const flush = (): void => {
    if (current === undefined) return;
    if (current.comment !== null || current.fields.length > 0) frames.push(current);
    current = undefined;
  };
  for (const raw of body.split('\n')) {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    if (line === '') {
      flush();
      continue;
    }
    if (line.startsWith(':')) {
      if (current === undefined) current = { comment: null, fields: [] };
      if (current.comment === null && current.fields.length === 0) {
        current.comment = line.slice(1).trim();
      } else {
        throw new AgentWireFailure(`The chat stream carries a comment line "${line}" inside an event frame`);
      }
      continue;
    }
    const colon = line.indexOf(':');
    const name = colon < 0 ? line : line.slice(0, colon);
    const value = colon < 0 ? '' : line.slice(colon + 1).replace(/^ /, '');
    if (name !== 'data' && name !== 'event' && name !== 'id' && name !== 'retry') {
      throw new AgentWireFailure(`The chat stream carries an SSE line with the unknown field "${name}": "${line}"`);
    }
    if (current === undefined) current = { comment: null, fields: [] };
    if (current.comment !== null) throw new AgentWireFailure(`The chat stream carries the field "${name}" inside a comment frame`);
    current.fields.push({ name, value });
  }
  flush();
  return frames;
}

/** One chat stream, parsed: the frames, the events, the comments and the field names it used. */
export interface ChatStream {
  readonly frames: readonly SseFrame[];
  /** Every `data:` payload, unparsed, so a terminal token like `[DONE]` is still visible. */
  readonly dataPayloads: readonly string[];
  /** Every SSE field name the stream used, so a deleted `id:` field cannot return unnoticed. */
  readonly fieldNames: readonly string[];
  /** Every comment's text, which is where the transport keepalive lives. */
  readonly comments: readonly string[];
  /** The events the `data:` frames carried, in order. */
  readonly events: readonly AguiEvent[];
}

/**
 * Read one chat stream body into its frames and the wire events they carry.
 *
 * Every `data:` frame must hold exactly one complete AG-UI event object: a payload that is not
 * an object, or one whose `seqOfEvent` is missing, is a named failure, because it would
 * otherwise read as "one fewer event".
 */
export function chatStreamOf(body: string): ChatStream {
  const frames = parseSseFrames(body);
  const dataPayloads: string[] = [];
  const fieldNames: string[] = [];
  const comments: string[] = [];
  const events: AguiEvent[] = [];
  for (const frame of frames) {
    if (frame.comment !== null) {
      comments.push(frame.comment);
      continue;
    }
    for (const field of frame.fields) {
      fieldNames.push(field.name);
      if (field.name !== 'data') continue;
      dataPayloads.push(field.value);
      let parsed: unknown;
      try {
        parsed = JSON.parse(field.value);
      } catch (error) {
        throw new AgentWireFailure(`The chat stream carries a data frame that is not JSON (${messageOf(error)}): ${field.value.slice(0, 200)}`);
      }
      if (!isRecord(parsed)) {
        throw new AgentWireFailure(`The chat stream carries a data frame that is not a JSON object: ${field.value.slice(0, 200)}`);
      }
      const type = textOf(parsed.type);
      const seq = seqOfEvent(parsed);
      if (type === undefined || seq === undefined) {
        throw new AgentWireFailure(
          `The chat stream carries a data frame without an event type and metadata.anywear.seq: ${field.value.slice(0, 200)}`,
        );
      }
      events.push({ seq, type, payload: parsed });
    }
  }
  return { frames, dataPayloads, fieldNames, comments, events };
}

/**
 * The body of one `POST /chat` stream, bounded and read with a named failure.
 *
 * `Response.text()` resolves when the response body is complete, which is why it is only used
 * on a stream that terminates: a chat stream ends with `RUN_FINISHED` or `RUN_ERROR`, so every
 * stream this suite reads is finite. A body that cannot be read is reported by name instead of
 * being treated as an empty stream.
 */
export async function readChatStreamBody(
  response: Response,
  description: string,
  timeoutMs = AGENT_STREAM_BODY_TIMEOUT_MS,
): Promise<string> {
  let timer: NodeJS.Timeout | undefined;
  const expired = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new AgentWireFailure(
        `${description}: the ${response.request().method()} ${new URL(response.url()).pathname} stream did not end within `
        + `${timeoutMs} ms, so its body could not be read. A chat stream ends with RUN_FINISHED or RUN_ERROR`,
      ));
    }, timeoutMs);
  });
  const body = response.text();
  // The bound may win the race on a stream that never ends; the read it abandoned must not
  // surface later as an unhandled rejection.
  body.catch(() => undefined);
  try {
    return await Promise.race([body, expired]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/** One keepalive observation: when the read opened, and when each keepalive arrived. */
export interface KeepaliveObservation {
  /** The events the journal replayed before the stream went idle, in journal order. */
  readonly events: readonly AguiEvent[];
  /** Milliseconds from the open to each `: anywear-keepalive` comment, in arrival order. */
  readonly keepaliveAtMs: readonly number[];
  /** Whether the read ended because the run's page closed, rather than because it was aborted. */
  readonly ended: boolean;
}

/**
 * Open the journal as an SSE tail and observe its transport keepalives.
 *
 * This is the read the Client's adapter makes for a warm reattach (`GET
 * /chat/runs/{id}/events?after_seq=<applied>`, `Accept: text/event-stream`): it replays what is
 * committed after the cursor and then tails. `APIRequestContext` buffers a body until the
 * response ends, which a live tail never does, so the read is made with the platform `fetch`
 * and its stream is consumed frame by frame; the caller aborts it once it has seen what it
 * needs, exactly as a client that finished reattaching would.
 *
 * The returned instants are relative to the moment the response headers arrived, which is the
 * moment the server began the tail: that is what the 60 s idle window is measured from.
 */
export async function observeJournalKeepalives(options: {
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly observeMs: number;
  readonly wantKeepalives: number;
}): Promise<KeepaliveObservation> {
  const controller = new AbortController();
  let response: globalThis.Response;
  try {
    response = await fetch(options.url, {
      headers: { ...withAgentClientVersion(options.headers), Accept: 'text/event-stream' },
      signal: controller.signal,
    });
  } catch (error) {
    throw new AgentWireFailure(
      `The journal tail could not be opened (${options.url}): ${messageOf(error)}`,
    );
  }
  if (response.status !== 200) {
    controller.abort();
    throw new AgentWireFailure(
      `The journal tail answered HTTP ${response.status} instead of a stream, so no keepalive could be observed (${options.url})`,
    );
  }
  const body = response.body;
  if (body === null) {
    controller.abort();
    throw new AgentWireFailure(`The journal tail answered HTTP 200 with no body, so no keepalive could be observed (${options.url})`);
  }
  const decoder = new TextDecoder();
  const reader = body.getReader();
  const startedAt = Date.now();
  const keepaliveAtMs: number[] = [];
  const events: AguiEvent[] = [];
  let buffer = '';
  let ended = false;
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<'deadline'>((resolve) => {
    timer = setTimeout(() => resolve('deadline'), options.observeMs);
  });
  try {
    for (;;) {
      const read = reader.read();
      // The deadline wins the race on a stream that never writes again, which leaves this read
      // pending until the abort below settles it. Its rejection is the expected outcome of that
      // abort, so it is handled here rather than surfacing as an unhandled rejection.
      read.catch(() => undefined);
      let outcome: Awaited<typeof read> | 'deadline';
      try {
        outcome = await Promise.race([read, deadline]);
      } catch (error) {
        throw new AgentWireFailure(`The journal tail broke while it was read (${options.url}): ${messageOf(error)}`);
      }
      if (outcome === 'deadline') break;
      if (outcome.done === true) {
        ended = true;
        buffer += decoder.decode();
        break;
      }
      buffer += decoder.decode(outcome.value, { stream: true });
      let boundary = buffer.indexOf('\n\n');
      while (boundary >= 0) {
        const frameText = buffer.slice(0, boundary + 2);
        buffer = buffer.slice(boundary + 2);
        for (const frame of parseSseFrames(frameText)) {
          if (frame.comment !== null) {
            if (frame.comment === KEEPALIVE_COMMENT) keepaliveAtMs.push(Date.now() - startedAt);
            continue;
          }
          for (const field of frame.fields) {
            if (field.name !== 'data') continue;
            const parsed: unknown = JSON.parse(field.value);
            if (!isRecord(parsed)) continue;
            const type = textOf(parsed.type);
            const seq = seqOfEvent(parsed);
            if (type !== undefined && seq !== undefined) events.push({ seq, type, payload: parsed });
          }
        }
        boundary = buffer.indexOf('\n\n');
      }
      if (keepaliveAtMs.length >= options.wantKeepalives) break;
    }
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    controller.abort();
    try {
      await reader.cancel();
    } catch {
      // The abort already released the socket; a cancelled reader is the expected outcome.
    }
  }
  return { events, keepaliveAtMs, ended };
}

// ---------------------------------------------------------------------------------------------
// The approvals read, the deleted decision route and the direct run input.
// ---------------------------------------------------------------------------------------------

/** One pending approval, as `GET /chat/approvals` reports it. */
export interface AgentApproval {
  readonly id: string;
  readonly runId: string;
  readonly childRunId: string | null;
  readonly specialist: string | null;
  readonly toolName: string;
  readonly argsHash: string;
  readonly expiresAt: string;
}

/** The approvals still alive for this person, read with the attempt's own bearer. */
export async function readPendingApprovals(
  request: APIRequestContext,
  serviceUrl: string,
  headers: Record<string, string>,
): Promise<AgentApproval[]> {
  const url = agentURLOf(serviceUrl, '/approvals');
  const response = await request.get(url, {
    headers: { ...withAgentClientVersion(headers), Accept: 'application/json' },
    timeout: AGENT_READ_TIMEOUT_MS,
  });
  const status = response.status();
  if (status !== 200) {
    const code = errorCodeOf(await agentJsonBody(response));
    throw new Error(
      `The deployed agent's approvals read failed: GET ${url} answered HTTP ${status}${code === undefined ? '' : ` (${code})`}`,
    );
  }
  const body: unknown = await agentJsonBody(response);
  if (!isRecord(body) || !Array.isArray(body.approvals)) {
    throw new Error(`The deployed agent's approvals read failed: GET ${url} answered no JSON approvals array`);
  }
  const approvals: AgentApproval[] = [];
  for (const value of body.approvals) {
    if (!isRecord(value)) continue;
    const id = textOf(value.id);
    const runId = textOf(value.run_id);
    if (id === undefined || runId === undefined) {
      throw new Error(`The deployed agent's approvals read failed: GET ${url} answered an approval without an id and run_id`);
    }
    approvals.push({
      id,
      runId,
      childRunId: textOf(value.child_run_id) ?? null,
      specialist: textOf(value.specialist) ?? null,
      toolName: textOf(value.tool_name) ?? '',
      argsHash: textOf(value.args_hash) ?? '',
      expiresAt: textOf(value.expires_at) ?? '',
    });
  }
  return approvals;
}

/** The answer one `POST /chat/approvals/{id}` still gets: the route does not exist. */
export interface DeletedRouteAnswer {
  readonly status: number;
  readonly body: unknown;
}

/**
 * Post one decision to the deleted approval route and report exactly what it answered.
 *
 * ADR-0045 §5 deletes `POST /chat/approvals/{id}`: `resume[]` is the only public decision
 * ingress. The path falls through to the server's own `404`, so this read is how the gate
 * proves the route is gone rather than merely unused.
 */
export async function postDeletedApprovalDecision(
  request: APIRequestContext,
  serviceUrl: string,
  headers: Record<string, string>,
  approvalId: string,
): Promise<DeletedRouteAnswer> {
  const url = agentURLOf(serviceUrl, `/approvals/${encodeURIComponent(approvalId)}`);
  const response = await request.post(url, {
    headers: { ...withAgentClientVersion(headers), Accept: 'application/json', 'Content-Type': 'application/json' },
    data: JSON.stringify({ approved: true }),
    timeout: AGENT_READ_TIMEOUT_MS,
  });
  return { status: response.status(), body: await agentJsonBody(response) };
}

/** One AG-UI `RunAgentInput`, as the direct (non-Client) invocations of `POST /chat` carry it. */
export interface RunAgentInputBody {
  readonly threadId: string;
  readonly messages: readonly { readonly role: 'user'; readonly content: string }[];
  readonly resume?: readonly ResumeEntry[];
  readonly forwardedProps?: Record<string, unknown>;
}

/**
 * Post one run input to `POST /chat` and report the status of the stream it opened.
 *
 * The scenarios use this for the one invocation a person's browser does not make for them: the
 * wake a run parked `awaiting_grant` needs, which is a new protocol run on the same `threadId`
 * whose `resume[]` answers the authorization interrupt (ADR-0045 §5 keeps `resume[]` the only
 * ingress, so the wake is expressed in the same vocabulary as an approval). The stream itself
 * is not consumed here: the run's own page is the record the scenario polls.
 */
export async function postRunAgentInput(
  request: APIRequestContext,
  serviceUrl: string,
  headers: Record<string, string>,
  body: RunAgentInputBody,
  timeoutMs: number,
): Promise<number> {
  const response = await request.post(agentURLOf(serviceUrl, ''), {
    headers: { ...withAgentClientVersion(headers), Accept: 'text/event-stream', 'Content-Type': 'application/json' },
    data: JSON.stringify(body),
    timeout: timeoutMs,
  });
  return response.status();
}

/**
 * One message of the synthetic opening transcript a direct new-thread run may carry.
 *
 * A brand-new AG-UI thread has no durable branch yet, and the deployed Agent's new-turn
 * contract admits its opening transcript from the public `RunAgentInput.messages`. The
 * synthetic history this suite seeds is therefore sent through the same public route the
 * browser uses, with the ids AG-UI requires; it is never written to a database directly.
 */
export interface RunAgentInputSeedMessage {
  readonly id: string;
  readonly role: 'user' | 'assistant';
  readonly content: string;
}

/**
 * One complete direct `RunAgentInput` for `POST /chat`: the fields AG-UI requires
 * (`threadId`, `runId`, `messages`) plus an optional approval resume and forwarded props.
 */
export interface DirectRunAgentInputBody {
  readonly threadId: string;
  readonly runId: string;
  readonly messages: readonly RunAgentInputSeedMessage[];
  readonly resume?: readonly ResumeEntry[];
  readonly forwardedProps?: Record<string, unknown>;
}

/** One direct `POST /chat` answer: its HTTP status, raw body, parsed stream and request body. */
export interface DirectChatTurn {
  readonly status: number;
  readonly body: string;
  readonly stream: ChatStream;
  readonly requestBody: DirectRunAgentInputBody;
}

/**
 * Post one complete AG-UI `RunAgentInput` and read the finite stream it answers.
 *
 * Unlike `postRunAgentInput` (the bounded wake whose body this helper does not read), this
 * helper returns the parsed stream, so a direct new-thread approval scenario can read the
 * interrupt id and the real final reply from the same public wire the browser receives. A
 * non-200 answer or an unreadable stream is a named failure; every wait is bounded by the
 * supplied timeout. The run's own journal and canonical history reads remain the durable
 * record the caller polls.
 */
export async function postRunAgentInputTurn(
  request: APIRequestContext,
  serviceUrl: string,
  headers: Record<string, string>,
  body: DirectRunAgentInputBody,
  description: string,
  timeoutMs = AGENT_RUN_TERMINAL_WAIT_MS,
): Promise<DirectChatTurn> {
  const url = agentURLOf(serviceUrl, '');
  const response = await request.post(url, {
    headers: { ...withAgentClientVersion(headers), Accept: 'text/event-stream', 'Content-Type': 'application/json' },
    data: JSON.stringify(body),
    timeout: timeoutMs,
  });
  const status = response.status();
  let raw: string;
  try {
    raw = await response.text();
  } catch (error) {
    throw new AgentWireFailure(`${description}: the direct POST /chat body could not be read (${messageOf(error)})`);
  }
  if (status !== 200) {
    throw new AgentWaitFailure(
      `${description}: the direct POST /chat answered HTTP ${status} instead of a stream `
      + `(body ${raw.slice(0, 400)})`,
    );
  }
  let stream: ChatStream;
  try {
    stream = chatStreamOf(raw);
  } catch (error) {
    if (error instanceof AgentWireFailure) throw error;
    throw new AgentWireFailure(
      `${description}: the direct POST /chat stream could not be parsed (${messageOf(error)})`,
    );
  }
  return { status, body: raw, stream, requestBody: body };
}

// ---------------------------------------------------------------------------------------------
// The bounded waits.
// ---------------------------------------------------------------------------------------------

/**
 * A failure the wait must report as raised.
 *
 * A wait's predicate raises this for a state no amount of waiting can fix — a protocol run
 * opened twice, a terminator without an opener, a terminal run that never recovered — so the
 * wait rethrows it intact instead of restating it as its own timeout.
 */
export class AgentWaitFailure extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AgentWaitFailure';
  }
}

/** A wire shape the deployed agent answered that this module cannot place. */
export class AgentWireFailure extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AgentWireFailure';
  }
}

/** One bounded wait's budget and the words a timeout is reported with. */
export interface AgentWait {
  readonly timeout: number;
  readonly description: string;
  readonly intervals?: number[];
}

/**
 * Wait for the run's page to satisfy a predicate, within a stated bound.
 *
 * The predicate sees the page; the wait re-reads it until the predicate holds. A read that
 * fails is recorded and retried, because the recovery scenario stops the agent task on purpose
 * and the run page is unreadable while the replacement starts; a predicate that raises
 * `AgentWaitFailure` is rethrown as raised. The expiry message names the run, the last observed
 * state and the last read failure, and says the bound is a convergence ceiling rather than a
 * latency measurement.
 */
export async function waitForAgentRunPage(
  request: APIRequestContext,
  serviceUrl: string,
  headers: Record<string, string>,
  runId: string,
  predicate: (page: AgentRunPage) => boolean | Promise<boolean>,
  wait: AgentWait,
): Promise<AgentRunPage> {
  let lastPage: AgentRunPage | undefined;
  let lastReadError: string | undefined;
  try {
    await expect.poll(async () => {
      let page: AgentRunPage;
      try {
        page = await readAgentRunPage(request, serviceUrl, runId, headers);
      } catch (error) {
        if (error instanceof AgentRunPageFailure) throw error;
        lastReadError = messageOf(error);
        return false;
      }
      lastPage = page;
      lastReadError = undefined;
      return predicate(page);
    }, { timeout: wait.timeout, intervals: wait.intervals ?? [250, 500, 1_000, 2_000] }).toBe(true);
  } catch (error) {
    if (error instanceof AgentWaitFailure || error instanceof AgentWireFailure
      || error instanceof AgentRunPageFailure) throw error;
    const observed = lastPage === undefined
      ? 'the run page was never read'
      : `last observed status ${lastPage.status}, terminal ${String(lastPage.terminal)}, ${lastPage.events.length} events`;
    throw new AgentWaitFailure(
      `${wait.description}: the run ${runId} did not reach the expected state within ${wait.timeout} ms `
      + `(${observed}${lastReadError === undefined ? '' : `; the last read failed: ${lastReadError}`}). `
      + 'The bound is a ceiling on the platform\'s own convergence, not a latency measurement',
    );
  }
  if (lastPage === undefined) throw new AgentWaitFailure(`${wait.description}: the run page was never read`);
  return lastPage;
}

/**
 * Wait for the approval row the official gate rendered to appear in `GET /chat/approvals`.
 *
 * The approvals read is the only owner-facing read that names the run behind an approval, so
 * the scenarios take the run id from here. A row that never appears is a named failure: the
 * gate is projected from the interrupting outcome whose public id must still be pending for
 * the decision to be addressable.
 */
export async function waitForPendingApproval(
  request: APIRequestContext,
  serviceUrl: string,
  headers: Record<string, string>,
  approvalId: string,
  wait: AgentWait,
): Promise<AgentApproval> {
  let lastReadError: string | undefined;
  let lastApprovalIds: string[] = [];
  let found: AgentApproval | undefined;
  try {
    await expect.poll(async () => {
      try {
        const approvals = await readPendingApprovals(request, serviceUrl, headers);
        lastReadError = undefined;
        lastApprovalIds = approvals.map((approval) => approval.id);
        found = approvals.find((approval) => approval.id === approvalId);
        return found !== undefined;
      } catch (error) {
        lastReadError = messageOf(error);
        return false;
      }
    }, { timeout: wait.timeout, intervals: wait.intervals ?? [250, 500, 1_000] }).toBe(true);
  } catch (error) {
    if (error instanceof AgentWaitFailure) throw error;
    throw new AgentWaitFailure(
      `${wait.description}: the approval ${approvalId} the Client rendered was not listed by GET /chat/approvals `
      + `within ${wait.timeout} ms (last read listed [${lastApprovalIds.join(', ')}]`
      + `${lastReadError === undefined ? '' : `; the last read failed: ${lastReadError}`})`,
    );
  }
  if (found === undefined) throw new AgentWaitFailure(`${wait.description}: the approval was never read`);
  return found;
}

/** Wait for the generation the attempt's tool call created to leave the running states. */
export interface GenerationSettleReader {
  /** `Pending` and `Processing` are the two statuses the delete route refuses. */
  readStatus(generationId: string): Promise<string>;
}

/**
 * Wait until a captured generation is deletable, then report the outcome.
 *
 * `DELETE /vto/generations/{id}` refuses a generation that is still `Pending` or `Processing`
 * (409), so a teardown cannot dispose of one before it settles. This is a bounded `expect.poll`
 * like every other wait in this module, but it reports rather than throws: a generation that
 * never settles is left for the attempt's teardown to record honestly (the delete is refused,
 * the reference reads back `present`, and the separate teardown gate fails), never silently
 * skipped.
 */
export async function settleCapturedGenerations(
  generationIds: readonly string[],
  reader: GenerationSettleReader,
  wait: AgentWait,
): Promise<{ settled: boolean; unresolved: string[]; reason?: string }> {
  const pending = new Set(generationIds);
  if (pending.size === 0) return { settled: true, unresolved: [] };
  let lastError: string | undefined;
  try {
    await expect.poll(async () => {
      for (const generationId of [...pending]) {
        try {
          const status = await reader.readStatus(generationId);
          if (status !== 'Pending' && status !== 'Processing') pending.delete(generationId);
        } catch (error) {
          lastError = messageOf(error);
        }
      }
      return pending.size === 0;
    }, { timeout: wait.timeout, intervals: wait.intervals ?? [2_000, 5_000, 10_000] }).toBe(true);
  } catch {
    return {
      settled: false,
      unresolved: [...pending],
      reason: `${wait.description}: ${pending.size} generation(s) were still Pending/Processing after ${wait.timeout} ms`
        + `${lastError === undefined ? '' : `; the last read failed: ${lastError}`}`,
    };
  }
  return { settled: true, unresolved: [] };
}
