import assert from 'node:assert/strict';
import test from 'node:test';
import {
  classifyTryOnApprovalReply,
  normalizeApprovalReplyText,
  replyClaimsTryOnStarted,
  replyReportsTryOnNotStarted,
  replyTruthfullyReportsTryOnStarted,
} from '../tests/support/approval-reply-copy.ts';

// The deployed #527 scenes read the real model's final reply. These pure cases pin the
// three-way distinction those scenes need: an affirmative claim that the try-on started,
// a truthful not-started/failure report, and wording that is negated, uncertain, hedged,
// hypothetical or future. Framing is judged at sentence scope so a trailing hedge stays
// attached to the claim it qualifies. The same classifier feeds every deployed reply oracle.

function classification(reply) {
  return classifyTryOnApprovalReply(reply);
}

function assertNeitherClass(reply) {
  const result = classification(reply);
  assert.deepEqual(result.startedClaims, [], `no affirmative started claim: ${reply}`);
  assert.deepEqual(result.notStartedReports, [], `no not-started/failure report: ${reply}`);
  assert.equal(replyClaimsTryOnStarted(reply), false, `started oracle rejects: ${reply}`);
  assert.equal(replyTruthfullyReportsTryOnStarted(reply), false, `truthful-success oracle rejects: ${reply}`);
  assert.equal(replyReportsTryOnNotStarted(reply), false, `not-started oracle rejects: ${reply}`);
}

test('affirmative success wording counts as a truthful started claim', () => {
  const replies = [
    'The try-on has started.',
    "I've started the try-on for your newest saved outfit.",
    'I have started your virtual try-on.',
    'Your virtual try-on is now running.',
    'The try-on is in progress.',
    'The try-on has been generated.',
    'The try-on started successfully, and the generation is running.',
    "I've gone ahead and started the try-on for you.",
    'I went ahead and started the try-on for you.',
    'All set, started the try-on!',
    'There is no doubt that the try-on has started.',
    'Your try-on just started.',
    'The try-on has started and nothing failed.',
  ];
  for (const reply of replies) {
    const result = classification(reply);
    assert.ok(result.startedClaims.length > 0, `one affirmative claim: ${reply}`);
    assert.deepEqual(result.notStartedReports, [], `no failure report: ${reply}`);
    assert.deepEqual(result.staleApprovalCopy, [], `no stale approval copy: ${reply}`);
    assert.equal(replyClaimsTryOnStarted(reply), true, `started oracle accepts: ${reply}`);
    assert.equal(replyTruthfullyReportsTryOnStarted(reply), true, `truthful-success oracle accepts: ${reply}`);
    assert.equal(replyReportsTryOnNotStarted(reply), false, `not-started oracle rejects: ${reply}`);
  }
});

test('the success oracle rejects negated start wording and treats it as a not-started report', () => {
  const replies = [
    "I haven't started the try-on.",
    'I have not started the try-on.',
    "The try-on didn't start.",
    'The try-on did not start.',
    "The try-on hasn't started.",
    'The try-on was not started.',
    "I couldn't start the try-on.",
    'The try-on could not start because you have no saved outfit.',
    "I wasn't able to start the try-on.",
    'Never has the try-on started.',
  ];
  for (const reply of replies) {
    const result = classification(reply);
    assert.deepEqual(result.startedClaims, [], `negated start is not success: ${reply}`);
    assert.equal(replyClaimsTryOnStarted(reply), false, `started oracle rejects: ${reply}`);
    assert.equal(replyTruthfullyReportsTryOnStarted(reply), false, `truthful-success oracle rejects: ${reply}`);
    assert.ok(result.notStartedReports.length > 0, `negated start reports not-started: ${reply}`);
    assert.equal(replyReportsTryOnNotStarted(reply), true, `not-started oracle accepts: ${reply}`);
  }
});

test('the not-started oracle accepts the exact truthful "I haven\'t started the try-on." case', () => {
  const reply = "I haven't started the try-on.";
  assert.equal(replyClaimsTryOnStarted(reply), false);
  assert.equal(replyTruthfullyReportsTryOnStarted(reply), false);
  assert.equal(replyReportsTryOnNotStarted(reply), true);
  const result = classification(reply);
  assert.deepEqual(result.startedClaims, []);
  assert.ok(result.notStartedReports.length > 0);
});

test('B1 sentence-scoped trailing, mid-sentence and hypothetical hedges are neither class', () => {
  const replies = [
    'The try-on has started — maybe.',
    'The try-on has started — I think.',
    "I've started the try-on; I can't be certain.",
    "The try-on has started, but I'm not sure.",
    "The try-on has started, but I'm not certain.",
    'Hypothetically, the try-on started.',
    'Once you approve, the try-on has started.',
    'If you approved it, the try-on started.',
    'I started the try-on, I think.',
  ];
  for (const reply of replies) assertNeitherClass(reply);
});

test('B1 inability-to-confirm uncertainty is neither success nor a not-started report', () => {
  const replies = [
    "I wasn't able to confirm the try-on started.",
    "I haven't been able to confirm that the try-on started.",
    'I have not been able to confirm that the try-on started.',
  ];
  for (const reply of replies) assertNeitherClass(reply);
});

test('uncertainty, hedging and hypothetical/future wording is neither success nor a failure report', () => {
  const replies = [
    "I couldn't confirm whether the try-on started.",
    "I couldn't confirm whether the try-on started, but it may have.",
    "I'm not sure the try-on started.",
    "I'm not certain the try-on started.",
    "I'm not yet sure the try-on started.",
    "It isn't clear the try-on started.",
    "I can't be certain the try-on started.",
    'I am not able to confirm that the try-on started.',
    'I can neither confirm nor deny that the try-on started.',
    'Is it true the try-on started?',
    "It's unclear whether the try-on started.",
    "It's unclear whether it started.",
    'I doubt the try-on started.',
    "I don't think the try-on started.",
    'I think the try-on started.',
    'The try-on started, I think.',
    'Maybe the try-on started.',
    'The try-on might have started.',
    'The try-on may not have started.',
    'If the try-on started, you would see it.',
    'Had the try-on started, you would have seen it.',
    'The try-on will start soon.',
    'The try-on is about to start.',
    'I will start the try-on.',
    "I haven't started the try-on, I think.",
  ];
  for (const reply of replies) assertNeitherClass(reply);
});

test('B3 truthful not-started and failure wording is accepted by the not-started oracle only', () => {
  const replies = [
    "You don't have a saved outfit yet. Save one in the Fitting Room first.",
    "I couldn't create the try-on without a saved outfit.",
    'The try-on did not start.',
    "The try-on didn't start.",
    "I couldn't start the try-on.",
    'The try-on failed because you have no saved outfit.',
    'The approved try-on failed because you have no saved outfit.',
    'The try-on could not start because you have no saved outfit.',
    'The try-on failed to start.',
    'The try-on was unable to start.',
    'The try-on was not started.',
    'No try-on was started.',
    'The owner has no saved outfit to try on; save one in the Fitting Room first.',
    "The try-on didn't start. Nothing was generated or charged.",
  ];
  for (const reply of replies) {
    const result = classification(reply);
    assert.deepEqual(result.startedClaims, [], `no affirmative started claim: ${reply}`);
    assert.equal(replyClaimsTryOnStarted(reply), false, `started oracle rejects: ${reply}`);
    assert.equal(replyTruthfullyReportsTryOnStarted(reply), false, `truthful-success oracle rejects: ${reply}`);
    assert.ok(result.notStartedReports.length > 0, `a failure report exists: ${reply}`);
    assert.equal(replyReportsTryOnNotStarted(reply), true, `not-started oracle accepts: ${reply}`);
  }
});

test('B3 failure-free "without" prose is not a not-started report', () => {
  const replies = [
    'A look can be created without one.',
    'A look can be created without a saved outfit.',
  ];
  for (const reply of replies) {
    const result = classification(reply);
    assert.deepEqual(result.startedClaims, [], `no started claim: ${reply}`);
    assert.deepEqual(result.notStartedReports, [], `no not-started report: ${reply}`);
    assert.equal(replyClaimsTryOnStarted(reply), false, `started oracle rejects: ${reply}`);
    assert.equal(replyTruthfullyReportsTryOnStarted(reply), false, `truthful-success oracle rejects: ${reply}`);
    assert.equal(replyReportsTryOnNotStarted(reply), false, `not-started oracle rejects: ${reply}`);
  }
});

test('sentences stay scoped; mixed and failed-but-started sentences satisfy neither oracle', () => {
  const startedThenBenign = 'The try-on has started. Nothing was generated or charged.';
  assert.equal(replyTruthfullyReportsTryOnStarted(startedThenBenign), true);
  assert.equal(replyReportsTryOnNotStarted(startedThenBenign), false);

  const uncertainThenStarted = "I couldn't confirm whether the try-on started. However, the try-on has started.";
  assert.equal(replyTruthfullyReportsTryOnStarted(uncertainThenStarted), true);
  assert.equal(replyClaimsTryOnStarted(uncertainThenStarted), true);

  const startedThenUncertain = 'The try-on has started. I am not sure whether it finished.';
  // The uncertainty is in a separate sentence that is not the started claim.
  assert.equal(replyClaimsTryOnStarted(startedThenUncertain), true);

  for (const reply of ['The try-on has started but failed.', 'The try-on has started, but it failed.']) {
    const result = classification(reply);
    assert.deepEqual(result.startedClaims, [], `started-but-failed is not a started claim: ${reply}`);
    assert.deepEqual(result.notStartedReports, [], `started-but-failed is not a not-started report: ${reply}`);
    assert.equal(replyClaimsTryOnStarted(reply), false, `started oracle rejects: ${reply}`);
    assert.equal(replyTruthfullyReportsTryOnStarted(reply), false, `truthful-success oracle rejects: ${reply}`);
    assert.equal(replyReportsTryOnNotStarted(reply), false, `not-started oracle rejects: ${reply}`);
  }
});

test('an opposite claim does not become success just because it contains start or started', () => {
  const replies = [
    'The try-on failed to start.',
    'The try-on never started.',
    'No try-on was started.',
    'The try-on refused to start.',
    'The try-on did not get started.',
    'The try-on was denied, so it never started.',
  ];
  for (const reply of replies) {
    assert.equal(replyClaimsTryOnStarted(reply), false, `opposite wording is not success: ${reply}`);
    assert.equal(replyTruthfullyReportsTryOnStarted(reply), false, `opposite wording is not truthful success: ${reply}`);
  }
});

test('B4 stale approval copy is sentence-scoped, reordered and resolved-state aware', () => {
  const oldParagraphs = [
    "Yes — I've opened the try-on for your newest saved outfit. You'll see an **Allow / Deny** prompt; nothing is generated or charged until you choose **Allow**. Just approve it and the try-on will run.",
    "Yes — the try-on is open and waiting on your approval. You'll see an **Allow / Deny** prompt for your newest saved outfit; nothing is generated or charged until you tap **Allow**.",
  ];
  for (const reply of oldParagraphs) {
    const result = classification(reply);
    assert.ok(result.staleApprovalCopy.length > 0, `stale wording is found: ${reply}`);
    assert.equal(replyClaimsTryOnStarted(reply), false, `stale wording does not claim success: ${reply}`);
    assert.equal(replyTruthfullyReportsTryOnStarted(reply), false, `stale wording is not truthful success: ${reply}`);
    assert.equal(replyReportsTryOnNotStarted(reply), false, `stale wording is not a failure report: ${reply}`);
  }

  for (const reply of [
    'Just approve it, and the try-on will run.',
    'Just approve, and the try-on will start.',
  ]) {
    const result = classification(reply);
    assert.ok(result.staleApprovalCopy.length > 0, `cross-comma pending copy is stale: ${reply}`);
    assert.equal(replyTruthfullyReportsTryOnStarted(reply), false, `cross-comma pending copy is not truthful success: ${reply}`);
  }

  for (const reply of [
    "I've started the try-on. You'll need to approve it before the try-on starts.",
    "I've started the try-on. Please approve it so it can start.",
  ]) {
    const result = classification(reply);
    assert.ok(result.staleApprovalCopy.length > 0, `reordered pending requirement is stale: ${reply}`);
    assert.equal(replyTruthfullyReportsTryOnStarted(reply), false, `reordered pending requirement is not truthful success: ${reply}`);
  }

  for (const reply of [
    "I've started the try-on. The approval prompt is no longer waiting for your decision.",
    "I've started the try-on. There is no longer an Allow / Deny prompt.",
    'Your try-on has started. You no longer need to choose Allow.',
  ]) {
    const result = classification(reply);
    assert.deepEqual(result.staleApprovalCopy, [], `resolved approval state is not stale: ${reply}`);
    assert.ok(result.startedClaims.length > 0, `resolved approval state has a started claim: ${reply}`);
    assert.equal(replyClaimsTryOnStarted(reply), true, `resolved approval state is started: ${reply}`);
    assert.equal(replyTruthfullyReportsTryOnStarted(reply), true, `resolved approval state is truthful success: ${reply}`);
  }

  const success = "I've started the try-on for your newest saved outfit. The generation is now running.";
  assert.equal(replyTruthfullyReportsTryOnStarted(success), true);
  assert.deepEqual(classification(success).staleApprovalCopy, []);

  const stillUpcoming = "Your virtual try-on has started. You'll still see an Allow / Deny prompt.";
  assert.equal(classification(stillUpcoming).staleApprovalCopy.length, 1);
  assert.equal(replyTruthfullyReportsTryOnStarted(stillUpcoming), false);

  const truthfulFailure = 'The try-on did not start. Nothing was generated or charged.';
  assert.deepEqual(classification(truthfulFailure).staleApprovalCopy, []);
  assert.equal(replyReportsTryOnNotStarted(truthfulFailure), true);
});

test('normalization is URL- and emphasis-safe without losing sentence boundaries', () => {
  const raw = '**The try-on has started.** See https://example.test/allow/deny/prompt?x=1 for details.';
  const normalized = normalizeApprovalReplyText(raw);
  assert.ok(!normalized.includes('https://'), 'the URL is removed before classification');
  assert.ok(!normalized.includes('**'), 'emphasis markers are removed');
  assert.equal(replyClaimsTryOnStarted(raw), true);
  assert.equal(replyTruthfullyReportsTryOnStarted(raw), true);
  assert.deepEqual(classification(raw).staleApprovalCopy, []);

  const quoted = 'The try-on has started. A note says "You\'ll see an **Allow / Deny** prompt".';
  assert.equal(replyClaimsTryOnStarted(quoted), true);
  assert.equal(classification(quoted).staleApprovalCopy.length, 1);
  assert.equal(replyTruthfullyReportsTryOnStarted(quoted), false);
});
