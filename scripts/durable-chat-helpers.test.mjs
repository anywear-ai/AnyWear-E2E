import assert from 'node:assert/strict';
import test from 'node:test';
import {
  parseActionView,
  parseAgentCapabilities,
  parseDeleteThreadAnswer,
  parseReplyStream,
  parseThreadSummary,
} from '../tests/support/agent-chat.ts';

// #554: the clean-room Option S chat helpers are structural readers of the published
// HTTP/SSE contract. These offline cases pin the exact capability object, the reply
// stream vocabulary (snapshot/update/done with no event id or replay sentinel), the
// published ActionView shape and the deletion receipt. They read no deployed system and
// never stand in for a deployed run.

const CAPABILITY_BODY = {
  chat_protocol: 'durable-messages-v1',
  min_client_version: 26,
  durable_messages: { version: 1, min_client_version: 26 },
  conversations: { version: 1, enabled: true },
  try_on_selection: { version: 1, min_client_version: 26 },
  image_input: {
    available: true,
    types: ['image/jpeg', 'image/png', 'image/webp'],
    max_bytes: 10_485_760,
    min_side_px: 64,
    max_side_px: 8192,
    max_pixels: 50_000_000,
    max_images_per_message: 4,
    vision_model_configured: true,
  },
  image_output: { max_images_per_message: 4 },
};

const MESSAGE = {
  message_id: '11111111-1111-4111-8111-111111111111',
  parent_id: null,
  role: 'assistant',
  status: 'complete',
  parts: [{ type: 'text', text: 'A short reply.' }],
  version: 2,
  reply_id: '22222222-2222-4222-8222-222222222222',
  created_at: '2026-12-26T00:00:00.000Z',
  terminal_at: '2026-12-26T00:00:01.000Z',
  error_code: null,
};

const REPLY = {
  reply_id: MESSAGE.reply_id,
  conversation_id: '33333333-3333-4333-8333-333333333333',
  message: MESSAGE,
};

test('parses the exact Option S capability JSON and every retained gate', () => {
  const capabilities = parseAgentCapabilities(CAPABILITY_BODY, 'fixture');
  assert.equal(capabilities.chatProtocol, 'durable-messages-v1');
  assert.equal(capabilities.minClientVersion, 26);
  assert.deepEqual(capabilities.durableMessages, { version: 1, minClientVersion: 26 });
  assert.deepEqual(capabilities.conversations, { version: 1, enabled: true });
  assert.deepEqual(capabilities.tryOnSelection, { version: 1, minClientVersion: 26 });
  assert.equal(capabilities.imageInput.maxImagesPerMessage, 4);
  assert.equal(capabilities.imageInput.visionModelConfigured, true);
  assert.equal(capabilities.imageOutput.maxImagesPerMessage, 4);
});

test('rejects a retired native_thread_tree or any extra/removed capability member', () => {
  assert.throws(
    () => parseAgentCapabilities({ ...CAPABILITY_BODY, native_thread_tree: { version: 1, min_client_version: 25 } }, 'fixture'),
    /exactly the contracted/,
  );
  const missingGate = { ...CAPABILITY_BODY };
  delete missingGate.durable_messages;
  assert.throws(() => parseAgentCapabilities(missingGate, 'fixture'), /exactly the contracted/);
  assert.throws(
    () => parseAgentCapabilities({ ...CAPABILITY_BODY, chat_protocol: 'ag-ui' }, 'fixture'),
    /chat_protocol/,
  );
});

test('a reply stream is snapshot/update/done full ReplyViews, with no event id or [DONE]', () => {
  const body = [
    'event: snapshot',
    `data: ${JSON.stringify(REPLY)}`,
    '',
    ': keepalive',
    '',
    'event: update',
    `data: ${JSON.stringify({ ...REPLY, message: { ...MESSAGE, version: 3 } })}`,
    '',
    'event: done',
    `data: ${JSON.stringify({ ...REPLY, message: { ...MESSAGE, version: 4 } })}`,
    '',
  ].join('\n');
  const stream = parseReplyStream(body, 'fixture');
  assert.deepEqual(stream.events.map((entry) => entry.event), ['snapshot', 'update', 'done']);
  assert.deepEqual(stream.events.map((entry) => entry.view.message.version), [2, 3, 4]);
  assert.equal(stream.events[2].view.terminal, true);
  assert.deepEqual(stream.comments, ['keepalive']);
});

test('a reply stream rejects a retired event id, [DONE] sentinel or unknown event name', () => {
  assert.throws(
    () => parseReplyStream(`id: 7\nevent: snapshot\ndata: ${JSON.stringify(REPLY)}\n\n`, 'fixture'),
    /retired SSE field "id"/,
  );
  assert.throws(() => parseReplyStream('event: done\ndata: [DONE]\n\n', 'fixture'), /retired \[DONE\]/);
  assert.throws(
    () => parseReplyStream(`event: delta\ndata: ${JSON.stringify(REPLY)}\n\n`, 'fixture'),
    /not snapshot\/update\/done/,
  );
});

test('ActionView accepts only the published action statuses, kinds, gate sequence and shapes', () => {
  const action = {
    action_id: '44444444-4444-4444-8444-444444444444',
    approval_id: '55555555-5555-4555-8555-555555555555',
    kind: 'vto.start',
    status: 'proposed',
    gate_seq: 2,
    selection: { mode: 'outfit', outfit_id: '66666666-6666-4666-8666-666666666666', outfit_name: 'Weekend' },
    credit_cost: 1,
    created_at: '2026-12-26T00:00:00.000Z',
    expires_at: '2026-12-27T00:00:00.000Z',
    decided_at: null,
    terminal_at: null,
    receipt: null,
    refund: null,
    error_code: null,
  };
  const parsed = parseActionView(action, 'fixture');
  assert.equal(parsed.status, 'proposed');
  assert.equal(parsed.gate_seq, 2);
  assert.equal(parsed.credit_cost, 1);
  assert.throws(() => parseActionView({ ...action, status: 'revising' }, 'fixture'), /not published/);
  assert.throws(() => parseActionView({ ...action, kind: 'outfit.delete' }, 'fixture'), /not published/);
  assert.throws(() => parseActionView({ ...action, gate_seq: 0 }, 'fixture'), /gate_seq/);
  assert.throws(() => parseActionView({ ...action, refund: { amount: -1, refunded_at: 'x' } }, 'fixture'), /refund.amount/);
});

test('ThreadSummary and the deletion receipt read their exact published shapes', () => {
  const thread = parseThreadSummary({
    thread_id: '33333333-3333-4333-8333-333333333333',
    title: 'A conversation',
    title_source: 'auto',
    title_version: 1,
    created_at: '2026-12-26T00:00:00.000Z',
    last_activity_at: '2026-12-26T00:00:00.000Z',
    default_head_id: MESSAGE.message_id,
    latest_reply: {
      reply_id: REPLY.reply_id,
      assistant_message_id: MESSAGE.message_id,
      status: 'complete',
      terminal: true,
    },
  }, 'fixture');
  assert.equal(thread.latest_reply?.status, 'complete');
  assert.equal(thread.latest_reply?.terminal, true);

  const deletion = parseDeleteThreadAnswer({
    thread_id: thread.thread_id,
    deleted: true,
    deleted_at: '2026-12-26T00:00:02.000Z',
    outcome: 'deleted',
    cleanup: { state: 'pending_cleanup', retryable: false, next_retry_at: '2026-12-26T00:00:03.000Z' },
  }, 'fixture');
  assert.equal(deletion.outcome, 'deleted');
  assert.equal(deletion.cleanup.state, 'pending_cleanup');
  assert.throws(() => parseDeleteThreadAnswer({
    ...deletion,
    cleanup: { state: 'waiting_retention', retryable: false, next_retry_at: null },
  }, 'fixture'), /cleanup.state/);
});
