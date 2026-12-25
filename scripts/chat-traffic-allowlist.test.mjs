import assert from 'node:assert/strict';
import test from 'node:test';
import { unexpectedChatResponses } from '../tests/support/chat-traffic.ts';

const DRAFT = '711ba985-4062-402e-a497-4e7de7b288ba';
const OTHER = '11111111-2222-4333-8444-555555555555';
const DRAFT_TREE = `/chat/threads/${DRAFT}/tree`;
const chatPost = (threadId = DRAFT) => ({ method: 'POST', path: '/chat', threadId });
const tree = (path = DRAFT_TREE, status = 404) => ({ method: 'GET', path, status });
const okPost = { method: 'POST', path: '/chat', status: 200 };

test('accepts one draft tree 404 for the client-minted thread id of the first POST /chat, with all other responses 2xx', () => {
  const traffic = {
    requests: [chatPost()],
    responses: [tree(), { method: 'GET', path: `/chat/threads/${DRAFT}`, status: 200 }, okPost],
  };
  assert.deepEqual(unexpectedChatResponses(traffic), []);
});

test('still rejects a 404 for a different thread id', () => {
  const traffic = {
    requests: [chatPost()],
    responses: [tree(`/chat/threads/${OTHER}/tree`)],
  };
  assert.deepEqual(unexpectedChatResponses(traffic), traffic.responses);
});

test('still rejects the draft 404 when it is not a GET tree read', () => {
  for (const response of [
    { method: 'POST', path: DRAFT_TREE, status: 404 },
    { method: 'GET', path: `/chat/threads/${DRAFT}/approvals`, status: 404 },
    { method: 'GET', path: DRAFT_TREE, status: 400 },
    { method: 'GET', path: DRAFT_TREE, status: 500 },
  ]) {
    assert.deepEqual(
      unexpectedChatResponses({ requests: [chatPost()], responses: [response] }),
      [response],
      `${response.method} ${response.path} ${response.status}`,
    );
  }
});

test('still rejects every 5xx, including one on the sanctioned draft tree path', () => {
  for (const status of [500, 502, 503]) {
    const response = tree(DRAFT_TREE, status);
    assert.deepEqual(
      unexpectedChatResponses({ requests: [chatPost()], responses: [response] }),
      [response],
    );
  }
});

test('does not allow the draft exception without the first POST /chat thread id or a second time', () => {
  const firstDraft404 = tree();
  const secondDraft404 = tree();
  assert.deepEqual(
    unexpectedChatResponses({ requests: [], responses: [firstDraft404] }),
    [firstDraft404],
    'no recorded first POST /chat means no known draft id',
  );
  assert.deepEqual(
    unexpectedChatResponses({ requests: [{ method: 'POST', path: '/chat' }], responses: [firstDraft404] }),
    [firstDraft404],
    'a missing threadId cannot authorize any thread tree 404',
  );
  assert.deepEqual(
    unexpectedChatResponses({ requests: [chatPost()], responses: [firstDraft404, secondDraft404] }),
    [secondDraft404],
    'only one pre-admission draft tree 404 is sanctioned',
  );
});

test('allows the sanctioned draft 404 before a later 200 read of the same now-persisted tree', () => {
  const draft404 = tree();
  const persisted200 = { method: 'GET', path: DRAFT_TREE, status: 200 };
  const traffic = {
    requests: [chatPost()],
    responses: [draft404, { method: 'GET', path: `/chat/threads/${DRAFT}`, status: 200 }, persisted200],
  };
  assert.deepEqual(unexpectedChatResponses(traffic), []);
});

test('does not allow the draft 404 after an earlier 200 tree read proves that draft is persisted in this traffic', () => {
  const afterPersistence = tree();
  const traffic = {
    requests: [chatPost()],
    responses: [{ method: 'GET', path: DRAFT_TREE, status: 200 }, afterPersistence],
  };
  assert.deepEqual(unexpectedChatResponses(traffic), [afterPersistence]);
});

test('still rejects a second draft 404 even after a 200 tree read between the two 404s', () => {
  const first = tree();
  const second = tree();
  const traffic = {
    requests: [chatPost()],
    responses: [first, { method: 'GET', path: DRAFT_TREE, status: 200 }, second],
  };
  assert.deepEqual(unexpectedChatResponses(traffic), [second]);
});

test('derives the draft id from the first POST /chat body, never from a later turn', () => {
  const later = tree(`/chat/threads/${OTHER}/tree`);
  const traffic = {
    requests: [chatPost(DRAFT), chatPost(OTHER)],
    responses: [later],
  };
  assert.deepEqual(unexpectedChatResponses(traffic), [later]);
});
