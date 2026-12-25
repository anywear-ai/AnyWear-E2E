import {
  StopLifecycleContractViolation,
  cancelRequestsForRun,
  cancelRunIdFromResponseUrl,
  classifyStopCancelResponse,
  stopCancelRequestPath,
  type StopCancelDecision,
  type StopCancelTrafficRequest,
  type StopControlObservation,
  type StopRaceDecision,
} from './stop-cancel-outcome.ts';

/**
 * The Playwright-free coordinator for the #547 immediate official Stop attempt.
 *
 * The browser wrapper supplies one bounded observation of the official role control versus
 * the accepted POST /chat stream, the actual click, the wait for its real cancel response,
 * the stream's settled body/state, the passive RUN_STARTED identity reader, recorded cancel
 * traffic since the attempt baseline, and the strict completed-stream proof. This module
 * coordinates their ordering without timers, Playwright types or production hooks.
 */

/** One actual browser cancel response, before correlation with the accepted stream. */
export interface StopCancelResponseEvidence {
  readonly status: number;
  readonly url: string;
  readonly body: unknown;
}

export type StopTerminalSuccessDecision = Extract<StopCancelDecision, { readonly kind: 'terminal-success' }>;

/** The strict stream-derived proof for a candidate that completed before Stop took effect. */
export interface StopCompletedStreamProof {
  readonly candidateRunId: string;
  readonly decision: StopTerminalSuccessDecision;
}

export type StopObservedStreamState =
  | { readonly state: 'pending' }
  | { readonly state: 'fulfilled'; readonly body: string }
  | { readonly state: 'rejected'; readonly error: unknown };

export interface StopRaceObservation {
  readonly decision: StopRaceDecision;
  readonly control: StopControlObservation;
}

export interface StopAttemptRaceDependencies {
  /** One bounded browser observation; `await-stop` means the bound expired with neither event. */
  readonly observeUntilAction: () => Promise<StopRaceObservation>;
  readonly click: () => Promise<void>;
  /** Starts waiting for the real HTTP response before the injected click is invoked. */
  readonly waitForCancelResponse: () => Promise<StopCancelResponseEvidence>;
  readonly streamState: () => StopObservedStreamState;
  /** Resolves (never rejects) when the accepted stream promise settles. */
  readonly waitForStreamSettled: () => Promise<void>;
  /** Captures `${durableRunId}#${attempt}` from the passive stream observer's RUN_STARTED. */
  readonly waitForStreamRunId: () => Promise<string>;
  /** Recorded POST cancel requests since the attempt baseline, never earlier traffic. */
  readonly readCancelRequests: () => readonly StopCancelTrafficRequest[];
  /** Reads the candidate journal and returns only a strict successful terminal proof. */
  readonly proveCompletedStream: (body: string) => Promise<StopCompletedStreamProof>;
  readonly description: string;
}

export type StopCompletedPath = 'stream-first' | 'resolved-click-no-request' | 'failed-click';

export type StopAttemptRaceOutcome =
  | {
    readonly kind: 'clicked';
    readonly decision: StopCancelDecision;
    readonly response: StopCancelResponseEvidence;
    readonly streamDurableRunId: string;
  }
  | {
    readonly kind: 'completed-before-stop';
    readonly body: string;
    readonly candidateRunId: string;
    readonly decision: StopTerminalSuccessDecision;
    readonly path: StopCompletedPath;
  };

type Settled<T> =
  | { readonly state: 'pending' }
  | { readonly state: 'fulfilled'; readonly value: T }
  | { readonly state: 'rejected'; readonly error: unknown };

interface TrackedPromise<T> {
  readonly state: () => Settled<T>;
  readonly settled: Promise<void>;
}

function trackPromise<T>(promise: Promise<T>): TrackedPromise<T> {
  let current: Settled<T> = { state: 'pending' };
  const settled = new Promise<void>((resolve) => {
    void promise.then(
      (value) => {
        current = { state: 'fulfilled', value };
        resolve();
      },
      (error: unknown) => {
        current = { state: 'rejected', error };
        resolve();
      },
    );
  });
  return { state: () => current, settled };
}

function errorMessageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The real durable id embedded in the AG-UI wire run id `${durableRunId}#${attempt}`. */
export function durableRunIdFromWireRunId(wireRunId: string): string {
  const hash = wireRunId.lastIndexOf('#');
  if (hash <= 0) {
    throw new StopLifecycleContractViolation(
      `the observed RUN_STARTED runId ${JSON.stringify(wireRunId)} does not name a durable id and attempt suffix`,
    );
  }
  const suffix = wireRunId.slice(hash + 1);
  if (!/^(0|[1-9][0-9]*)$/.test(suffix)) {
    throw new StopLifecycleContractViolation(
      `the observed RUN_STARTED runId ${JSON.stringify(wireRunId)} carries a non-numeric attempt suffix`,
    );
  }
  return wireRunId.slice(0, hash);
}

/**
 * Parse the durable candidate id from already-observed SSE text, including a partial body.
 *
 * The passive observer appends chunks incrementally. Only newline-terminated `data:` lines
 * are considered, so a chunk boundary in the middle of RUN_STARTED simply keeps polling.
 */
export function durableRunIdFromPartialStream(body: string): string | undefined {
  const lines = body.split(/\r?\n/);
  lines.pop();
  for (const line of lines) {
    if (!line.startsWith('data:')) continue;
    const raw = line.slice(5).trimStart();
    let event: unknown;
    try {
      event = JSON.parse(raw) as unknown;
    } catch {
      continue;
    }
    if (!isRecord(event) || event.type !== 'RUN_STARTED') continue;
    if (typeof event.runId !== 'string' || event.runId.length === 0) {
      throw new StopLifecycleContractViolation('the observed RUN_STARTED carries no non-empty wire runId');
    }
    return durableRunIdFromWireRunId(event.runId);
  }
  return undefined;
}

/**
 * Correlate a real cancel response with the accepted stream's durable candidate id.
 *
 * A self-consistent stale response (its URL and body both name another run) is rejected
 * because its URL id differs from the stream id. A URL naming the expected run but a body
 * naming another run is rejected by `classifyStopCancelResponse(expectedRunId)` as well.
 */
export function classifyCorrelatedStopCancelResponse(
  response: StopCancelResponseEvidence,
  expectedStreamRunId: string,
): StopCancelDecision {
  if (expectedStreamRunId.length === 0) {
    throw new StopLifecycleContractViolation('the accepted stream supplied no durable candidate id for the cancel response');
  }
  if (response.status !== 200) {
    throw new StopLifecycleContractViolation(
      `the Stop cancel response answered HTTP ${response.status} instead of 200`,
    );
  }
  const urlRunId = cancelRunIdFromResponseUrl(response.url);
  if (urlRunId !== expectedStreamRunId) {
    throw new StopLifecycleContractViolation(
      `the cancel response URL names run ${JSON.stringify(urlRunId)} instead of the accepted stream's durable candidate ${expectedStreamRunId}`,
    );
  }
  return classifyStopCancelResponse(response.body, expectedStreamRunId);
}

/** Coordinate stream-first, resolved no-op/real click, and failed-click Stop outcomes. */
export async function raceStopAttempt(
  deps: StopAttemptRaceDependencies,
): Promise<StopAttemptRaceOutcome> {
  const { description } = deps;

  const completedFrom = async (
    body: string,
    path: StopCompletedPath,
  ): Promise<StopAttemptRaceOutcome> => {
    const proof = await deps.proveCompletedStream(body);
    if (proof.candidateRunId.length === 0) {
      throw new StopLifecycleContractViolation(`${description}: the strict stream proof supplied no durable candidate run id`);
    }
    const requests = cancelRequestsForRun(deps.readCancelRequests(), proof.candidateRunId);
    if (requests.length > 0) {
      throw new StopLifecycleContractViolation(
        `${description}: the strict successful stream cannot take the no-cancel branch because recorded traffic `
        + `carries ${requests.length} POST ${stopCancelRequestPath(proof.candidateRunId)} request(s) for the candidate`,
      );
    }
    return {
      kind: 'completed-before-stop',
      body,
      candidateRunId: proof.candidateRunId,
      decision: proof.decision,
      path,
    };
  };

  const observation = await deps.observeUntilAction();
  if (observation.decision === 'await-stop') {
    throw new StopLifecycleContractViolation(
      `${description}: neither the official Stop generating role button became visible and clickable nor the accepted `
      + `POST /chat stream completed before the UI bound (last control ${JSON.stringify(observation.control)}, stream pending)`,
    );
  }
  if (observation.decision === 'invalid-control') {
    throw new StopLifecycleContractViolation(
      `${description}: ${observation.control.count} accessible "Stop generating" role buttons were rendered; the official control must be unique`,
    );
  }

  const beforeClick = deps.streamState();
  if (observation.decision === 'completion-settled' || beforeClick.state !== 'pending') {
    if (beforeClick.state === 'pending') {
      throw new StopLifecycleContractViolation(`${description}: stream completion won the race without a settled body`);
    }
    if (beforeClick.state === 'rejected') {
      throw new StopLifecycleContractViolation(
        `${description}: the accepted POST /chat stream ended before Stop was clicked without a completed run: `
        + errorMessageOf(beforeClick.error),
        { cause: beforeClick.error },
      );
    }
    return await completedFrom(beforeClick.body, 'stream-first');
  }
  if (observation.decision !== 'click-stop') {
    throw new StopLifecycleContractViolation(`${description}: the Stop race ended without a click or completion`);
  }

  const cancel = trackPromise(deps.waitForCancelResponse());
  let clickFailed = false;
  let clickFailure: unknown;
  try {
    await deps.click();
  } catch (error) {
    clickFailed = true;
    clickFailure = error;
  }

  const completionPath = (): StopCompletedPath => (
    clickFailed ? 'failed-click' : 'resolved-click-no-request'
  );
  const clickNote = (): string => (
    clickFailed
      ? `the official Stop click failed: ${errorMessageOf(clickFailure)}`
      : 'the official Stop click resolved'
  );
  const clicked = async (response: StopCancelResponseEvidence): Promise<StopAttemptRaceOutcome> => {
    let streamDurableRunId: string;
    try {
      streamDurableRunId = await deps.waitForStreamRunId();
    } catch (error) {
      throw new StopLifecycleContractViolation(
        `${description}: the actual cancel response could not be correlated with the accepted POST /chat stream `
        + `because its RUN_STARTED durable id was not captured: ${errorMessageOf(error)}`,
        { cause: error },
      );
    }
    return {
      kind: 'clicked',
      decision: classifyCorrelatedStopCancelResponse(response, streamDurableRunId),
      response,
      streamDurableRunId,
    };
  };

  for (;;) {
    const stream = deps.streamState();
    const cancelState = cancel.state();
    if (cancelState.state === 'fulfilled') {
      return await clicked(cancelState.value);
    }
    if (cancelState.state === 'rejected') {
      if (stream.state === 'fulfilled') {
        try {
          return await completedFrom(stream.body, completionPath());
        } catch (error) {
          throw new StopLifecycleContractViolation(
            `${description}: ${clickNote()}, no actual HTTP cancel response was obtained, and the strict stream `
            + `completion did not authorize the no-cancel branch: ${errorMessageOf(error)}`,
            { cause: error },
          );
        }
      }
      throw new StopLifecycleContractViolation(
        `${description}: ${clickNote()}, but no HTTP cancel response arrived before the wait ended `
        + `(accepted POST /chat stream: ${stream.state})`,
        { cause: clickFailed ? clickFailure : cancelState.error },
      );
    }
    if (stream.state === 'rejected') {
      if (deps.readCancelRequests().length > 0) {
        await cancel.settled;
        continue;
      }
      throw new StopLifecycleContractViolation(
        `${description}: ${clickNote()}, no cancel request was recorded, and the accepted POST /chat stream ended `
        + `without positive terminal success: ${errorMessageOf(stream.error)}`,
        { cause: stream.error },
      );
    }
    if (stream.state === 'fulfilled') {
      try {
        return await completedFrom(stream.body, completionPath());
      } catch (error) {
        if (deps.readCancelRequests().length > 0) {
          await cancel.settled;
          continue;
        }
        throw error;
      }
    }
    await Promise.race([cancel.settled, deps.waitForStreamSettled()]);
  }
}
