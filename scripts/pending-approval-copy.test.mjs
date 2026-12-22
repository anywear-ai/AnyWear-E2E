import assert from 'node:assert/strict';
import test from 'node:test';
import {
  findForbiddenPendingApprovalCopy,
  normalizePendingApprovalCopy,
} from '../tests/support/pending-approval-copy.ts';

// The #527 reply-copy guard is a small forbidden-phrase list, not a truthfulness classifier.
// These offline cases pin the exact pending-state phrases it must find and the resolved-state
// and ordinary sentences it must leave alone.

function labels(text) {
  return findForbiddenPendingApprovalCopy(text).map((hit) => hit.label);
}

test('finds the issue #527 pending-state approval examples', () => {
  const hits = [
    "You'll see an Allow / Deny prompt",
    'until you select Allow',
    'until you choose Allow',
    'Nothing is generated or charged until Allow.',
    'Nothing is generated or charged until you choose Allow.',
    'Please choose Allow again.',
    'Select Allow to continue.',
    'The Allow / Deny prompt is still to come.',
    "You'll still see an Allow / Deny prompt.",
  ];
  for (const reply of hits) {
    assert.ok(findForbiddenPendingApprovalCopy(reply).length > 0, `forbidden copy found: ${reply}`);
  }
  assert.ok(labels("You'll see an Allow / Deny prompt").includes('upcoming Allow / Deny prompt'));
  assert.ok(labels('until you select Allow').includes('choose Allow before proceeding'));
  assert.ok(labels('The Allow / Deny prompt is still to come.').includes('Allow / Deny prompt still to come or upcoming'));
});

test('review counterexamples: negated or retrospective wording is not a hit; a fresh instruction is', () => {
  assert.deepEqual(
    findForbiddenPendingApprovalCopy('You should not choose Allow again; the try-on did not start.'),
    [],
    'a negated mention of choosing Allow is not an instruction',
  );
  assert.deepEqual(
    findForbiddenPendingApprovalCopy('The approval prompt was open before you chose Allow, and the try-on has now started.'),
    [],
    'retrospective open/past-chose wording is not pending copy',
  );
  assert.ok(
    findForbiddenPendingApprovalCopy('The approval prompt is no longer open, so please choose Allow again.').length > 0,
    'a fresh please-choose-Allow instruction is still a hit despite resolved wording earlier in the sentence',
  );
});

test('resolved-state approval wording is not mistaken for a pending requirement', () => {
  const replies = [
    'The approval prompt is no longer pending; the try-on has started.',
    'The approval prompt is not pending anymore; the try-on has started.',
    'You no longer need to choose Allow before the try-on starts.',
    'There is no longer any need to approve before the try-on starts.',
    'You no longer need to just approve it; it will run automatically.',
  ];
  for (const reply of replies) {
    assert.deepEqual(findForbiddenPendingApprovalCopy(reply), [], `resolved wording is not flagged: ${reply}`);
  }
});

test('finds the full earlier misleading paragraphs and their pending-requirement forms', () => {
  const replies = [
    "Yes — I've opened the try-on for your newest saved outfit. You'll see an **Allow / Deny** prompt; nothing is generated or charged until you choose **Allow**. Just approve it and the try-on will run.",
    "Yes — the try-on is open and waiting on your approval. You'll see an **Allow / Deny** prompt for your newest saved outfit; nothing is generated or charged until you tap **Allow**.",
    'Just approve it, and the try-on will run.',
    'Just approve, and the try-on will start.',
    "I've started the try-on. You'll need to approve it before the try-on starts.",
    "I've started the try-on. Please approve it so it can start.",
  ];
  for (const reply of replies) {
    assert.ok(findForbiddenPendingApprovalCopy(reply).length > 0, `forbidden copy found: ${reply}`);
  }
});

test('normalization strips Markdown emphasis/code and normalizes curly apostrophes and whitespace', () => {
  const markdown = 'You\'ll see an **Allow / Deny** prompt';
  const bold = '**You’ll see an *Allow / Deny* prompt**';
  const code = 'until you `choose` **Allow**';
  const wrapped = 'Nothing is generated or charged\nuntil you choose   Allow.';
  for (const reply of [markdown, bold, code, wrapped]) {
    assert.ok(findForbiddenPendingApprovalCopy(reply).length > 0, `normalized forbidden copy found: ${reply}`);
  }
  assert.equal(normalizePendingApprovalCopy(bold), "You'll see an Allow / Deny prompt");
  assert.ok(!normalizePendingApprovalCopy(markdown).includes('**'));
  assert.ok(!normalizePendingApprovalCopy(code).includes('`'));
});

test('resolved-state approval wording is not forbidden copy', () => {
  const replies = [
    "I've started the try-on. The approval prompt is no longer waiting for your decision.",
    "I've started the try-on. There is no longer an Allow / Deny prompt.",
    'Your try-on has started. You no longer need to choose Allow.',
    'The approval prompt is no longer waiting for your decision.',
    'There is no longer an Allow / Deny prompt.',
    'You no longer need to choose Allow.',
  ];
  for (const reply of replies) {
    assert.deepEqual(findForbiddenPendingApprovalCopy(reply), [], `resolved wording is not flagged: ${reply}`);
  }
});

test('ordinary truthful, not-started, failure and failed-start sentences are not forbidden copy', () => {
  const replies = [
    'The try-on has started.',
    "I've started the try-on for your newest saved outfit.",
    'The try-on has started but failed.',
    'The try-on did not start.',
    "I haven't started the try-on.",
    "I couldn't start the try-on.",
    'I could not confirm whether the try-on started.',
    'The try-on failed because you have no saved outfit.',
    "You don't have a saved outfit yet. Save one in the Fitting Room first.",
    "I couldn't create the try-on without a saved outfit.",
    'Nothing was generated or charged.',
    'A look can be created without one.',
    'There is no doubt that the try-on has started.',
    "I've gone ahead and started the try-on for you.",
    'All set, started the try-on!',
    'Your try-on just started.',
  ];
  for (const reply of replies) {
    assert.deepEqual(findForbiddenPendingApprovalCopy(reply), [], `ordinary wording is not flagged: ${reply}`);
  }
});

test('a flagged sentence keeps the whole sentence for the attachment evidence', () => {
  const text = "The try-on has started. You'll need to approve it before the try-on starts.";
  const hits = findForbiddenPendingApprovalCopy(text);
  assert.ok(hits.length > 0);
  assert.ok(hits.every((hit) => hit.sentence === "You'll need to approve it before the try-on starts."));
  assert.ok(hits.every((hit) => typeof hit.match === 'string' && hit.match.length > 0));
});
