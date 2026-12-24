/**
 * The contract branch-decision and post-Stop evidence predicates for issue #547.
 *
 * The first durable `POST /chat/runs/{runId}/cancel` of a live candidate answers HTTP 200
 * in one of two contract-documented shapes (AnyWear-Agent `cancelRun`):
 *
 * - an active run is cancelled: `outcome: "cancelled"`, `status: "cancelled"`,
 *   `stop_reason: "client_cancel"`, `error_code: null`, and the candidate journal ends in
 *   one cancelled `RUN_FINISHED` with no `RUN_ERROR`; the old reply stays canonical;
 * - the run finished first: the call is read-only and returns the run's actual terminal
 *   state with `outcome: "already_terminal"`, `terminal: true` and its real `last_seq`.
 *   Only a successful terminal (`succeeded` or `succeeded_with_tool_errors`) is accepted
 *   here; the candidate's reply is then the active reply and must be present, without
 *   any cancellation or failure damage.
 *
 * Every other answer fails by name: a failed terminal run, `already_cancelled` on the
 * first Stop, a missing/unknown outcome, `terminal: false`, a wrong status, a cancel
 * reason on a succeeded run, or a `last_seq` that is not the candidate journal's own last
 * wire position. The helpers are Playwright-free, so `scripts/stop-cancel-outcome.test.mjs`
 * pins the accept/reject decisions offline; the deployed spec gathers the evidence and
 * asserts that the violation list is empty.
 *
 * A short candidate can instead finish before the official Stop is observed or clicked.
 * That branch has no cancel response and must never claim one. The accepted POST /chat
 * stream supplies the candidate's real `${durableRunId}#${attempt}` identity; its journal
 * must pass the same successful terminal proof, the settled canonical/rendered reply must
 * be the candidate, and recorded traffic must contain no exact cancel request for that
 * candidate. Absent/broken controls, a failed/nonterminal/invalid journal, or a click that
 * neither issued cancel traffic nor proved successful completion fail by name.
 */

/** A contract-valid first Stop outcome for one live candidate. */
export type StopCancelDecision =
  | {
    readonly kind: 'cancelled';
    readonly runId: string;
    readonly status: 'cancelled';
    readonly lastSeq: number;
  }
  | {
    readonly kind: 'terminal-success';
    readonly runId: string;
    readonly status: 'succeeded' | 'succeeded_with_tool_errors';
    readonly lastSeq: number;
  };

/** The only two cancellation stop reasons the Agent's durable contract records. */
const CANCELLED_STOP_REASONS = new Set(['client_cancel', 'retry_denied']);

/** A named rejection of a cancel answer that is not one of the two documented outcomes. */
export class StopCancelContractViolation extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StopCancelContractViolation';
  }
}

/** A named rejection of a Stop lifecycle that neither clicked nor proved completion. */
export class StopLifecycleContractViolation extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'StopLifecycleContractViolation';
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isSequencePosition(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/** The durable run id the browser's own cancel response URL named. */
export function cancelRunIdFromResponseUrl(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new StopCancelContractViolation(`the cancel response URL ${JSON.stringify(url)} is not a URL`);
  }
  const match = /^\/chat\/runs\/([^/]+)\/cancel$/.exec(parsed.pathname);
  if (match === null) {
    throw new StopCancelContractViolation(
      `the cancel response URL ${JSON.stringify(parsed.pathname)} is not /chat/runs/{runId}/cancel`,
    );
  }
  let runId: string;
  try {
    runId = decodeURIComponent(match[1]);
  } catch {
    throw new StopCancelContractViolation('the cancel response URL carries an undecodable run id');
  }
  if (runId.length === 0) {
    throw new StopCancelContractViolation('the cancel response URL carries no run id');
  }
  return runId;
}

/**
 * The AG-UI `RunAgentInput.runId` carried by an accepted browser POST /chat.
 *
 * This is the protocol request id, not the durable candidate id: the Agent mints the
 * latter server-side and the accepted stream's `RUN_STARTED` names it as
 * `${durableRunId}#${attempt}`. It is validated only to keep the request shape honest.
 */
export function clientRunIdFromRunAgentInput(body: unknown): string {
  if (!isRecord(body) || typeof body.runId !== 'string' || body.runId.length === 0) {
    throw new StopLifecycleContractViolation(
      'the accepted POST /chat RunAgentInput has no non-empty top-level runId',
    );
  }
  return body.runId;
}

/** The exact browser cancel route for one durable candidate run. */
export function stopCancelRequestPath(runId: string): string {
  if (runId.length === 0) {
    throw new StopLifecycleContractViolation('a cancel route needs a non-empty durable run id');
  }
  return `/chat/runs/${encodeURIComponent(runId)}/cancel`;
}

/** One recorded agent request, reduced to what proves a candidate's cancel traffic. */
export interface StopCancelTrafficRequest {
  readonly method: string;
  readonly path: string;
}

/** Recorded POSTs for this candidate's exact cancel path; absence is meaningful evidence. */
export function cancelRequestsForRun(
  requests: readonly StopCancelTrafficRequest[],
  runId: string,
): StopCancelTrafficRequest[] {
  const expectedPath = stopCancelRequestPath(runId);
  return requests.filter((request) => request.method === 'POST' && request.path === expectedPath);
}

/** The official Stop role button as observed without blocking or clicking hidden DOM. */
export interface StopControlObservation {
  readonly count: number;
  readonly visible: boolean;
  readonly enabled: boolean;
}

/** What the observed official role control currently permits. */
export type StopControlDisposition = 'clickable' | 'absent' | 'not-clickable' | 'ambiguous';

/** Classify the official role control; more than one match is a named contract failure. */
export function stopControlDisposition(evidence: StopControlObservation): StopControlDisposition {
  if (!Number.isSafeInteger(evidence.count) || evidence.count < 0) {
    throw new StopLifecycleContractViolation(
      `the official Stop control count ${JSON.stringify(evidence.count)} is not a non-negative integer`,
    );
  }
  if (evidence.count > 1) return 'ambiguous';
  if (evidence.count === 0) return 'absent';
  return evidence.visible && evidence.enabled ? 'clickable' : 'not-clickable';
}

/** The next bounded Stop race step: completion wins when it settled first. */
export type StopRaceDecision = 'completion-settled' | 'click-stop' | 'invalid-control' | 'await-stop';

/**
 * Decide the next race step from settled-stream evidence and a nonblocking control read.
 *
 * The caller gives completion priority because it has already happened: it must prove the
 * completion and no cancel request rather than click a control that is merely still painted.
 * If the stream is pending, an actually visible and enabled official role control is clicked
 * immediately; an ambiguous control fails; absent/not-clickable controls keep the race bounded.
 */
export function stopRaceDecision(
  streamSettled: boolean,
  control: StopControlObservation,
): StopRaceDecision {
  if (streamSettled) return 'completion-settled';
  const disposition = stopControlDisposition(control);
  if (disposition === 'clickable') return 'click-stop';
  if (disposition === 'ambiguous') return 'invalid-control';
  return 'await-stop';
}

/**
 * Classify the HTTP 200 body of the first Stop for `expectedRunId`.
 *
 * Throws `StopCancelContractViolation` for every non-documented answer. The returned
 * decision carries the body's own `last_seq`, which the journal predicate then checks
 * against the candidate journal's actual last wire position.
 */
export function classifyStopCancelResponse(body: unknown, expectedRunId: string): StopCancelDecision {
  if (!isRecord(body)) {
    throw new StopCancelContractViolation('the cancel response body is not a JSON object');
  }
  if (typeof body.run_id !== 'string' || body.run_id.length === 0) {
    throw new StopCancelContractViolation('the cancel response carries no run_id');
  }
  if (body.run_id !== expectedRunId) {
    throw new StopCancelContractViolation(
      `the cancel response names run ${JSON.stringify(body.run_id)} instead of the requested run ${expectedRunId}`,
    );
  }
  if (body.terminal !== true) {
    throw new StopCancelContractViolation(
      `the cancel response is not terminal (terminal: ${JSON.stringify(body.terminal)})`,
    );
  }
  if (!isSequencePosition(body.last_seq)) {
    throw new StopCancelContractViolation(
      `the cancel response last_seq ${JSON.stringify(body.last_seq)} is not a non-negative integer sequence position`,
    );
  }
  const status = body.status;
  const outcome = body.outcome;
  if (outcome === 'cancelled') {
    if (status !== 'cancelled') {
      throw new StopCancelContractViolation(
        `the cancelled outcome returned status ${JSON.stringify(status)} instead of cancelled`,
      );
    }
    if (body.stop_reason !== 'client_cancel') {
      throw new StopCancelContractViolation(
        `the cancelled Stop records stop_reason ${JSON.stringify(body.stop_reason)} instead of client_cancel`,
      );
    }
    if (body.error_code !== null) {
      throw new StopCancelContractViolation(
        `the cancelled Stop carries error_code ${JSON.stringify(body.error_code)}; cancellation is not a failure`,
      );
    }
    return { kind: 'cancelled', runId: expectedRunId, status: 'cancelled', lastSeq: body.last_seq };
  }
  if (outcome !== 'already_terminal') {
    throw new StopCancelContractViolation(
      `the cancel response outcome ${JSON.stringify(outcome)} is not the documented cancelled or already_terminal outcome`,
    );
  }
  if (status !== 'succeeded' && status !== 'succeeded_with_tool_errors') {
    throw new StopCancelContractViolation(
      `the read-only already_terminal branch returned status ${JSON.stringify(status)}; `
      + 'only succeeded or succeeded_with_tool_errors is a documented Stop outcome',
    );
  }
  if (body.error_code !== null) {
    throw new StopCancelContractViolation(
      `the already_terminal success carries error_code ${JSON.stringify(body.error_code)}; a successful run has no failure code`,
    );
  }
  if (typeof body.stop_reason === 'string' && CANCELLED_STOP_REASONS.has(body.stop_reason)) {
    throw new StopCancelContractViolation(
      `the already_terminal success carries the cancellation stop_reason ${JSON.stringify(body.stop_reason)}`,
    );
  }
  return { kind: 'terminal-success', runId: expectedRunId, status, lastSeq: body.last_seq };
}

/** One committed wire event the candidate journal exposes. */
export interface StopCancelWireEvent {
  readonly seq: number;
  readonly type: string;
  readonly payload: Readonly<Record<string, unknown>>;
}

/** The candidate run's own terminal journal read. */
export interface StopCancelJournalEvidence {
  readonly runId: string;
  readonly status: string;
  readonly terminal: boolean;
  readonly lastSeq: number;
  readonly events: readonly StopCancelWireEvent[];
}

function outcomeTypeOfEvent(event: StopCancelWireEvent): string | undefined {
  const outcome = event.payload.outcome;
  if (!isRecord(outcome) || typeof outcome.type !== 'string') return undefined;
  return outcome.type;
}

function anywearStatusOfEvent(event: StopCancelWireEvent): string | undefined {
  const metadata = event.payload.metadata;
  if (!isRecord(metadata) || !isRecord(metadata.anywear)) return undefined;
  const status = metadata.anywear.status;
  return typeof status === 'string' ? status : undefined;
}

/**
 * The violations of the candidate journal against the classified Stop outcome.
 *
 * Both branches require the same durable run, `terminal: true`, the response's own status
 * and real `last_seq`, a final `RUN_FINISHED` at that position, exactly one terminal
 * terminator and no `RUN_ERROR`. A cancelled branch additionally needs the cancelled
 * outcome/status; a terminal-success branch needs the success terminator advertising the
 * response's status and no cancellation-labelled terminator anywhere in the run.
 */
export function stopCancelJournalViolations(
  decision: StopCancelDecision,
  journal: StopCancelJournalEvidence,
  where: string,
): string[] {
  const violations: string[] = [];
  const add = (message: string): void => {
    violations.push(`${where}: ${message}`);
  };
  if (journal.runId !== decision.runId) {
    add(`the journal names run ${JSON.stringify(journal.runId)} instead of ${decision.runId}`);
  }
  if (journal.terminal !== true) {
    add('the candidate journal is not terminal');
  }
  if (journal.status !== decision.status) {
    add(`the candidate journal status ${JSON.stringify(journal.status)} does not match the cancel response ${JSON.stringify(decision.status)}`);
  }
  if (journal.lastSeq !== decision.lastSeq) {
    add(`the cancel response last_seq ${decision.lastSeq} is not the candidate journal's real last_seq ${journal.lastSeq}`);
  }
  if (journal.events.length === 0) {
    add('the candidate journal has no events');
    return violations;
  }
  for (let index = 1; index < journal.events.length; index += 1) {
    if (journal.events[index].seq <= journal.events[index - 1].seq) {
      add(`the candidate journal seq is not strictly increasing at event ${index}`);
      break;
    }
  }
  const last = journal.events[journal.events.length - 1];
  if (last.seq !== journal.lastSeq) {
    add(`the candidate journal's last event seq ${last.seq} is not its last_seq ${journal.lastSeq}`);
  }
  if (last.type !== 'RUN_FINISHED') {
    add(`the candidate journal ends with ${last.type} instead of RUN_FINISHED`);
  }
  const lastOutcome = outcomeTypeOfEvent(last);
  const lastStatus = anywearStatusOfEvent(last);
  if (decision.kind === 'cancelled') {
    if (lastOutcome !== 'cancelled') {
      add(`the candidate journal's final RUN_FINISHED outcome is ${JSON.stringify(lastOutcome)} instead of cancelled`);
    }
    if (lastStatus !== 'cancelled') {
      add(`the candidate journal's final RUN_FINISHED status is ${JSON.stringify(lastStatus)} instead of cancelled`);
    }
  } else {
    if (lastOutcome !== 'success') {
      add(`the successful candidate's final RUN_FINISHED outcome is ${JSON.stringify(lastOutcome)} instead of success`);
    }
    if (lastStatus !== decision.status) {
      add(`the successful candidate's final RUN_FINISHED status is ${JSON.stringify(lastStatus)} instead of ${decision.status}`);
    }
    for (const event of journal.events) {
      if (event.type === 'RUN_FINISHED'
        && (outcomeTypeOfEvent(event) === 'cancelled' || anywearStatusOfEvent(event) === 'cancelled')) {
        add(`the successful candidate's journal carries a cancelled RUN_FINISHED at seq ${event.seq}`);
      }
    }
  }
  const runErrors = journal.events.filter((event) => event.type === 'RUN_ERROR');
  if (runErrors.length > 0) {
    add(`the candidate journal carries ${runErrors.length} RUN_ERROR event(s)`);
  }
  let terminalTerminators = 0;
  for (const event of journal.events) {
    if (event.type === 'RUN_ERROR') {
      terminalTerminators += 1;
      continue;
    }
    if (event.type !== 'RUN_FINISHED') continue;
    const outcome = outcomeTypeOfEvent(event);
    if (outcome === undefined) {
      add(`the RUN_FINISHED at seq ${event.seq} carries no outcome type`);
      continue;
    }
    if (outcome === 'interrupt') continue;
    terminalTerminators += 1;
  }
  if (terminalTerminators !== 1) {
    add(`the candidate journal carries ${terminalTerminators} terminal terminator(s) instead of exactly one`);
  }
  return violations;
}

/**
 * Build the terminal-success decision for a candidate that finished before any Stop.
 *
 * There is no cancel response to classify. The candidate journal itself must be terminal
 * with only a successful status, then pass the same single-terminator / success-outcome /
 * status / real-last-seq / no-error proof as an `already_terminal` Stop response.
 */
export function classifyPreStopTerminalSuccess(
  journal: StopCancelJournalEvidence,
  expectedRunId: string,
  where = 'The candidate that completed before Stop',
): StopCancelDecision {
  if (expectedRunId.length === 0) {
    throw new StopLifecycleContractViolation(`${where}: the accepted stream yielded no durable candidate run id`);
  }
  if (journal.runId !== expectedRunId) {
    throw new StopCancelContractViolation(
      `${where}: the journal names run ${JSON.stringify(journal.runId)} instead of the stream candidate ${expectedRunId}`,
    );
  }
  if (journal.terminal !== true) {
    throw new StopLifecycleContractViolation(`${where}: the candidate journal is not terminal`);
  }
  if (journal.status !== 'succeeded' && journal.status !== 'succeeded_with_tool_errors') {
    throw new StopLifecycleContractViolation(
      `${where}: the candidate journal status ${JSON.stringify(journal.status)} is not a successful terminal status`,
    );
  }
  if (!isSequencePosition(journal.lastSeq)) {
    throw new StopLifecycleContractViolation(
      `${where}: the candidate journal last_seq ${JSON.stringify(journal.lastSeq)} is not a non-negative integer`,
    );
  }
  const decision: StopCancelDecision = {
    kind: 'terminal-success',
    runId: expectedRunId,
    status: journal.status,
    lastSeq: journal.lastSeq,
  };
  const violations = stopCancelJournalViolations(decision, journal, where);
  if (violations.length > 0) {
    throw new StopCancelContractViolation(
      `the completion before Stop is not a contract-valid terminal success: ${violations.join('; ')}`,
    );
  }
  return decision;
}

/** Evidence for the no-click completion branch: stream-derived id, journal and traffic. */
export interface StopPreStopCompletionEvidence {
  readonly candidateRunId: string;
  readonly journal: StopCancelJournalEvidence;
  readonly cancelRequests: readonly StopCancelTrafficRequest[];
}

/**
 * Admit completion before Stop only with the strict journal success and no cancel request.
 *
 * A recorded POST for this candidate's exact cancel path means the Stop path was exercised:
 * the scenario must consume its actual HTTP response and classify it, never take this branch.
 */
export function classifyPreStopCompletionWithoutCancel(
  evidence: StopPreStopCompletionEvidence,
): StopCancelDecision {
  const { candidateRunId, journal, cancelRequests } = evidence;
  const requests = cancelRequestsForRun(cancelRequests, candidateRunId);
  if (requests.length > 0) {
    throw new StopLifecycleContractViolation(
      `completion-before-Stop is not admissible: recorded traffic carries ${requests.length} POST `
      + `${stopCancelRequestPath(candidateRunId)} request(s) for the candidate; its real cancel response must be classified`,
    );
  }
  return classifyPreStopTerminalSuccess(journal, candidateRunId);
}

/** The canonical/rendered reply state a settled Stop branch must show. */
export type StopCancelSettleMode = 'cancelled' | 'retry-activated' | 'turn-activated';

/**
 * The canonical and rendered reply evidence after the candidate settles.
 *
 * `repliesBefore` are the rendered root reply texts before Stop and `repliesAfter` the
 * settled texts; `assistantRunIdsBefore/After` are the distinct assistant run ids in
 * canonical history order. A cancelled branch leaves both exactly unchanged and has no
 * candidate reply. `retry-activated` replaces exactly the newest prior reply with the
 * candidate's; `turn-activated` appends exactly the candidate's reply to the prior ones.
 */
export interface StopCancelSettledEvidence {
  readonly mode: StopCancelSettleMode;
  readonly candidateRunId: string;
  readonly repliesBefore: readonly string[];
  readonly repliesAfter: readonly string[];
  readonly assistantRunIdsBefore: readonly string[];
  readonly assistantRunIdsAfter: readonly string[];
  readonly candidateReplyText: string;
}

function sameStrings(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

/** Violations of the settled reply state; an empty list is the only accepted state. */
export function stopCancelSettledViolations(evidence: StopCancelSettledEvidence): string[] {
  const violations: string[] = [];
  const { mode, candidateRunId, repliesBefore, repliesAfter, assistantRunIdsBefore, assistantRunIdsAfter } = evidence;
  if (candidateRunId.length === 0) {
    violations.push('the Stop did not name a candidate run');
  }
  if (assistantRunIdsBefore.includes(candidateRunId)) {
    violations.push('the Stop candidate was already a canonical assistant reply before Stop');
  }
  if (mode === 'cancelled') {
    if (!sameStrings(repliesAfter, repliesBefore)) {
      violations.push('a cancelled candidate must leave the rendered replies unchanged');
    }
    if (!sameStrings(assistantRunIdsAfter, assistantRunIdsBefore)) {
      violations.push('a cancelled candidate must not become a canonical assistant reply run');
    }
    if (evidence.candidateReplyText !== '') {
      violations.push('a cancelled candidate has no successful reply text');
    }
    return violations;
  }
  if (evidence.candidateReplyText.length === 0) {
    violations.push('the successful Stop candidate has no committed reply text');
  }
  const expectedAfter = mode === 'retry-activated'
    ? (repliesBefore.length >= 1 ? [...repliesBefore.slice(0, -1), evidence.candidateReplyText] : undefined)
    : [...repliesBefore, evidence.candidateReplyText];
  if (expectedAfter === undefined) {
    violations.push('a retry activation needs a prior newest reply to replace');
  } else if (!sameStrings(repliesAfter, expectedAfter)) {
    violations.push(
      mode === 'retry-activated'
        ? 'a successful Retry must replace only the newest prior reply with the candidate reply'
        : 'a successful turn must add the candidate reply after the prior replies exactly once',
    );
  }
  const expectedRuns = mode === 'retry-activated'
    ? (assistantRunIdsBefore.length >= 1
      ? [...assistantRunIdsBefore.slice(0, -1), candidateRunId]
      : undefined)
    : [...assistantRunIdsBefore, candidateRunId];
  if (expectedRuns === undefined) {
    violations.push('a retry activation needs a prior canonical assistant reply run to replace');
  } else if (!sameStrings(assistantRunIdsAfter, expectedRuns)) {
    violations.push(
      mode === 'retry-activated'
        ? 'a successful Retry must replace the newest canonical assistant run with the candidate run'
        : 'a successful turn must add the candidate run after the prior canonical assistant runs exactly once',
    );
  }
  return violations;
}

/** The official surface controls observed after the Stop branch settled. */
export interface StopCancelControlEvidence {
  /** Visible `Stop generating` buttons. */
  readonly stopControlCount: number;
  /** Rendered one-slot pending assistant reply overlays. */
  readonly pendingOverlayCount: number;
  /** Rendered `"The reply failed."` danger banners. */
  readonly errorBannerCount: number;
}

/** Violations of the restored surface controls; the empty list is the settled state. */
export function stopCancelControlViolations(evidence: StopCancelControlEvidence): string[] {
  const violations: string[] = [];
  if (evidence.stopControlCount !== 0) {
    violations.push(`the official Stop generating control is still rendered (${evidence.stopControlCount})`);
  }
  if (evidence.pendingOverlayCount !== 0) {
    violations.push(`the pending assistant reply overlay is still rendered (${evidence.pendingOverlayCount})`);
  }
  if (evidence.errorBannerCount !== 0) {
    violations.push(`a "The reply failed." danger banner is still rendered (${evidence.errorBannerCount})`);
  }
  return violations;
}
