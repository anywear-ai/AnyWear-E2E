import assert from 'node:assert/strict';
import test from 'node:test';
import {
  completedEditTranscriptRevision,
  successfulRetryTranscriptRevision,
} from '../tests/support/transcript-revision.ts';

// #528 "Revision bump rules": an ordinary/Edit admission bumps once in the transaction that
// changes canonical transcript rows, and the visible committed root step becoming canonical
// on that run bumps again. The Beta gate observed settled 4 -> 6 for the completed Edit.
test('a completed Edit adds the admission bump and the terminal canonicalisation bump', () => {
  assert.equal(completedEditTranscriptRevision('4'), 6);
  assert.equal(completedEditTranscriptRevision('9'), 11);
});

test('a successful Retry activation adds exactly one bump', () => {
  assert.equal(successfulRetryTranscriptRevision('4'), 5);
  assert.equal(successfulRetryTranscriptRevision('9'), 10);
});

test('the helpers reject a token that is not a canonical decimal revision', () => {
  assert.throws(() => completedEditTranscriptRevision('04'), RangeError);
  assert.throws(() => successfulRetryTranscriptRevision(' 1'), RangeError);
  assert.throws(() => completedEditTranscriptRevision('1.5'), RangeError);
});
