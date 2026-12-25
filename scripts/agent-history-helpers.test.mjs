import assert from 'node:assert/strict';
import test from 'node:test';
import {
  historyDescriptorsOf,
  historyReplyText,
} from '../tests/support/agent-history.ts';

const entry = (runId, id, role, extra = {}) => ({
  runId,
  message: { id, role, ...extra },
});

test('historyReplyText concatenates only the root-owned assistant records of the requested run', () => {
  const entries = [
    entry('run-a', 'root-1', 'assistant', { content: 'Root **reply**.' }),
    entry('run-a', 'child-text', 'assistant', {
      content: 'PERSISTED_CHILD_TEXT must not be root output',
      subagentRunId: 'child-run-proof',
    }),
    entry('run-a', 'root-reasoning', 'reasoning', { content: 'not assistant prose' }),
    entry('run-a', 'root-2', 'assistant', { content: 'Second root paragraph.' }),
    entry('run-b', 'other-run', 'assistant', { content: 'Other run text.' }),
  ];
  assert.equal(historyReplyText({ entries }, 'run-a'), 'Root reply. Second root paragraph.');
  assert.equal(historyReplyText({ entries }, 'run-b'), 'Other run text.');
  assert.equal(
    historyReplyText({ entries: [entries[1]] }, 'run-a'),
    '',
    'a child-only assistant record is not a root history reply',
  );
});

test('historyDescriptorsOf returns only root-owned activity descriptors for the requested run', () => {
  const entries = [
    entry('run-a', 'root-image', 'activity', { activityType: 'anywear.image', imageId: 'root-image' }),
    entry('run-a', 'child-image', 'activity', {
      activityType: 'anywear.image',
      imageId: 'child-image',
      subagentRunId: 'child-run-proof',
    }),
    entry('run-a', 'root-text', 'assistant', { content: 'no image' }),
    entry('run-b', 'other-image', 'activity', { activityType: 'anywear.image', imageId: 'other-image' }),
  ];
  const activityOf = ({ message }) => (
    typeof message.imageId === 'string'
      ? { descriptors: [{ imageId: message.imageId }] }
      : undefined
  );
  assert.deepEqual(
    historyDescriptorsOf({ entries }, 'run-a', activityOf).map((descriptor) => descriptor.imageId),
    ['root-image'],
  );
  assert.deepEqual(historyDescriptorsOf({ entries }, 'run-b', activityOf).map((descriptor) => descriptor.imageId), ['other-image']);
});
