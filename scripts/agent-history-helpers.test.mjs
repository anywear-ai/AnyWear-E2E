import assert from 'node:assert/strict';
import test from 'node:test';
import {
  historyDescriptorsOf,
  historyReplyText,
  subagentParentToolCallIdsOf,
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

test('a root task-call record with the real parent-link metadata stays root text, not child attribution', () => {
  const rootMessage = {
    id: 'root-task',
    role: 'assistant',
    content: 'Root reply.',
    toolCalls: [{
      id: 'call-task',
      type: 'function',
      function: { name: 'task', arguments: '{"subagent_type":"wardrobe_scout"}' },
    }],
    metadata: {
      custom: {
        agui: { subagentParentToolCallIds: { 'child-run-proof': 'call-task' } },
      },
    },
  };
  const childMessage = {
    id: 'child-text',
    role: 'assistant',
    content: 'CHILD_SCOPED_CHATTER',
    subagentRunId: 'child-run-proof',
  };
  const entries = [
    { runId: 'run-a', message: rootMessage },
    { runId: 'run-a', message: childMessage },
  ];
  assert.equal(historyReplyText({ entries }, 'run-a'), 'Root reply.');
  assert.equal(rootMessage.subagentRunId, undefined, 'root ownership is the absence of top-level subagentRunId');
  assert.deepEqual(subagentParentToolCallIdsOf(rootMessage), { 'child-run-proof': 'call-task' });
  assert.equal(subagentParentToolCallIdsOf(childMessage), undefined);
  assert.equal(subagentParentToolCallIdsOf({ metadata: { custom: { agui: { subagentParentToolCallIds: { child: '' } } } } })?.['child'], undefined);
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
