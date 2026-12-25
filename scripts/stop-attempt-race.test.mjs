import assert from 'node:assert/strict';
import test from 'node:test';
import {
  classifyCorrelatedStopCancelResponse,
  durableRunIdFromPartialStream,
  raceStopAttempt,
} from '../tests/support/stop-attempt-race.ts';
import {
  StopCancelContractViolation,
  StopLifecycleContractViolation,
} from '../tests/support/stop-cancel-outcome.ts';

// #547: the async coordinator is Playwright-free and injectable. These cases use only
// deferred promises and snapshot functions to pin every lifecycle ordering without timers.

const RUN = '11111111-1111-4111-8111-111111111111';
const STALE = '22222222-2222-4222-8222-222222222222';
const CLICKABLE = { count: 1, visible: true, enabled: true };
const SUCCESS_DECISION = {
  kind: 'terminal-success',
  runId: RUN,
  status: 'succeeded',
  lastSeq: 20,
};
const CANCEL_REQUEST = { method: 'POST', path: `/chat/runs/${RUN}/cancel` };

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((fulfil, fail) => {
    resolve = fulfil;
    reject = fail;
  });
  return { promise, resolve, reject };
}

async function flush() {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

function successBody(status = 'succeeded') {
  return {
    run_id: RUN,
    status,
    terminal: true,
    outcome: 'already_terminal',
    stop_reason: status === 'succeeded' ? 'finish' : 'tool_errors',
    error_code: null,
    last_seq: 20,
  };
}

function correlatedSuccess(overrides = {}) {
  return {
    status: 200,
    url: `https://agent.example.test/chat/runs/${RUN}/cancel`,
    body: successBody(),
    ...overrides,
  };
}

function dependencies(overrides = {}) {
  return {
    description: 'The injected Stop race',
    observeUntilAction: async () => ({ decision: 'completion-settled', control: CLICKABLE }),
    click: async () => { throw new Error('click must not be called on the stream-first path'); },
    waitForCancelResponse: () => new Promise(() => {}),
    streamState: () => ({ state: 'fulfilled', body: 'the strict settled stream' }),
    waitForStreamSettled: () => new Promise(() => {}),
    waitForStreamRunId: async () => RUN,
    readCancelRequests: () => [],
    proveCompletedStream: async (body) => {
      assert.equal(body, 'the strict settled stream');
      return { candidateRunId: RUN, decision: SUCCESS_DECISION };
    },
    ...overrides,
  };
}

test('stream-first completion returns the proven candidate without clicking Stop', async () => {
  let clicked = false;
  const outcome = await raceStopAttempt(dependencies({
    click: async () => { clicked = true; },
  }));
  assert.equal(outcome.kind, 'completed-before-stop');
  assert.equal(outcome.path, 'stream-first');
  assert.equal(outcome.candidateRunId, RUN);
  assert.equal(outcome.decision.kind, 'terminal-success');
  assert.equal(clicked, false);
});

test('a resolved no-request Stop click accepts strict stream success as completion', async () => {
  const clickSignal = deferred();
  const streamSettled = deferred();
  let stream = { state: 'pending' };
  let clicked = false;
  let cancelResponseRequested = false;
  const running = raceStopAttempt(dependencies({
    observeUntilAction: async () => ({ decision: 'click-stop', control: CLICKABLE }),
    click: async () => { clicked = true; clickSignal.resolve(); },
    waitForCancelResponse: () => {
      cancelResponseRequested = true;
      return new Promise(() => {});
    },
    streamState: () => stream,
    waitForStreamSettled: () => streamSettled.promise,
  }));
  await clickSignal.promise;
  stream = { state: 'fulfilled', body: 'the strict settled stream' };
  streamSettled.resolve();
  const outcome = await running;
  assert.equal(clicked, true);
  assert.equal(cancelResponseRequested, true);
  assert.equal(outcome.kind, 'completed-before-stop');
  assert.equal(outcome.path, 'resolved-click-no-request');
});

test('a resolved click with a real cancel response returns the correlated clicked outcome', async () => {
  const clickSignal = deferred();
  const streamSettled = deferred();
  const cancelResponse = deferred();
  let stream = { state: 'pending' };
  const running = raceStopAttempt(dependencies({
    observeUntilAction: async () => ({ decision: 'click-stop', control: CLICKABLE }),
    click: async () => { clickSignal.resolve(); },
    waitForCancelResponse: () => cancelResponse.promise,
    streamState: () => stream,
    waitForStreamSettled: () => streamSettled.promise,
    readCancelRequests: () => [CANCEL_REQUEST],
  }));
  await clickSignal.promise;
  stream = { state: 'fulfilled', body: 'the strict settled stream' };
  streamSettled.resolve();
  await flush();
  cancelResponse.resolve(correlatedSuccess());
  const outcome = await running;
  assert.equal(outcome.kind, 'clicked');
  assert.equal(outcome.decision.runId, RUN);
  assert.equal(outcome.decision.kind, 'terminal-success');
  assert.equal(outcome.streamDurableRunId, RUN);
  assert.equal(outcome.response.url, `https://agent.example.test/chat/runs/${RUN}/cancel`);
});

test('a failed Stop click falls back to strict successful stream completion when no cancel request exists', async () => {
  const streamSettled = deferred();
  let stream = { state: 'pending' };
  const running = raceStopAttempt(dependencies({
    observeUntilAction: async () => ({ decision: 'click-stop', control: CLICKABLE }),
    click: async () => {
      stream = { state: 'fulfilled', body: 'the strict settled stream' };
      streamSettled.resolve();
      throw new Error('the control disappeared as the candidate completed');
    },
    streamState: () => stream,
    waitForStreamSettled: () => streamSettled.promise,
  }));
  const outcome = await running;
  assert.equal(outcome.kind, 'completed-before-stop');
  assert.equal(outcome.path, 'failed-click');
});

test('missing or broken Stop with a pending stream fails by name at the observation bound', async () => {
  await assert.rejects(raceStopAttempt(dependencies({
    observeUntilAction: async () => ({
      decision: 'await-stop',
      control: { count: 1, visible: true, enabled: false },
    }),
    streamState: () => ({ state: 'pending' }),
  })), (error) => (
    error instanceof StopLifecycleContractViolation
    && error.message.includes('neither the official Stop')
    && error.message.includes('The injected Stop race')
  ));
  await assert.rejects(raceStopAttempt(dependencies({
    observeUntilAction: async () => ({
      decision: 'invalid-control',
      control: { count: 2, visible: true, enabled: true },
    }),
    streamState: () => ({ state: 'pending' }),
  })), StopLifecycleContractViolation);
});

test('a click with recorded cancel traffic but no response fails even when the stream succeeds', async () => {
  const clickSignal = deferred();
  const streamSettled = deferred();
  const cancelResponse = deferred();
  let stream = { state: 'pending' };
  const running = raceStopAttempt(dependencies({
    observeUntilAction: async () => ({ decision: 'click-stop', control: CLICKABLE }),
    click: async () => { clickSignal.resolve(); },
    waitForCancelResponse: () => cancelResponse.promise,
    streamState: () => stream,
    waitForStreamSettled: () => streamSettled.promise,
    readCancelRequests: () => [CANCEL_REQUEST],
  }));
  await clickSignal.promise;
  stream = { state: 'fulfilled', body: 'the strict settled stream' };
  streamSettled.resolve();
  await flush();
  cancelResponse.reject(new Error('the cancel response wait ended'));
  await assert.rejects(running, (error) => (
    error instanceof StopLifecycleContractViolation
    && error.message.includes('no actual HTTP cancel response')
    && error.message.includes(`/chat/runs/${RUN}/cancel`)
  ));
});

test('a resolved no-op click is rejected when strict stream success proof fails', async () => {
  const streamSettled = deferred();
  let stream = { state: 'pending' };
  const proofFailure = new StopLifecycleContractViolation('the candidate journal is not terminal');
  const running = raceStopAttempt(dependencies({
    observeUntilAction: async () => ({ decision: 'click-stop', control: CLICKABLE }),
    click: async () => {
      stream = { state: 'fulfilled', body: 'not a strict success' };
      streamSettled.resolve();
    },
    streamState: () => stream,
    waitForStreamSettled: () => streamSettled.promise,
    proveCompletedStream: async () => { throw proofFailure; },
  }));
  await assert.rejects(running, (error) => error === proofFailure);
});

test('a resolved no-op click is rejected when exact candidate cancel traffic was recorded', async () => {
  const clickSignal = deferred();
  const streamSettled = deferred();
  const cancelResponse = deferred();
  let stream = { state: 'pending' };
  const running = raceStopAttempt(dependencies({
    observeUntilAction: async () => ({ decision: 'click-stop', control: CLICKABLE }),
    click: async () => { clickSignal.resolve(); },
    waitForCancelResponse: () => cancelResponse.promise,
    streamState: () => stream,
    waitForStreamSettled: () => streamSettled.promise,
    readCancelRequests: () => [CANCEL_REQUEST],
  }));
  await clickSignal.promise;
  stream = { state: 'fulfilled', body: 'the strict settled stream' };
  streamSettled.resolve();
  await flush();
  cancelResponse.reject(new Error('the cancel response did not arrive'));
  await assert.rejects(running, (error) => (
    error instanceof StopLifecycleContractViolation
    && error.message.includes(`POST /chat/runs/${RUN}/cancel`)
  ));
});

test('cancel responses must match the stream-derived durable id, not merely be self-consistent', () => {
  assert.deepEqual(
    classifyCorrelatedStopCancelResponse(correlatedSuccess(), RUN),
    SUCCESS_DECISION,
  );
  const staleSelfConsistent = correlatedSuccess({
    url: `https://agent.example.test/chat/runs/${STALE}/cancel`,
    body: { ...successBody(), run_id: STALE },
  });
  assert.throws(
    () => classifyCorrelatedStopCancelResponse(staleSelfConsistent, RUN),
    StopLifecycleContractViolation,
  );
  assert.throws(
    () => classifyCorrelatedStopCancelResponse(
      correlatedSuccess({ body: { ...successBody(), run_id: STALE } }),
      RUN,
    ),
    StopCancelContractViolation,
  );
  assert.throws(
    () => classifyCorrelatedStopCancelResponse(correlatedSuccess({ status: 409 }), RUN),
    StopLifecycleContractViolation,
  );
});

test('incremental SSE parsing captures only a complete RUN_STARTED durable id', () => {
  const complete = `data: ${JSON.stringify({
    type: 'RUN_STARTED',
    runId: `${RUN}#0`,
    threadId: 'thread',
  })}\n`;
  assert.equal(durableRunIdFromPartialStream(complete), RUN);
  assert.equal(durableRunIdFromPartialStream(complete.slice(0, -1)), undefined);
  assert.equal(durableRunIdFromPartialStream('data: {"type":"STEP_STARTED"}\n'), undefined);
  assert.throws(
    () => durableRunIdFromPartialStream('data: {"type":"RUN_STARTED","runId":"not-routed"}\n'),
    StopLifecycleContractViolation,
  );
});
