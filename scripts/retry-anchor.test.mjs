import assert from 'node:assert/strict';
import test from 'node:test';
import { newestRootVisibleReplyWireId } from '../tests/support/retry-anchor.ts';

// The Client's `foldJournalMessages` accepts any non-empty delta (no trim), and the snapshot
// fold picks the final text-bearing root assistant row's id. A trailing whitespace-only root
// text block must therefore be the Retry anchor, not an earlier visible answer row.
test('a trailing whitespace-only root text block is the Retry wire anchor', () => {
  assert.equal(newestRootVisibleReplyWireId([
    { type: 'TEXT_MESSAGE_CONTENT', payload: { messageId: 'visible:0', delta: 'The answer' } },
    { type: 'TEXT_MESSAGE_CONTENT', payload: { messageId: 'trail:0', delta: '\n' } },
  ]), 'trail:0');
});

test('a child-scoped text block never replaces the root reply wire anchor', () => {
  assert.equal(newestRootVisibleReplyWireId([
    { type: 'TEXT_MESSAGE_CONTENT', payload: { messageId: 'visible:0', delta: 'The answer' } },
    {
      type: 'TEXT_MESSAGE_CONTENT',
      payload: { messageId: 'child:0', delta: '\n', subagentRunId: 'child-run' },
    },
  ]), 'visible:0');
});
