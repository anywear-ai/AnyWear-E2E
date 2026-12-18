import assert from 'node:assert/strict';
import test from 'node:test';
import { committedReplyShowsExpectedText } from '../tests/support/committed-reply-visibility.ts';

// The positive #508 I+B committed-prefix visibility proof: the committed root reply must
// actually be visible and carry the expected root-scoped text. Whole-body innerText is not
// an oracle for this proof (an inline image caption or task label between root text parts
// splits the text there), so the evidence text is the root-scoped `.aui-md` extraction.

test('a visible committed root reply with matching root-scoped text passes', () => {
  assert.equal(committedReplyShowsExpectedText({
    text: 'First root text part. Second root text part.',
    rootVisible: true,
    rootTextVisible: true,
  }, 'First root text part. Second root text part.'), true);
});

test('a missing committed reply cannot pass the positive visibility proof', () => {
  assert.equal(committedReplyShowsExpectedText(undefined, 'Expected reply.'), false);
});

test('a present but hidden committed reply cannot pass the positive visibility proof', () => {
  const text = 'Expected reply.';
  assert.equal(committedReplyShowsExpectedText({
    text,
    rootVisible: false,
    rootTextVisible: true,
  }, text), false);
  assert.equal(committedReplyShowsExpectedText({
    text,
    rootVisible: true,
    rootTextVisible: false,
  }, text), false);
  assert.equal(committedReplyShowsExpectedText({
    text,
    rootVisible: false,
    rootTextVisible: false,
  }, text), false);
});

test('an inline caption or task label splitting whole-body text does not fail the root-scoped proof', () => {
  const expected = 'First root text part. Second root text part.';
  const caption = 'Prada Argyle Short-Sleeve Knit Sweater';
  const bodyText = `First root text part. ${caption} Second root text part.`;
  // The whole-body text cannot contain the root-text-only string contiguously; using that
  // as the positive proof would false-fail a correctly visible reply.
  assert.equal(bodyText.includes(expected), false);
  assert.equal(committedReplyShowsExpectedText({
    text: bodyText,
    rootVisible: true,
    rootTextVisible: true,
  }, expected), false);
  // The root-scoped `.aui-md` extraction excludes the inline caption and stays contiguous.
  assert.equal(committedReplyShowsExpectedText({
    text: expected,
    rootVisible: true,
    rootTextVisible: true,
  }, expected), true);
});
