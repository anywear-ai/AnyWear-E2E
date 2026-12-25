import assert from 'node:assert/strict';
import test from 'node:test';
import { nativeTreeAdmissionOf } from '../tests/support/agent-chat.ts';

const body = (messages) => ({
  threadId: '11111111-2222-4333-8444-555555555555',
  runId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
  forwardedProps: { turnId: 'turn-id' },
  messages,
});

const message = (id, role, content) => ({ id, role, content });

test('stored reasoning records stay in the raw wire path but are excluded from the node path', () => {
  const admission = nativeTreeAdmissionOf(body([
    message('u1', 'user', 'first prompt'),
    message('r1', 'reasoning', 'first stored reasoning'),
    message('a1', 'assistant', 'first reply'),
    message('u2', 'user', 'second prompt'),
    message('r2', 'reasoning', 'second stored reasoning'),
    message('a2', 'assistant', 'second reply'),
    message('u3', 'user', 'new third prompt'),
  ]));
  assert.deepEqual(admission.wireMessages.map((entry) => entry.role), [
    'user', 'reasoning', 'assistant', 'user', 'reasoning', 'assistant', 'user',
  ]);
  assert.deepEqual(admission.nodeMessages.map((entry) => entry.role), [
    'user', 'assistant', 'user', 'assistant', 'user',
  ]);
  assert.deepEqual(admission.nodeMessages.map((entry) => entry.id), ['u1', 'a1', 'u2', 'a2', 'u3']);
  assert.equal(admission.nodeMessages.at(-1)?.id, 'u3', 'the new user id is the last node message');
  assert.deepEqual(admission.trailingUserTexts, ['new third prompt']);
  assert.deepEqual(admission.messageTexts, [
    'first prompt', 'first reply', 'second prompt', 'second reply', 'new third prompt',
  ]);
  assert.equal(admission.turnId, 'turn-id');
  assert.equal(admission.retiredFieldPresent, false);
});

test('a Reload path ending at its stored parent user reports that trailing prompt, not a new user', () => {
  const admission = nativeTreeAdmissionOf(body([
    message('u1', 'user', 'old parent prompt'),
    message('r1', 'reasoning', 'parent reasoning'),
    message('a1', 'assistant', 'parent reply'),
    message('u2', 'user', 'stored parent user prompt'),
  ]));
  assert.deepEqual(admission.wireMessages.map((entry) => entry.role), ['user', 'reasoning', 'assistant', 'user']);
  assert.deepEqual(admission.nodeMessages.map((entry) => entry.role), ['user', 'assistant', 'user']);
  assert.deepEqual(admission.nodeMessages.map((entry) => entry.id), ['u1', 'a1', 'u2']);
  assert.deepEqual(admission.trailingUserTexts, ['stored parent user prompt']);
  assert.deepEqual(admission.messageTexts, ['old parent prompt', 'parent reply', 'stored parent user prompt']);
});

test('other non-node records are ignored while the plain user/assistant path stays unchanged', () => {
  const plain = nativeTreeAdmissionOf(body([
    message('u1', 'user', 'plain prompt'),
    message('a1', 'assistant', 'plain reply'),
    message('u2', 'user', 'plain new prompt'),
  ]));
  assert.deepEqual(plain.nodeMessages.map((entry) => entry.role), ['user', 'assistant', 'user']);
  assert.deepEqual(plain.nodeMessages.map((entry) => entry.id), ['u1', 'a1', 'u2']);
  assert.deepEqual(plain.trailingUserTexts, ['plain new prompt']);

  const withUnknown = nativeTreeAdmissionOf(body([
    message('u1', 'user', 'prompt'),
    message('x1', 'activity', 'not a node'),
    message('r1', 'reasoning', 'also not a node'),
    message('a1', 'assistant', 'reply'),
  ]));
  assert.deepEqual(withUnknown.nodeMessages.map((entry) => entry.role), ['user', 'assistant']);
  assert.deepEqual(withUnknown.nodeMessages.map((entry) => entry.id), ['u1', 'a1']);
  assert.deepEqual(withUnknown.messageTexts, ['prompt', 'reply']);
});
