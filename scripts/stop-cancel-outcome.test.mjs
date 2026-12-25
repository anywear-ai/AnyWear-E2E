import assert from 'node:assert/strict';
import test from 'node:test';
import {
  StopCancelContractViolation,
  StopLifecycleContractViolation,
  cancelRequestsForRun,
  cancelRunIdFromResponseUrl,
  classifyPreStopCompletionWithoutCancel,
  classifyPreStopTerminalSuccess,
  classifyStopCancelResponse,
  clientRunIdFromRunAgentInput,
  stopCancelRequestPath,
  stopCancelControlViolations,
  stopCancelJournalViolations,
  stopCancelSettledViolations,
  stopControlDisposition,
  stopRaceDecision,
} from '../tests/support/stop-cancel-outcome.ts';

// #547: the first durable Stop of a live candidate answers HTTP 200 in one of exactly two
// documented shapes. These offline tests pin the accept/reject decision, the candidate
// journal predicate and the settled reply/control predicates the deployed Stop scenarios use.

const RUN = '11111111-1111-4111-8111-111111111111';

function cancelledBody(overrides = {}) {
  return {
    run_id: RUN,
    status: 'cancelled',
    terminal: true,
    outcome: 'cancelled',
    stop_reason: 'client_cancel',
    error_code: null,
    last_seq: 12,
    ...overrides,
  };
}

function successBody(overrides = {}) {
  return {
    run_id: RUN,
    status: 'succeeded',
    terminal: true,
    outcome: 'already_terminal',
    stop_reason: 'finish',
    error_code: null,
    last_seq: 20,
    ...overrides,
  };
}

function wireEvent(seq, type, outcome, status) {
  return {
    seq,
    type,
    payload: {
      type,
      metadata: { anywear: { seq, ...(status === undefined ? {} : { status }) } },
      ...(outcome === undefined ? {} : { outcome }),
    },
  };
}

function cancelledJournal(overrides = {}) {
  return {
    runId: RUN,
    status: 'cancelled',
    terminal: true,
    lastSeq: 12,
    events: [
      wireEvent(1, 'RUN_STARTED'),
      wireEvent(11, 'TEXT_MESSAGE_CONTENT'),
      wireEvent(12, 'RUN_FINISHED', { type: 'cancelled' }, 'cancelled'),
    ],
    ...overrides,
  };
}

function successJournal(overrides = {}) {
  return {
    runId: RUN,
    status: 'succeeded',
    terminal: true,
    lastSeq: 20,
    events: [
      wireEvent(1, 'RUN_STARTED'),
      wireEvent(19, 'TEXT_MESSAGE_CONTENT'),
      wireEvent(20, 'RUN_FINISHED', { type: 'success' }, 'succeeded'),
    ],
    ...overrides,
  };
}

test('the complete client_cancel response is the only accepted cancelled shape', () => {
  assert.deepEqual(classifyStopCancelResponse(cancelledBody(), RUN), {
    kind: 'cancelled',
    runId: RUN,
    status: 'cancelled',
    lastSeq: 12,
  });
});

test('already_terminal accepts only the two successful terminal statuses', () => {
  assert.deepEqual(classifyStopCancelResponse(successBody(), RUN), {
    kind: 'terminal-success',
    runId: RUN,
    status: 'succeeded',
    lastSeq: 20,
  });
  assert.deepEqual(
    classifyStopCancelResponse(successBody({ status: 'succeeded_with_tool_errors', stop_reason: 'tool_errors' }), RUN),
    { kind: 'terminal-success', runId: RUN, status: 'succeeded_with_tool_errors', lastSeq: 20 },
  );
});

const rejectedBodies = [
  ['a failed terminal run', successBody({ status: 'failed', stop_reason: 'model_error', error_code: 'model_error' })],
  ['a cancelled status under already_terminal', successBody({ status: 'cancelled' })],
  ['an unknown outcome', successBody({ outcome: 'completed' })],
  ['a missing outcome', successBody({ outcome: undefined })],
  ['already_cancelled on the first Stop', cancelledBody({ outcome: 'already_cancelled' })],
  ['terminal false', cancelledBody({ terminal: false })],
  ['a wrong run id', cancelledBody({ run_id: '22222222-2222-4222-8222-222222222222' })],
  ['a missing run id', cancelledBody({ run_id: undefined })],
  ['a negative last_seq', cancelledBody({ last_seq: -1 })],
  ['a fractional last_seq', successBody({ last_seq: 12.5 })],
  ['a missing last_seq', successBody({ last_seq: undefined })],
  ['cancelled without the cancelled status', cancelledBody({ status: 'succeeded' })],
  ['cancelled without client_cancel', cancelledBody({ stop_reason: 'retry_denied' })],
  ['cancelled with an error code', cancelledBody({ error_code: 'model_error' })],
  ['a successful terminal with a failure code', successBody({ error_code: 'internal_error' })],
  ['a successful terminal with the client_cancel reason', successBody({ stop_reason: 'client_cancel' })],
  ['a successful terminal with the retry_denied reason', successBody({ stop_reason: 'retry_denied' })],
  ['a non-object body', null],
];

for (const [label, body] of rejectedBodies) {
  test(`the cancel classifier rejects ${label}`, () => {
    assert.throws(() => classifyStopCancelResponse(body, RUN), StopCancelContractViolation);
  });
}

test('the cancel response URL yields the durable run id it requested', () => {
  assert.equal(
    cancelRunIdFromResponseUrl(`https://agent.example.test/chat/runs/${RUN}/cancel`),
    RUN,
  );
  assert.equal(
    cancelRunIdFromResponseUrl('https://agent.example.test/chat/runs/run%20one/cancel'),
    'run one',
  );
  assert.throws(() => cancelRunIdFromResponseUrl('https://agent.example.test/chat/runs//cancel'),
    StopCancelContractViolation);
  assert.throws(() => cancelRunIdFromResponseUrl('https://agent.example.test/chat/threads/x/cancel'),
    StopCancelContractViolation);
  assert.throws(() => cancelRunIdFromResponseUrl('not a url'), StopCancelContractViolation);
});

test('the cancelled branch accepts the cancelled journal with its real last_seq', () => {
  assert.deepEqual(
    stopCancelJournalViolations(
      classifyStopCancelResponse(cancelledBody(), RUN),
      cancelledJournal(),
      'The cancelled candidate',
    ),
    [],
  );
});

test('a cancel response last_seq that is not the journal last wire position fails', () => {
  const wrong = stopCancelJournalViolations(
    classifyStopCancelResponse(cancelledBody({ last_seq: 11 }), RUN),
    cancelledJournal(),
    'The cancelled candidate',
  );
  assert.ok(wrong.some((violation) => violation.includes('last_seq')));
});

test('the cancelled branch rejects a successful, failed or unterminated journal', () => {
  const decision = classifyStopCancelResponse(cancelledBody(), RUN);
  assert.ok(stopCancelJournalViolations(decision, successJournal({
    status: 'succeeded',
    events: [
      wireEvent(1, 'RUN_STARTED'),
      wireEvent(12, 'RUN_FINISHED', { type: 'success' }, 'succeeded'),
    ],
  }), 'The cancelled candidate').length > 0);
  assert.ok(stopCancelJournalViolations(decision, cancelledJournal({
    events: [
      wireEvent(1, 'RUN_STARTED'),
      wireEvent(11, 'RUN_ERROR', undefined, 'failed'),
      wireEvent(12, 'RUN_FINISHED', { type: 'cancelled' }, 'cancelled'),
    ],
  }), 'The cancelled candidate').some((violation) => violation.includes('RUN_ERROR')));
  assert.ok(stopCancelJournalViolations(decision, cancelledJournal({ terminal: false }), 'The cancelled candidate').length > 0);
  assert.ok(stopCancelJournalViolations(decision, cancelledJournal({
    events: [wireEvent(1, 'RUN_STARTED')],
  }), 'The cancelled candidate').length > 0);
});

test('the successful terminal branch accepts a success journal at its real last_seq', () => {
  const decision = classifyStopCancelResponse(successBody(), RUN);
  assert.deepEqual(stopCancelJournalViolations(decision, successJournal(), 'The successful candidate'), []);
  const withToolErrors = classifyStopCancelResponse(
    successBody({ status: 'succeeded_with_tool_errors', stop_reason: 'tool_errors' }),
    RUN,
  );
  assert.deepEqual(stopCancelJournalViolations(withToolErrors, successJournal({
    status: 'succeeded_with_tool_errors',
    events: [
      wireEvent(1, 'RUN_STARTED'),
      wireEvent(20, 'RUN_FINISHED', { type: 'success' }, 'succeeded_with_tool_errors'),
    ],
  }), 'The successful candidate'), []);
});

test('a successful terminal journal must advertise its own status and real last_seq', () => {
  const decision = classifyStopCancelResponse(successBody(), RUN);
  const wrongSeq = stopCancelJournalViolations(decision, successJournal({ lastSeq: 19, events: [
    wireEvent(1, 'RUN_STARTED'),
    wireEvent(19, 'RUN_FINISHED', { type: 'success' }, 'succeeded'),
  ] }), 'The successful candidate');
  assert.ok(wrongSeq.some((violation) => violation.includes('last_seq')));
  const wrongStatus = stopCancelJournalViolations(decision, successJournal({
    status: 'succeeded_with_tool_errors',
    events: [
      wireEvent(1, 'RUN_STARTED'),
      wireEvent(20, 'RUN_FINISHED', { type: 'success' }, 'succeeded_with_tool_errors'),
    ],
  }), 'The successful candidate');
  assert.ok(wrongStatus.some((violation) => violation.includes('status')));
});

test('the successful terminal branch rejects cancellation or failure damage in the journal', () => {
  const decision = classifyStopCancelResponse(successBody(), RUN);
  const cancelledTerminator = stopCancelJournalViolations(decision, successJournal({
    events: [
      wireEvent(1, 'RUN_STARTED'),
      wireEvent(19, 'RUN_FINISHED', { type: 'cancelled' }, 'cancelled'),
      wireEvent(20, 'RUN_FINISHED', { type: 'success' }, 'succeeded'),
    ],
  }), 'The successful candidate');
  assert.ok(cancelledTerminator.some((violation) => violation.includes('cancelled')));
  assert.ok(cancelledTerminator.some((violation) => violation.includes('terminator')));
  const runError = stopCancelJournalViolations(decision, successJournal({
    events: [
      wireEvent(1, 'RUN_STARTED'),
      wireEvent(19, 'RUN_ERROR', undefined, 'failed'),
      wireEvent(20, 'RUN_FINISHED', { type: 'success' }, 'succeeded'),
    ],
  }), 'The successful candidate');
  assert.ok(runError.some((violation) => violation.includes('RUN_ERROR')));
  const interruptedOnly = stopCancelJournalViolations(decision, successJournal({
    events: [
      wireEvent(1, 'RUN_STARTED'),
      wireEvent(20, 'RUN_FINISHED', { type: 'interrupt' }, 'waiting_approval'),
    ],
  }), 'The successful candidate');
  assert.ok(interruptedOnly.length > 0);
});

test('a lawful approval park before the successful final terminator is preserved', () => {
  const decision = classifyStopCancelResponse(successBody(), RUN);
  const parkedThenSucceeded = successJournal({
    events: [
      wireEvent(1, 'RUN_STARTED'),
      wireEvent(5, 'RUN_FINISHED', { type: 'interrupt' }, 'waiting_approval'),
      wireEvent(6, 'RUN_STARTED'),
      wireEvent(20, 'RUN_FINISHED', { type: 'success' }, 'succeeded'),
    ],
  });
  assert.deepEqual(stopCancelJournalViolations(decision, parkedThenSucceeded, 'The successful candidate'), []);
});

const cancelledDecision = classifyStopCancelResponse(cancelledBody(), RUN);
const successDecision = classifyStopCancelResponse(successBody(), RUN);

function settled(overrides = {}) {
  return {
    mode: 'cancelled',
    candidateRunId: 'candidate',
    repliesBefore: ['prefix', 'denied', 'wardrobe'],
    repliesAfter: ['prefix', 'denied', 'wardrobe'],
    assistantRunIdsBefore: ['r-prefix', 'r-denied', 'r-wardrobe'],
    assistantRunIdsAfter: ['r-prefix', 'r-denied', 'r-wardrobe'],
    candidateReplyText: '',
    ...overrides,
  };
}

test('a cancelled Stop leaves the replies and canonical assistant runs unchanged', () => {
  assert.deepEqual(stopCancelSettledViolations(settled()), []);
});

test('a cancelled branch fails when the old reply changes, disappears or a candidate reply appears', () => {
  assert.ok(stopCancelSettledViolations(settled({ repliesAfter: ['prefix', 'denied'] })).length > 0);
  assert.ok(stopCancelSettledViolations(settled({ repliesAfter: ['prefix', 'denied', 'new'] })).length > 0);
  assert.ok(stopCancelSettledViolations(settled({
    assistantRunIdsAfter: ['r-prefix', 'r-denied', 'r-wardrobe', 'candidate'],
  })).length > 0);
  assert.ok(stopCancelSettledViolations(settled({ candidateReplyText: 'new' })).length > 0);
});

test('a successful Retry replaces exactly the newest reply and its canonical run', () => {
  const evidence = settled({
    mode: 'retry-activated',
    repliesAfter: ['prefix', 'denied', 'candidate reply'],
    assistantRunIdsAfter: ['r-prefix', 'r-denied', 'candidate'],
    candidateReplyText: 'candidate reply',
  });
  assert.deepEqual(stopCancelSettledViolations(evidence), []);
});

test('a successful Retry fails when the reply is missing, appended, duplicated or leaves both runs', () => {
  const base = settled({
    mode: 'retry-activated',
    repliesAfter: ['prefix', 'denied', 'candidate reply'],
    assistantRunIdsAfter: ['r-prefix', 'r-denied', 'candidate'],
    candidateReplyText: 'candidate reply',
  });
  assert.ok(stopCancelSettledViolations({ ...base, candidateReplyText: '' }).length > 0);
  assert.ok(stopCancelSettledViolations({ ...base, repliesAfter: ['prefix', 'denied', 'wardrobe'] }).length > 0);
  assert.ok(stopCancelSettledViolations({
    ...base,
    repliesAfter: ['prefix', 'denied', 'wardrobe', 'candidate reply'],
  }).length > 0);
  assert.ok(stopCancelSettledViolations({ ...base, repliesAfter: ['prefix', 'candidate reply', 'denied'] }).length > 0);
  assert.ok(stopCancelSettledViolations({
    ...base,
    assistantRunIdsAfter: ['r-prefix', 'r-denied', 'r-wardrobe', 'candidate'],
  }).length > 0);
  assert.ok(stopCancelSettledViolations({
    ...base,
    assistantRunIdsBefore: ['r-prefix', 'r-denied', 'candidate'],
  }).length > 0);
  assert.ok(stopCancelSettledViolations({ ...base, repliesBefore: [], assistantRunIdsBefore: [] }).length > 0);
});

test('a successful ordinary turn appends exactly the candidate reply and run', () => {
  const evidence = settled({
    mode: 'turn-activated',
    repliesBefore: [],
    repliesAfter: ['candidate reply'],
    assistantRunIdsBefore: [],
    assistantRunIdsAfter: ['candidate'],
    candidateReplyText: 'candidate reply',
  });
  assert.deepEqual(stopCancelSettledViolations(evidence), []);
  const afterOne = settled({
    mode: 'turn-activated',
    repliesBefore: ['older'],
    repliesAfter: ['older', 'candidate reply'],
    assistantRunIdsBefore: ['r-older'],
    assistantRunIdsAfter: ['r-older', 'candidate'],
    candidateReplyText: 'candidate reply',
  });
  assert.deepEqual(stopCancelSettledViolations(afterOne), []);
});

test('a successful ordinary turn fails when the reply is missing, replaces or duplicates', () => {
  const base = settled({
    mode: 'turn-activated',
    repliesBefore: [],
    repliesAfter: ['candidate reply'],
    assistantRunIdsBefore: [],
    assistantRunIdsAfter: ['candidate'],
    candidateReplyText: 'candidate reply',
  });
  assert.ok(stopCancelSettledViolations({ ...base, candidateReplyText: '' }).length > 0);
  assert.ok(stopCancelSettledViolations({ ...base, repliesAfter: [] }).length > 0);
  assert.ok(stopCancelSettledViolations({ ...base, repliesAfter: ['candidate reply', 'candidate reply'] }).length > 0);
  assert.ok(stopCancelSettledViolations({ ...base, assistantRunIdsAfter: [] }).length > 0);
  assert.ok(stopCancelSettledViolations({ ...base, assistantRunIdsAfter: ['candidate', 'candidate'] }).length > 0);
});

test('the settled surface requires Stop gone, the pending overlay cleared and no error banner', () => {
  assert.deepEqual(stopCancelControlViolations({
    stopControlCount: 0,
    pendingOverlayCount: 0,
    errorBannerCount: 0,
  }), []);
  assert.ok(stopCancelControlViolations({
    stopControlCount: 1,
    pendingOverlayCount: 0,
    errorBannerCount: 0,
  }).length > 0);
  assert.ok(stopCancelControlViolations({
    stopControlCount: 0,
    pendingOverlayCount: 1,
    errorBannerCount: 0,
  }).length > 0);
  assert.ok(stopCancelControlViolations({
    stopControlCount: 0,
    pendingOverlayCount: 0,
    errorBannerCount: 1,
  }).length > 0);
});

test('the accepted RunAgentInput keeps only a non-empty protocol runId, never a durable id', () => {
  assert.equal(clientRunIdFromRunAgentInput({ runId: 'client-protocol-run' }), 'client-protocol-run');
  for (const body of [undefined, null, [], {}, { runId: '' }, { runId: 42 }]) {
    assert.throws(() => clientRunIdFromRunAgentInput(body), StopLifecycleContractViolation);
  }
});

test('the cancel request path is exact and safely encodes one durable run id', () => {
  assert.equal(stopCancelRequestPath(RUN), `/chat/runs/${RUN}/cancel`);
  assert.equal(stopCancelRequestPath('run one'), '/chat/runs/run%20one/cancel');
  assert.equal(stopCancelRequestPath('run/one'), '/chat/runs/run%2Fone/cancel');
  assert.throws(() => stopCancelRequestPath(''), StopLifecycleContractViolation);
});

test('no-cancel evidence finds only POSTs for this candidate exact cancel path', () => {
  const requests = [
    { method: 'POST', path: `/chat/runs/${RUN}/cancel` },
    { method: 'GET', path: `/chat/runs/${RUN}/cancel` },
    { method: 'POST', path: '/chat/runs/22222222-2222-4222-8222-222222222222/cancel' },
    { method: 'POST', path: `/chat/runs/${RUN}/cancel/extra` },
    { method: 'POST', path: `/chat/runs/${RUN}/events` },
    { method: 'POST', path: `https://agent.example.test/chat/runs/${RUN}/cancel` },
  ];
  assert.deepEqual(cancelRequestsForRun(requests, RUN), [requests[0]]);
  assert.deepEqual(cancelRequestsForRun(requests.slice(1), RUN), []);
  assert.deepEqual(cancelRequestsForRun(requests, 'run one'), []);
});

test('the official Stop control is clickable only when one role match is visible and enabled', () => {
  assert.equal(stopControlDisposition({ count: 1, visible: true, enabled: true }), 'clickable');
  assert.equal(stopControlDisposition({ count: 0, visible: false, enabled: false }), 'absent');
  assert.equal(stopControlDisposition({ count: 1, visible: true, enabled: false }), 'not-clickable');
  assert.equal(stopControlDisposition({ count: 1, visible: false, enabled: true }), 'not-clickable');
  assert.equal(stopControlDisposition({ count: 2, visible: true, enabled: true }), 'ambiguous');
  assert.throws(
    () => stopControlDisposition({ count: -1, visible: false, enabled: false }),
    StopLifecycleContractViolation,
  );
});

test('the bounded Stop race clicks a ready control unless stream completion settled first', () => {
  const clickable = { count: 1, visible: true, enabled: true };
  assert.equal(stopRaceDecision(false, clickable), 'click-stop');
  assert.equal(stopRaceDecision(true, clickable), 'completion-settled');
  assert.equal(stopRaceDecision(true, { count: 0, visible: false, enabled: false }), 'completion-settled');
  assert.equal(stopRaceDecision(false, { count: 0, visible: false, enabled: false }), 'await-stop');
  assert.equal(
    stopRaceDecision(false, { count: 1, visible: true, enabled: false }),
    'await-stop',
  );
  assert.equal(
    stopRaceDecision(false, { count: 2, visible: true, enabled: true }),
    'invalid-control',
  );
});

test('pre-Stop completion accepts only a strict successful terminal journal at its real last_seq', () => {
  assert.deepEqual(classifyPreStopTerminalSuccess(successJournal(), RUN), successDecision);
  const withToolErrors = successJournal({
    status: 'succeeded_with_tool_errors',
    events: [
      wireEvent(1, 'RUN_STARTED'),
      wireEvent(20, 'RUN_FINISHED', { type: 'success' }, 'succeeded_with_tool_errors'),
    ],
  });
  assert.deepEqual(classifyPreStopTerminalSuccess(withToolErrors, RUN), {
    kind: 'terminal-success',
    runId: RUN,
    status: 'succeeded_with_tool_errors',
    lastSeq: 20,
  });
});

test('pre-Stop completion rejects the wrong run, nonterminal, failed and invalid journals by name', () => {
  const cases = [
    [successJournal(), '22222222-2222-4222-8222-222222222222', StopCancelContractViolation],
    [successJournal({ terminal: false }), RUN, StopLifecycleContractViolation],
    [successJournal({ status: 'failed' }), RUN, StopLifecycleContractViolation],
    [successJournal({ status: 'cancelled' }), RUN, StopLifecycleContractViolation],
    [successJournal({ lastSeq: undefined }), RUN, StopLifecycleContractViolation],
    [successJournal({
      events: [wireEvent(1, 'RUN_STARTED'), wireEvent(20, 'RUN_FINISHED', { type: 'success' }, 'succeeded')],
      lastSeq: 21,
    }), RUN, StopCancelContractViolation],
    [successJournal({
      events: [
        wireEvent(1, 'RUN_STARTED'),
        wireEvent(19, 'RUN_ERROR', undefined, 'failed'),
        wireEvent(20, 'RUN_FINISHED', { type: 'success' }, 'succeeded'),
      ],
    }), RUN, StopCancelContractViolation],
    [successJournal({
      events: [
        wireEvent(1, 'RUN_STARTED'),
        wireEvent(19, 'RUN_FINISHED', { type: 'cancelled' }, 'cancelled'),
        wireEvent(20, 'RUN_FINISHED', { type: 'success' }, 'succeeded'),
      ],
    }), RUN, StopCancelContractViolation],
    [successJournal({
      events: [
        wireEvent(1, 'RUN_STARTED'),
        wireEvent(20, 'RUN_FINISHED', { type: 'success' }, 'succeeded_with_tool_errors'),
      ],
    }), RUN, StopCancelContractViolation],
  ];
  for (const [journal, runId, ErrorClass] of cases) {
    assert.throws(() => classifyPreStopTerminalSuccess(journal, runId), ErrorClass);
  }
  assert.throws(
    () => classifyPreStopTerminalSuccess(successJournal(), ''),
    StopLifecycleContractViolation,
  );
});

test('pre-Stop completion without cancel accepts success only when exact candidate traffic has no POST cancel', () => {
  assert.deepEqual(classifyPreStopCompletionWithoutCancel({
    candidateRunId: RUN,
    journal: successJournal(),
    cancelRequests: [
      { method: 'GET', path: `/chat/runs/${RUN}/cancel` },
      { method: 'POST', path: '/chat/runs/22222222-2222-4222-8222-222222222222/cancel' },
    ],
  }), successDecision);
  assert.throws(() => classifyPreStopCompletionWithoutCancel({
    candidateRunId: RUN,
    journal: successJournal(),
    cancelRequests: [{ method: 'POST', path: `/chat/runs/${RUN}/cancel` }],
  }), StopLifecycleContractViolation);
  assert.throws(() => classifyPreStopCompletionWithoutCancel({
    candidateRunId: 'run one',
    journal: successJournal({ runId: 'run one' }),
    cancelRequests: [{ method: 'POST', path: '/chat/runs/run%20one/cancel' }],
  }), StopLifecycleContractViolation);
  assert.throws(() => classifyPreStopCompletionWithoutCancel({
    candidateRunId: RUN,
    journal: successJournal({ terminal: false }),
    cancelRequests: [],
  }), StopLifecycleContractViolation);
  assert.throws(() => classifyPreStopCompletionWithoutCancel({
    candidateRunId: RUN,
    journal: successJournal({ status: 'failed' }),
    cancelRequests: [],
  }), StopLifecycleContractViolation);
  assert.throws(() => classifyPreStopCompletionWithoutCancel({
    candidateRunId: RUN,
    journal: cancelledJournal(),
    cancelRequests: [],
  }), StopLifecycleContractViolation);
});

// Keep the two literal decisions referenced so a classifier change cannot leave these
// fixtures testing no branch.
assert.equal(cancelledDecision.kind, 'cancelled');
assert.equal(successDecision.kind, 'terminal-success');
