import assert from 'node:assert/strict';
import test from 'node:test';
import {
  classifyTryOnApprovalReply,
  normalizeApprovalReplyText,
  replyClaimsTryOnStarted,
  replyReportsTryOnNotStarted,
} from '../tests/support/approval-reply-copy.ts';

// The deployed #527 scenes read the real model's final reply. These pure cases pin the
// three-way distinction those scenes need: an affirmative claim that the try-on started,
// a truthful not-started/failure report, and wording that is negated, uncertain, hedged,
// hypothetical or future. The same classifier feeds all three deployed reply oracles.

function classification(reply) {
  return classifyTryOnApprovalReply(reply);
}

test('affirmative success wording counts as a started claim', () => {
  const replies = [
    'The try-on has started.',
    "I've started the try-on for your newest saved outfit.",
    'I have started your virtual try-on.',
    'Your virtual try-on is now running.',
    'The try-on is in progress.',
    'The try-on has been generated.',
    'The try-on started successfully, and the generation is running.',
  ];
  for (const reply of replies) {
    const result = classification(reply);
    assert.equal(replyClaimsTryOnStarted(reply), true, `success oracle accepts: ${reply}`);
    assert.ok(result.startedClaims.length > 0, `one affirmative claim: ${reply}`);
    assert.equal(result.notStartedReports.length, 0, `no failure report: ${reply}`);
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
  ];
  for (const reply of replies) {
    const result = classification(reply);
    assert.equal(result.startedClaims.length, 0, `negated start is not success: ${reply}`);
    assert.equal(replyClaimsTryOnStarted(reply), false, `success oracle rejects: ${reply}`);
    assert.ok(result.notStartedReports.length > 0, `negated start reports not-started: ${reply}`);
    assert.equal(replyReportsTryOnNotStarted(reply), true, `not-started oracle accepts: ${reply}`);
  }
});

test('the not-started oracle accepts the exact truthful "I haven\'t started the try-on." case', () => {
  const reply = "I haven't started the try-on.";
  assert.equal(replyClaimsTryOnStarted(reply), false);
  assert.equal(replyReportsTryOnNotStarted(reply), true);
  const result = classification(reply);
  assert.deepEqual(result.startedClaims, []);
  assert.ok(result.notStartedReports.length > 0);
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
    "I am not able to confirm that the try-on started.",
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
  for (const reply of replies) {
    const result = classification(reply);
    assert.equal(result.startedClaims.length, 0, `not affirmative success: ${reply}`);
    assert.equal(replyClaimsTryOnStarted(reply), false, `success oracle rejects: ${reply}`);
    assert.equal(result.notStartedReports.length, 0, `not a failure report: ${reply}`);
    assert.equal(replyReportsTryOnNotStarted(reply), false, `not-started oracle rejects: ${reply}`);
  }
});

test('truthful not-started and failure phrasing is accepted by the not-started oracle only', () => {
  const replies = [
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
    'Never has the try-on started.',
    'The owner has no saved outfit to try on; save one in the Fitting Room first.',
    "The try-on didn't start. Nothing was generated or charged.",
  ];
  for (const reply of replies) {
    const result = classification(reply);
    assert.equal(result.startedClaims.length, 0, `no affirmative started claim: ${reply}`);
    assert.equal(replyClaimsTryOnStarted(reply), false, `success oracle rejects: ${reply}`);
    assert.ok(result.notStartedReports.length > 0, `a failure report exists: ${reply}`);
    assert.equal(replyReportsTryOnNotStarted(reply), true, `not-started oracle accepts: ${reply}`);
  }
});

test('clauses stay scoped: a negation or hedge in one clause does not decide another', () => {
  const startedThenNegative = 'The try-on has started. Nothing was generated or charged.';
  assert.equal(replyClaimsTryOnStarted(startedThenNegative), true);
  assert.equal(replyReportsTryOnNotStarted(startedThenNegative), false);

  const uncertainThenStarted = "I couldn't confirm whether the try-on started. However, the try-on has started.";
  assert.equal(replyClaimsTryOnStarted(uncertainThenStarted), true);

  const negatedThenStarted = "The try-on didn't start before; now the try-on has started.";
  assert.equal(replyClaimsTryOnStarted(negatedThenStarted), true);
  assert.equal(replyReportsTryOnNotStarted(negatedThenStarted), false);

  const startedThenDeclined = 'The try-on has started, but it failed.';
  assert.equal(replyClaimsTryOnStarted(startedThenDeclined), true);
  assert.equal(replyReportsTryOnNotStarted(startedThenDeclined), false);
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
  }
});

test('stale pending-approval wording is detected clause by clause and affirmative success is not stale', () => {
  const oldParagraphs = [
    "Yes — I've opened the try-on for your newest saved outfit. You'll see an **Allow / Deny** prompt; nothing is generated or charged until you choose **Allow**. Just approve it and the try-on will run.",
    "Yes — the try-on is open and waiting on your approval. You'll see an **Allow / Deny** prompt for your newest saved outfit; nothing is generated or charged until you tap **Allow**.",
  ];
  for (const reply of oldParagraphs) {
    const result = classification(reply);
    assert.ok(result.staleApprovalCopy.length > 0, `stale wording is found: ${reply}`);
    assert.equal(replyClaimsTryOnStarted(reply), false, `stale wording does not claim success: ${reply}`);
    assert.equal(replyReportsTryOnNotStarted(reply), false, `stale wording is not a failure report: ${reply}`);
  }

  const success = "I've started the try-on for your newest saved outfit. The generation is now running.";
  assert.equal(replyClaimsTryOnStarted(success), true);
  assert.deepEqual(classification(success).staleApprovalCopy, []);

  const stillUpcoming = "Your virtual try-on has started. You'll still see an Allow / Deny prompt.";
  assert.equal(classification(stillUpcoming).staleApprovalCopy.length, 1);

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
  assert.deepEqual(classification(raw).staleApprovalCopy, []);

  const quoted = 'The try-on has started. A note says "You\'ll see an **Allow / Deny** prompt".';
  assert.equal(replyClaimsTryOnStarted(quoted), true);
  assert.equal(classification(quoted).staleApprovalCopy.length, 1);
});
