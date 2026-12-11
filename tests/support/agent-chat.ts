import { expect } from '@playwright/test';
import type { APIRequestContext, APIResponse, Response } from '@playwright/test';
import { isJsonContentType } from './service-json-response.mjs';

/**
 * The deployed chat agent's own public read and decision surface (#418).
 *
 * The agent is a separate deployable (`AnyWear-Agent`) with its own ECS service and its own
 * database, but it is served by the **same** CloudFront origin as the Service: `/chat` and
 * `/chat/*` route to the agent target group. `AnyWear-Infra`'s `e2e-hold` already uses that
 * origin as `AGENT_URL`, so the suite needs no new environment variable — the agent origin is
 * the `E2E_SERVICE_URL` origin, and no workflow surface changes.
 *
 * This module owns only what the gate reads from the agent itself:
 *
 *  - `GET /chat/health`, the public identity read, as the scenarios' precondition;
 *  - `GET /chat/runs/{id}/events`, the run's own event page (`{run_id, status, terminal,
 *    last_seq, events}` over **wire and audit** kinds), which is how `run_recovered`,
 *    `tool-output-error` and `finish`/`error` are observed without a CloudWatch grant;
 *  - the approvals pair, `GET /chat/approvals` and `POST /chat/approvals/{id}` (202), as the
 *    typed read and decision of one route contract. The three scenes press the Client's own
 *    `Approve`, so the `202` they record is the Client's, and no scene sends a second decision;
 *    the decision caller exists so a decision is expressed once, against one typed pair;
 *  - `POST /chat` as the wake a run parked `awaiting_grant` needs, replaying the same client
 *    request id the Client already sent.
 *
 * Every wait is a bounded `expect.poll` and never a latency assertion: each bound states the
 * platform behaviour it outlasts (a recovery scan, an approval card, an ECS replacement), and a
 * wait that expires fails by name with what it last observed, because the repository requires a
 * required CI gate to fail clearly instead of skipping. The Service's own user data
 * (`GET /vto/generations`, `GET /outfits`, `GET /users/me`, `POST /wardrobe/items/{id}/archive`)
 * stays in the scenarios that own it.
 */

/** The agent's route prefix on the shared origin; the whole surface is under it. */
export const AGENT_CHAT_PREFIX = '/chat';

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
 * does) would never match the `POST /chat` stream or the `POST /chat/approvals/{id}` answer.
 * The origin scope and the document-navigation exclusion are the two properties that keep the
 * Client SPA's own fallback document from satisfying a race.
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
 * The per-scenario bounds from #418's `### Bounds`, as the waits that enforce them.
 *
 * Each is a ceiling on the platform behaviour it outlasts, never a measurement of observed
 * latency: the approval card, the decision, the run's terminal status, the observation of a
 * refused tool call, and the first eligible sweep after a killed lease expires. A wait that
 * reaches its ceiling fails by name with what it last observed.
 */
export const AGENT_CARD_WAIT_MS = 120_000;
export const AGENT_APPROVAL_ROW_WAIT_MS = 15_000;
export const AGENT_DECISION_WAIT_MS = 15_000;
export const AGENT_RUN_TERMINAL_WAIT_MS = 300_000;
export const AGENT_TOOL_FAILURE_WAIT_MS = 15_000;
export const AGENT_RECOVERY_SETTLED_WAIT_MS = 180_000;

/**
 * The bound on the terminal `finish` chunk appearing after the terminal run row.
 *
 * The resumed drive commits the terminal status (`finishRun`) before it appends the bridge's
 * terminal `finish` chunk (`await bridge.finish(status)`), so a page read the instant the run
 * turns terminal can observe the row without that last event. The poll outlasts the append; it
 * is a convergence ceiling on that write order, not a latency measurement, and it stays well
 * inside the 300 s terminal bound.
 */
export const AGENT_FINISH_WAIT_MS = 60_000;

/**
 * The bound on a created generation becoming deletable.
 *
 * `DELETE /vto/generations/{id}` refuses a generation that is still `Pending` or `Processing`,
 * so the attempt's teardown waits inside the scenario's own budget. It is deliberately shorter
 * than the VTO platform's 900 s worker-recovery floor: the scene budgets (600 s and 900 s) are
 * the binding bounds, and a generation a worker replacement interrupts past this wait is
 * reported as the separate teardown-gate failure the repository already owns rather than
 * extending the scenario by a recovery floor.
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
 * A refusal here is a **named failure**, never a skip: a gate whose agent is unreachable must be
 * red for that reason, and the message names the URL, the status and the typed body code the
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

/** One committed event on the run's page: a wire chunk or an audit fact. */
export interface AgentRunEvent {
  readonly seq: number;
  readonly kind: string;
  readonly childRunId: string | null;
  readonly payload: unknown;
  readonly createdAt: string;
}

/**
 * The run's own event page (`GET /chat/runs/{id}/events`, `Accept: application/json`).
 *
 * `events` carries **wire and audit** kinds, so the same read that proves the stream's
 * `finish`/`tool-output-error` frames also carries `run_recovered` and `run_status`. That is why
 * the drill needs no CloudWatch grant.
 */
export interface AgentRunPage {
  readonly runId: string;
  readonly status: string;
  readonly terminal: boolean;
  readonly lastSeq: number;
  readonly events: readonly AgentRunEvent[];
}

function parseRunEvent(value: unknown): AgentRunEvent | undefined {
  if (!isRecord(value)) return undefined;
  const seq = value.seq;
  const kind = textOf(value.kind);
  if (typeof seq !== 'number' || !Number.isSafeInteger(seq) || kind === undefined) return undefined;
  const childRunId = value.child_run_id;
  return {
    seq,
    kind,
    childRunId: typeof childRunId === 'string' ? childRunId : null,
    payload: value.payload,
    createdAt: textOf(value.created_at) ?? '',
  };
}

/**
 * One run page read, validated before it is used.
 *
 * A malformed page is a named failure rather than a silently empty observation: the scenarios
 * count frames and audit facts on this page, so a page whose shape moved would otherwise read
 * as "zero events".
 */
export async function readAgentRunPage(
  request: APIRequestContext,
  serviceUrl: string,
  runId: string,
  headers: Record<string, string>,
): Promise<AgentRunPage> {
  const url = agentURLOf(serviceUrl, `/runs/${encodeURIComponent(runId)}/events`);
  const response = await request.get(url, {
    headers: { ...headers, Accept: 'application/json' },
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
  const lastSeq = body.last_seq;
  const rawEvents = body.events;
  if (observedRunId !== runId || runStatus === undefined || typeof terminal !== 'boolean'
    || typeof lastSeq !== 'number' || !Number.isSafeInteger(lastSeq) || !Array.isArray(rawEvents)) {
    throw new Error(
      `The deployed agent's run page read failed: GET ${url} answered a malformed page `
      + `(run_id ${JSON.stringify(body.run_id)}, status ${JSON.stringify(body.status)}, `
      + `terminal ${JSON.stringify(body.terminal)}, last_seq ${JSON.stringify(body.last_seq)}, `
      + `events ${Array.isArray(body.events) ? 'array' : JSON.stringify(body.events)})`,
    );
  }
  const events: AgentRunEvent[] = [];
  for (const value of rawEvents) {
    const event = parseRunEvent(value);
    if (event === undefined) {
      throw new Error(`The deployed agent's run page read failed: GET ${url} answered an event without a seq and kind`);
    }
    events.push(event);
  }
  return { runId: observedRunId, status: runStatus, terminal, lastSeq, events };
}

/** The page's events of one kind, in sequence order. */
export function runEventsOfKind(page: AgentRunPage, kind: string): AgentRunEvent[] {
  return page.events.filter((event) => event.kind === kind);
}

/** One `run_recovered` audit fact, as the sweeper writes it. */
export interface RunRecoveredFact {
  readonly previousAttempt: number | null;
  readonly newAttempt: number | null;
  readonly previousStatus: string | null;
}

/**
 * The page's `run_recovered` facts, read from their own payload.
 *
 * The sweeper appends `{previous_attempt, new_attempt, previous_status}` when it claims an
 * expired lease, and `previous_status` is the status the claim predicate selected
 * (`running`/`waiting_children`) — which is also the proof that the stop landed inside a live
 * run rather than after it settled.
 */
export function runRecoveredFacts(page: AgentRunPage): RunRecoveredFact[] {
  return runEventsOfKind(page, 'run_recovered').map((event) => {
    const payload = isRecord(event.payload) ? event.payload : {};
    return {
      previousAttempt: typeof payload.previous_attempt === 'number' ? payload.previous_attempt : null,
      newAttempt: typeof payload.new_attempt === 'number' ? payload.new_attempt : null,
      previousStatus: textOf(payload.previous_status) ?? null,
    };
  });
}

/** The tool call ids one wire kind names, from its own payload. */
export function runToolCallIdsOfKind(page: AgentRunPage, kind: string): string[] {
  return runEventsOfKind(page, kind)
    .map((event) => (isRecord(event.payload) ? textOf(event.payload.toolCallId) : undefined))
    .filter((id): id is string => id !== undefined);
}

/**
 * The `errorText` one wire kind carries, from its own payload.
 *
 * The event page stores the `UIMessageChunk` itself as the payload
 * (`AnyWear-Agent/src/ledger/events.ts`), so a `tool-output-error` frame's `errorText` is the
 * text the agent wrote for that tool failure — which is how the refused-tool-call scene tells
 * the Service's own answer from the agent's `no_saved_outfit` path without any other read.
 */
export function runErrorTextsOfKind(page: AgentRunPage, kind: string): string[] {
  return runEventsOfKind(page, kind)
    .map((event) => (isRecord(event.payload) ? textOf(event.payload.errorText) : undefined))
    .filter((text): text is string => text !== undefined);
}

/**
 * The `messageMetadata.status` each `finish` frame carries, in event order.
 *
 * An interrupted run's stream finishes twice: the park writes a `finish` whose status is
 * `waiting_approval`, and the resumed tail writes the terminal `finish` (`succeeded`, or
 * `succeeded_with_tool_errors` when the tool result recorded an error). Neither is an `error`
 * frame. The event page stores the `UIMessageChunk` itself as the payload
 * (`AnyWear-Agent/src/ledger/events.ts`), and `finishChunk` puts the status at
 * `messageMetadata.status` (`AnyWear-Agent/src/http/sse.ts`), so that is where this reads it.
 */
export function runFinishStatuses(page: AgentRunPage): string[] {
  return runEventsOfKind(page, 'finish')
    .map((event) => (isRecord(event.payload) && isRecord(event.payload.messageMetadata)
      ? textOf(event.payload.messageMetadata.status)
      : undefined))
    .filter((status): status is string => status !== undefined);
}

/**
 * Wait until the run page reports exactly the expected `finish` statuses, in order.
 *
 * This is a bounded poll rather than a one-shot read because the terminal run row and the
 * bridge's terminal `finish` chunk are two writes: the row is committed first, so a page read
 * at that instant can carry only the park's `finish`. The returned page is the snapshot that
 * matched, so its `error` frames are the ones to assert on. On expiry the failure names the
 * observed finish statuses, the run status and the snapshot's last sequence.
 */
export async function waitForRunFinishStatuses(
  request: APIRequestContext,
  serviceUrl: string,
  headers: Record<string, string>,
  runId: string,
  expected: readonly string[],
  wait: { timeout?: number; description?: string } = {},
): Promise<AgentRunPage> {
  const description = wait.description ?? 'The run must publish its finish frames';
  const timeout = wait.timeout ?? AGENT_FINISH_WAIT_MS;
  let lastPage: AgentRunPage | undefined;
  let lastStatuses: string[] = [];
  try {
    return await waitForAgentRunPage(request, serviceUrl, headers, runId, (page) => {
      lastPage = page;
      lastStatuses = runFinishStatuses(page);
      return lastStatuses.length === expected.length
        && lastStatuses.every((status, index) => status === expected[index]);
    }, { timeout, description });
  } catch (error) {
    if (!(error instanceof AgentWaitFailure)) throw error;
    throw new AgentWaitFailure(
      `${description}: the run ${runId} did not publish the expected finish statuses within ${timeout} ms `
      + `(observed ${JSON.stringify(lastStatuses)}, expected ${JSON.stringify(expected)}; `
      + `run status ${lastPage?.status ?? 'unread'}, terminal ${String(lastPage?.terminal ?? 'unread')}, `
      + `last_seq ${lastPage?.lastSeq ?? 'unread'}). The bound is a ceiling on the platform's own `
      + 'convergence, not a latency measurement',
    );
  }
}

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
    headers: { ...headers, Accept: 'application/json' },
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

/** The decision `POST /chat/approvals/{id}` records. */
export type AgentApprovalDecision = 'approve' | 'reject';

/** What one decision answered; the scenario asserts the 202 and the run that follows it. */
export interface AgentDecisionAnswer {
  readonly status: number;
  readonly body: unknown;
}

/**
 * Send exactly one decision for one approval.
 *
 * It sends and reports; it never retries, because a replayed decision is refused by the
 * approval's own state and could only add noise (the Client's own transport makes the same
 * choice). The scenario asserts the `202`, so a refusal is visible where it happened.
 */
export async function decideAgentApproval(
  request: APIRequestContext,
  serviceUrl: string,
  headers: Record<string, string>,
  approvalId: string,
  decision: AgentApprovalDecision,
): Promise<AgentDecisionAnswer> {
  const url = agentURLOf(serviceUrl, `/approvals/${encodeURIComponent(approvalId)}`);
  const response = await request.post(url, {
    headers: { ...headers, Accept: 'application/json', 'Content-Type': 'application/json' },
    data: JSON.stringify({ decision }),
    timeout: AGENT_READ_TIMEOUT_MS,
  });
  return { status: response.status(), body: await agentJsonBody(response) };
}

/** One chat turn, in the Client's own `POST /chat` shape. */
export interface AgentChatTurn {
  /** The client request id: the original run is found by it, which is what wakes a park. */
  readonly id: string;
  readonly conversationId?: string;
  readonly messages: readonly { readonly role: 'user'; readonly content: string }[];
}

/**
 * Re-post one turn with the client request id the Client already used.
 *
 * This is the run-level wake a run parked `awaiting_grant` needs: the agent resolves the same
 * client request id, claims the parked run with the fresh bearer and drives it again, and the
 * tool re-executes through the same receipt. The answer is a replay stream, so the call is
 * bounded by the run's terminal wait rather than by a stream idleness rule.
 */
export async function replayChatTurn(
  request: APIRequestContext,
  serviceUrl: string,
  headers: Record<string, string>,
  turn: AgentChatTurn,
  timeoutMs: number,
): Promise<number> {
  const response = await request.post(agentURLOf(serviceUrl, ''), {
    headers: { ...headers, Accept: 'text/event-stream', 'Content-Type': 'application/json' },
    data: JSON.stringify(turn),
    timeout: timeoutMs,
  });
  return response.status();
}

/**
 * A failure the wait must report as raised.
 *
 * A wait's predicate raises this for a state no amount of waiting can fix — two `run_recovered`
 * facts, a terminal run that never recovered — so the wait rethrows it intact instead of
 * restating it as its own timeout.
 */
export class AgentWaitFailure extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AgentWaitFailure';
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
        lastReadError = messageOf(error);
        return false;
      }
      lastPage = page;
      lastReadError = undefined;
      return predicate(page);
    }, { timeout: wait.timeout, intervals: wait.intervals ?? [250, 500, 1_000, 2_000] }).toBe(true);
  } catch (error) {
    if (error instanceof AgentWaitFailure) throw error;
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

/** Wait for the run's page to report `terminal: true`. */
export async function waitForAgentRunTerminal(
  request: APIRequestContext,
  serviceUrl: string,
  headers: Record<string, string>,
  runId: string,
  wait: AgentWait,
): Promise<AgentRunPage> {
  return waitForAgentRunPage(request, serviceUrl, headers, runId, (page) => page.terminal, wait);
}

/**
 * Wait for the approval row the card rendered to appear in `GET /chat/approvals`.
 *
 * The approval route is also the only owner-facing read that names the run behind an approval,
 * so the scenarios take the run id from here. A row that never appears is a named failure: the
 * card was rendered from the stream, so its approval id must exist for the decision to be
 * addressable.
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
