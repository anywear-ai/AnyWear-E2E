import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CHAT_ACTION_KEY_LENGTH,
  CHAT_CLIENT_FLOOR,
  actionPartsOf,
  actionStateOf,
  actionStatePartsOf,
  adoptAgentClientVersionFloorForOfflineTest,
  chatActionConfirmationKey,
  committedActionPartForMessage,
  currentOpenAction,
  isChatActionConfirmationKey,
  legacyActionPartsOf,
  openActionEntries,
  parseActionPart,
  parseActionStatePart,
  parseAdmissionReceipt,
  parseAgentCapabilities,
  parseDeleteThreadAnswer,
  parseMessageView,
  parseReplyStream,
  parseReplyView,
  parseThreadSummary,
  parseVtoAccepted,
  parseWardrobeAddView,
  waitForActionPart,
} from '../tests/support/agent-chat.ts';

// #554 revised no-Service-DDL: the v8 chat helpers are structural readers of the
// published Agent-owned-card contract (ADR-0058). These offline cases pin the exact
// capability v2 object, the removed reply identities, the bare-MessageView SSE
// stream, the immutable v1 action part and chat-local action_state, the inert v7
// legacy part, the deterministic stable key and the derived current card. They read
// no deployed system and never stand in for a deployed run.

const CAPABILITY_BODY = {
  chat_protocol: 'durable-messages-v2',
  min_client_version: 27,
  durable_messages: { version: 2, min_client_version: 27 },
  conversations: { version: 2, enabled: true },
  try_on_selection: { version: 2, min_client_version: 27 },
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
  message_id: '22222222-2222-4222-8222-222222222222',
  parent_id: null,
  role: 'assistant',
  status: 'complete',
  parts: [{ type: 'text', text: 'A short reply.' }],
  version: 2,
  created_at: '2026-12-26T00:00:00.000Z',
  terminal_at: '2026-12-26T00:00:01.000Z',
  error_code: null,
};

const REPLY = {
  conversation_id: '11111111-1111-4111-8111-111111111111',
  message: MESSAGE,
};

const ACTION_ID = '33333333-3333-4333-8333-333333333333';
const OUTFIT_ID = '44444444-4444-4444-8444-444444444444';
const GARMENT_ID = '55555555-5555-4555-8555-555555555555';
const SOURCE_IMAGE_ID = '66666666-6666-4666-8666-666666666666';
const EFFECT_ID = '77777777-7777-4777-8777-777777777777';

const VTO_ACTION = {
  type: 'action',
  version: 1,
  action_id: ACTION_ID,
  kind: 'vto.start',
  request: { outfit_id: OUTFIT_ID },
  selection: { mode: 'outfit', outfit_id: OUTFIT_ID, outfit_name: 'Weekend' },
  credit_cost: 1,
  created_at: '2026-12-26T00:00:00.000Z',
};

const WARDROBE_ACTION = {
  type: 'action',
  version: 1,
  action_id: ACTION_ID,
  kind: 'wardrobe.add_item',
  request: { source_image_id: SOURCE_IMAGE_ID },
  selection: { source_image_id: SOURCE_IMAGE_ID, content_type: 'image/jpeg', byte_size: 12345 },
  credit_cost: 0,
  created_at: '2026-12-26T00:00:00.000Z',
};

const DECLINED_STATE = {
  type: 'action_state',
  version: 1,
  action_id: ACTION_ID,
  state: 'declined',
  effect_id: null,
};

const SUBMITTED_STATE = {
  type: 'action_state',
  version: 1,
  action_id: ACTION_ID,
  state: 'submitted',
  effect_id: EFFECT_ID,
};

test('parses the exact protocol-v2 capability JSON and rejects the v1 capability object', () => {
  const capabilities = parseAgentCapabilities(CAPABILITY_BODY, 'fixture');
  assert.equal(capabilities.chatProtocol, 'durable-messages-v2');
  assert.equal(capabilities.minClientVersion, CHAT_CLIENT_FLOOR);
  assert.equal(CHAT_CLIENT_FLOOR, 27);
  assert.deepEqual(capabilities.durableMessages, { version: 2, minClientVersion: 27 });
  assert.deepEqual(capabilities.conversations, { version: 2, enabled: true });
  assert.deepEqual(capabilities.tryOnSelection, { version: 2, minClientVersion: 27 });
  assert.equal(capabilities.imageInput.maxImagesPerMessage, 4);
  assert.equal(capabilities.imageInput.visionModelConfigured, true);
  assert.equal(capabilities.imageOutput.maxImagesPerMessage, 4);
});

test('rejects the old v1 capability object, a wrong floor, a disabled conversation member and extra keys', () => {
  const v1 = {
    ...CAPABILITY_BODY,
    chat_protocol: 'durable-messages-v1',
    min_client_version: 26,
    durable_messages: { version: 1, min_client_version: 26 },
    conversations: { version: 1, enabled: true },
    try_on_selection: { version: 1, min_client_version: 26 },
  };
  assert.throws(() => parseAgentCapabilities(v1, 'fixture'), /chat_protocol/);
  assert.throws(
    () => parseAgentCapabilities({ ...CAPABILITY_BODY, durable_messages: { version: 1, min_client_version: 27 } }, 'fixture'),
    /durable_messages/,
  );
  assert.throws(
    () => parseAgentCapabilities({ ...CAPABILITY_BODY, conversations: { version: 2, enabled: false } }, 'fixture'),
    /conversations/,
  );
  assert.throws(
    () => parseAgentCapabilities({ ...CAPABILITY_BODY, try_on_selection: { version: 1, min_client_version: 27 } }, 'fixture'),
    /try_on_selection/,
  );
  assert.throws(
    () => parseAgentCapabilities({ ...CAPABILITY_BODY, min_client_version: 26 }, 'fixture'),
    /min_client_version/,
  );
  assert.throws(
    () => parseAgentCapabilities({ ...CAPABILITY_BODY, native_thread_tree: { version: 1, min_client_version: 25 } }, 'fixture'),
    /exactly the contracted/,
  );
  const missingGate = { ...CAPABILITY_BODY };
  delete missingGate.durable_messages;
  assert.throws(() => parseAgentCapabilities(missingGate, 'fixture'), /exactly the contracted/);
});

test('v8 MessageView, ReplyView, AdmissionReceipt and ThreadSummary carry no duplicate reply_id', () => {
  const message = parseMessageView(MESSAGE, 'fixture');
  assert.equal('reply_id' in message, false);
  assert.throws(() => parseMessageView({ ...MESSAGE, reply_id: MESSAGE.message_id }, 'fixture'), /removed reply_id/);

  const reply = parseReplyView(REPLY, 'fixture');
  assert.equal(reply.message.message_id, MESSAGE.message_id);
  assert.deepEqual(Object.keys(reply).sort(), ['conversation_id', 'message']);
  assert.throws(
    () => parseReplyView({ ...REPLY, reply_id: MESSAGE.message_id }, 'fixture'),
    /exactly \{conversation_id,message\}/,
  );

  const receipt = parseAdmissionReceipt({
    conversation_id: REPLY.conversation_id,
    user_message_id: null,
    assistant_message_id: MESSAGE.message_id,
    duplicate: true,
  }, 'fixture');
  assert.equal(receipt.duplicate, true);
  assert.equal('reply_id' in receipt, false);
  assert.throws(() => parseAdmissionReceipt({
    conversation_id: REPLY.conversation_id,
    user_message_id: null,
    reply_id: MESSAGE.message_id,
    assistant_message_id: MESSAGE.message_id,
    duplicate: false,
  }, 'fixture'), /removed reply_id/);

  const thread = parseThreadSummary({
    thread_id: REPLY.conversation_id,
    title: 'A conversation',
    title_source: 'auto',
    title_version: 1,
    created_at: '2026-12-26T00:00:00.000Z',
    last_activity_at: '2026-12-26T00:00:00.000Z',
    default_head_id: MESSAGE.message_id,
    latest_reply: {
      assistant_message_id: MESSAGE.message_id,
      status: 'complete',
      terminal: true,
    },
  }, 'fixture');
  assert.equal(thread.latest_reply?.status, 'complete');
  assert.equal(thread.latest_reply?.terminal, true);
  assert.equal('reply_id' in thread.latest_reply, false);
  assert.throws(() => parseThreadSummary({
    thread_id: REPLY.conversation_id,
    title: null,
    title_source: null,
    title_version: 1,
    created_at: '2026-12-26T00:00:00.000Z',
    last_activity_at: '2026-12-26T00:00:00.000Z',
    default_head_id: MESSAGE.message_id,
    latest_reply: {
      reply_id: MESSAGE.message_id,
      assistant_message_id: MESSAGE.message_id,
      status: 'complete',
      terminal: true,
    },
  }, 'fixture'), /removed reply_id/);
});

test('SSE snapshot/update/done data is a bare MessageView, with no reply_id wrapper, event id or [DONE]', () => {
  const body = [
    'event: snapshot',
    `data: ${JSON.stringify(MESSAGE)}`,
    '',
    ': keepalive',
    '',
    'event: update',
    `data: ${JSON.stringify({ ...MESSAGE, version: 3 })}`,
    '',
    'event: done',
    `data: ${JSON.stringify({ ...MESSAGE, version: 4 })}`,
    '',
  ].join('\n');
  const stream = parseReplyStream(body, 'fixture');
  assert.deepEqual(stream.events.map((entry) => entry.event), ['snapshot', 'update', 'done']);
  assert.deepEqual(stream.events.map((entry) => entry.view.version), [2, 3, 4]);
  assert.equal(stream.events[2].view.status, 'complete');
  assert.equal('message' in stream.events[2].view, false, 'the v8 SSE data is the MessageView itself, not ReplyView');
  assert.deepEqual(stream.comments, ['keepalive']);

  assert.throws(
    () => parseReplyStream(`event: snapshot\ndata: ${JSON.stringify(REPLY)}\n\n`, 'fixture'),
    /message\.role|removed reply_id/,
    'the old ReplyView wrapper is no longer an accepted SSE payload',
  );
  assert.throws(() => parseReplyStream('id: 7\nevent: snapshot\ndata: {}\n\n', 'fixture'), /retired SSE field "id"/);
  assert.throws(() => parseReplyStream('event: done\ndata: [DONE]\n\n', 'fixture'), /retired \[DONE\]/);
  assert.throws(
    () => parseReplyStream(`event: delta\ndata: ${JSON.stringify(MESSAGE)}\n\n`, 'fixture'),
    /not snapshot\/update\/done/,
  );
});

test('v1 action parts are exact immutable Agent cards with no approval_id or expiry', () => {
  const outfit = parseActionPart(VTO_ACTION, 'fixture');
  assert.equal(outfit.kind, 'vto.start');
  assert.deepEqual(outfit.request, { outfit_id: OUTFIT_ID });
  assert.deepEqual(outfit.selection, { mode: 'outfit', outfit_id: OUTFIT_ID, outfit_name: 'Weekend' });
  assert.equal(outfit.credit_cost, 1);

  const items = parseActionPart({
    ...VTO_ACTION,
    request: { wearable_item_ids: [GARMENT_ID] },
    selection: {
      mode: 'items',
      items: [{ wearable_item_id: GARMENT_ID, name: 'Linen shirt', image_id: null }],
      count: 1,
    },
  }, 'fixture');
  assert.deepEqual(items.request, { wearable_item_ids: [GARMENT_ID] });

  const wardrobe = parseActionPart(WARDROBE_ACTION, 'fixture');
  assert.equal(wardrobe.kind, 'wardrobe.add_item');
  assert.equal(wardrobe.credit_cost, 0);

  for (const extra of [{ approval_id: 'x' }, { expires_at: '2026-12-27T00:00:00.000Z' }]) {
    assert.throws(() => parseActionPart({ ...VTO_ACTION, ...extra }, 'fixture'), /not exactly/);
  }
  assert.throws(() => parseActionPart({ ...VTO_ACTION, credit_cost: 0 }, 'fixture'), /credit_cost/);
  assert.throws(() => parseActionPart({ ...WARDROBE_ACTION, credit_cost: 1 }, 'fixture'), /credit_cost/);
  assert.throws(() => parseActionPart({
    ...VTO_ACTION,
    request: { outfit_id: OUTFIT_ID, wearable_item_ids: [GARMENT_ID] },
  }, 'fixture'), /exactly/);
  assert.throws(() => parseActionPart({
    ...VTO_ACTION,
    selection: { mode: 'outfit', outfit_id: EFFECT_ID, outfit_name: 'Different' },
  }, 'fixture'), /different outfits/);
  assert.throws(() => parseActionPart({
    ...VTO_ACTION,
    request: { wearable_item_ids: [GARMENT_ID, GARMENT_ID] },
    selection: {
      mode: 'items',
      items: [
        { wearable_item_id: GARMENT_ID, name: 'A', image_id: null },
        { wearable_item_id: GARMENT_ID, name: 'B', image_id: null },
      ],
      count: 2,
    },
  }, 'fixture'), /repeats a garment id/);
  assert.throws(() => parseActionPart({
    ...WARDROBE_ACTION,
    selection: { ...WARDROBE_ACTION.selection, content_type: 'image/gif' },
  }, 'fixture'), /content_type/);
  assert.throws(() => parseActionPart({ ...VTO_ACTION, action_id: 'not-a-uuid' }, 'fixture'), /lowercase UUID/);
  assert.throws(() => parseActionPart({ ...VTO_ACTION, version: 2 }, 'fixture'), /action\.version is 2, expected 1/);
});

test('chat-local action_state is declined/null or submitted/effect-id and never an expiry or third state', () => {
  const declined = parseActionStatePart(DECLINED_STATE, 'fixture');
  assert.equal(declined.state, 'declined');
  assert.equal(declined.effect_id, null);
  const submitted = parseActionStatePart(SUBMITTED_STATE, 'fixture');
  assert.equal(submitted.state, 'submitted');
  assert.equal(submitted.effect_id, EFFECT_ID);

  assert.throws(
    () => parseActionStatePart({ ...DECLINED_STATE, effect_id: EFFECT_ID }, 'fixture'),
    /declined action_state must carry effect_id null/,
  );
  assert.throws(
    () => parseActionStatePart({ ...SUBMITTED_STATE, effect_id: null }, 'fixture'),
    /lowercase UUID/,
  );
  assert.throws(
    () => parseActionStatePart({ ...DECLINED_STATE, state: 'cancelled' }, 'fixture'),
    /action_state.state/,
  );
  assert.throws(
    () => parseActionStatePart({ ...DECLINED_STATE, expires_at: '2026-12-27T00:00:00.000Z' }, 'fixture'),
    /not exactly/,
  );
});

test('the delivered v7 action part without version is inert historical content, never a v1 card', () => {
  const legacy = {
    type: 'action',
    action_id: ACTION_ID,
    approval_id: 'old-approval',
    kind: 'vto.start',
  };
  const message = parseMessageView({ ...MESSAGE, parts: [{ type: 'text', text: 'old' }, legacy] }, 'fixture');
  assert.equal(actionPartsOf(message.parts).length, 0, 'a legacy part is never an actionable v1 action');
  assert.equal(legacyActionPartsOf(message.parts).length, 1);
  assert.equal(legacyActionPartsOf(message.parts)[0].approval_id, 'old-approval');
  assert.equal(committedActionPartForMessage([message], message.message_id), undefined);
  assert.equal(actionStateOf(message.parts, ACTION_ID), undefined);
  assert.equal(openActionEntries([message]).length, 0);
  assert.equal(currentOpenAction([message]), undefined);

  const updated = parseMessageView({
    ...MESSAGE,
    parts: [{ type: 'text', text: 'old' }, legacy, DECLINED_STATE],
  }, 'fixture');
  assert.equal(actionStatePartsOf(updated.parts).length, 1);
  assert.equal(actionStateOf(updated.parts, ACTION_ID)?.state, 'declined');
  assert.equal(actionPartsOf(updated.parts).length, 0);
});

test('the stable confirmation key is the published SHA-256 vector, 79 characters and deterministic per card identity', () => {
  const identity = {
    conversationId: REPLY.conversation_id,
    assistantMessageId: MESSAGE.message_id,
    actionId: ACTION_ID,
    kind: 'vto.start',
  };
  const key = chatActionConfirmationKey(identity);
  assert.equal(key, 'chat-action:v1:7675680511a0f44ae02a5af895565d32e933be324c2b5b2f56f03c97529b63cb');
  assert.equal(key.length, CHAT_ACTION_KEY_LENGTH);
  assert.equal(key.length, 79);
  assert.equal(isChatActionConfirmationKey(key), true);
  assert.equal(chatActionConfirmationKey({ ...identity }), key, 'the key is recomputed after reload from the same IDs');
  assert.notEqual(chatActionConfirmationKey({ ...identity, kind: 'wardrobe.add_item' }), key);
  assert.notEqual(chatActionConfirmationKey({ ...identity, actionId: EFFECT_ID }), key);
  assert.notEqual(chatActionConfirmationKey({ ...identity, assistantMessageId: EFFECT_ID }), key);
  assert.equal(isChatActionConfirmationKey(key.toUpperCase()), false);
  assert.equal(isChatActionConfirmationKey(`vto:${EFFECT_ID}`), false);
  assert.throws(
    () => chatActionConfirmationKey({ ...identity, actionId: 'a\nb' }),
    /single-line actionId/,
  );
});

test('the newest open action part by message order is current and older open cards remain usable', () => {
  const first = parseMessageView({
    ...MESSAGE,
    message_id: '11111111-1111-4111-8111-111111111111',
    parts: [{ type: 'text', text: 'first' }, VTO_ACTION],
    version: 1,
  }, 'fixture');
  const second = parseMessageView({
    ...MESSAGE,
    message_id: '22222222-2222-4222-8222-222222222222',
    parts: [
      { type: 'text', text: 'second' },
      { ...VTO_ACTION, action_id: '99999999-9999-4999-8999-999999999999' },
    ],
    version: 1,
  }, 'fixture');
  const before = openActionEntries([first, second]);
  assert.deepEqual(before.map((entry) => entry.part.action_id), [ACTION_ID, '99999999-9999-4999-8999-999999999999']);
  assert.equal(currentOpenAction([first, second])?.part.action_id, '99999999-9999-4999-8999-999999999999');

  const declinedFirst = parseMessageView({
    ...first,
    parts: [...first.parts, DECLINED_STATE],
    version: 2,
  }, 'fixture');
  const after = openActionEntries([declinedFirst, second]);
  assert.deepEqual(after.map((entry) => entry.part.action_id), ['99999999-9999-4999-8999-999999999999']);
  assert.equal(currentOpenAction([declinedFirst, second])?.part.action_id, '99999999-9999-4999-8999-999999999999');

  const submittedSecond = parseMessageView({
    ...second,
    parts: [
      ...second.parts,
      { ...SUBMITTED_STATE, action_id: '99999999-9999-4999-8999-999999999999' },
    ],
    version: 2,
  }, 'fixture');
  assert.deepEqual(openActionEntries([first, submittedSecond]).map((entry) => entry.part.action_id), [ACTION_ID]);
  assert.equal(currentOpenAction([first, submittedSecond])?.part.action_id, ACTION_ID);
});

test('ThreadSummary, deletion receipt, WardrobeAddView and the VTO accept shape are read exactly', () => {
  const deletion = parseDeleteThreadAnswer({
    thread_id: REPLY.conversation_id,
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

  assert.deepEqual(parseWardrobeAddView({
    add_id: EFFECT_ID,
    state: 'processing',
    item_id: null,
    error_code: null,
  }, 'fixture'), { add_id: EFFECT_ID, state: 'processing', item_id: null, error_code: null });
  assert.throws(() => parseWardrobeAddView({
    add_id: EFFECT_ID,
    state: 'retrying',
    item_id: null,
    error_code: null,
  }, 'fixture'), /WardrobeAddView.state/);
  assert.throws(() => parseWardrobeAddView({
    add_id: EFFECT_ID,
    state: 'succeeded',
    item_id: null,
    error_code: null,
    approval_id: 'old',
  }, 'fixture'), /not exactly/);

  assert.deepEqual(parseVtoAccepted({ generation_id: EFFECT_ID, outfit_id: OUTFIT_ID }, 'fixture'), {
    generation_id: EFFECT_ID,
    outfit_id: OUTFIT_ID,
  });
  assert.throws(() => parseVtoAccepted({
    generation_id: EFFECT_ID,
    outfit_id: OUTFIT_ID,
    approval_id: 'old',
  }, 'fixture'), /not exactly/);
});

const THREAD_ID = 'thread-554-action-wait';
const OLD_ASSISTANT_ID = '11111111-1111-4111-8111-111111111111';
const NEW_ASSISTANT_ID = '22222222-2222-4222-8222-222222222222';
const OLD_LEGACY_ACTION_PART = {
  type: 'action',
  action_id: '33333333-3333-4333-8333-333333333333',
  approval_id: 'old-approval',
  kind: 'vto.start',
};
const NEW_ACTION_PART = {
  ...VTO_ACTION,
  action_id: '99999999-9999-4999-8999-999999999999',
};
const OLD_USER_MESSAGE = {
  message_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  parent_id: null,
  role: 'user',
  status: 'complete',
  parts: [{ type: 'text', text: 'Try the first outfit.' }],
  version: 1,
  created_at: '2026-12-26T00:00:00.000Z',
  terminal_at: null,
  error_code: null,
};
const OLD_ASSISTANT_MESSAGE = {
  message_id: OLD_ASSISTANT_ID,
  parent_id: OLD_USER_MESSAGE.message_id,
  role: 'assistant',
  status: 'complete',
  parts: [{ type: 'text', text: 'Here is the old v7 reference.' }, OLD_LEGACY_ACTION_PART],
  version: 2,
  created_at: '2026-12-26T00:00:01.000Z',
  terminal_at: '2026-12-26T00:00:02.000Z',
  error_code: null,
};
const NEW_USER_MESSAGE = {
  message_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  parent_id: OLD_ASSISTANT_ID,
  role: 'user',
  status: 'complete',
  parts: [{ type: 'text', text: 'Try another outfit.' }],
  version: 1,
  created_at: '2026-12-26T00:00:03.000Z',
  terminal_at: null,
  error_code: null,
};
const NEW_ASSISTANT_WITHOUT_ACTION = {
  message_id: NEW_ASSISTANT_ID,
  parent_id: NEW_USER_MESSAGE.message_id,
  role: 'assistant',
  status: 'running',
  parts: [{ type: 'text', text: 'Preparing the second proposal.' }],
  version: 1,
  created_at: '2026-12-26T00:00:04.000Z',
  terminal_at: null,
  error_code: null,
};
const NEW_ASSISTANT_WITH_ACTION = {
  ...NEW_ASSISTANT_WITHOUT_ACTION,
  status: 'complete',
  parts: [...NEW_ASSISTANT_WITHOUT_ACTION.parts, NEW_ACTION_PART],
  version: 2,
  terminal_at: '2026-12-26T00:00:05.000Z',
};

function historyBeforeExpectedAction() {
  return [OLD_USER_MESSAGE, OLD_ASSISTANT_MESSAGE, NEW_USER_MESSAGE, NEW_ASSISTANT_WITHOUT_ACTION];
}

function historyWithExpectedAction() {
  return [OLD_USER_MESSAGE, OLD_ASSISTANT_MESSAGE, NEW_USER_MESSAGE, NEW_ASSISTANT_WITH_ACTION];
}

test('#554 waitForActionPart ignores the older legacy v7 action and selects only the expected message', () => {
  const before = historyBeforeExpectedAction().map((message) => parseMessageView(message, 'fixture'));
  assert.equal(legacyActionPartsOf(before.find((message) => message.message_id === OLD_ASSISTANT_ID).parts).length, 1);
  assert.equal(
    before.some((message) => actionPartsOf(message.parts).length > 0),
    false,
    'the retired any-action predicate must not become true from the old v7 action part',
  );
  assert.equal(
    committedActionPartForMessage(before, NEW_ASSISTANT_ID),
    undefined,
    'the new assistant message exists without its action part yet, so the wait must remain pending',
  );

  const selected = committedActionPartForMessage(
    historyWithExpectedAction().map((message) => parseMessageView(message, 'fixture')),
    NEW_ASSISTANT_ID,
  );
  assert.equal(selected?.message.message_id, NEW_ASSISTANT_ID);
  assert.equal(selected?.part.action_id, NEW_ACTION_PART.action_id);
  assert.equal(selected?.part.version, 1);
  assert.notEqual(selected?.part.action_id, OLD_LEGACY_ACTION_PART.action_id);
});

test('#554 waitForActionPart polls past an older legacy action until the expected message commits its own v1 part', async () => {
  adoptAgentClientVersionFloorForOfflineTest(27);
  let reads = 0;
  const request = {
    async get() {
      reads += 1;
      // The first two histories contain only the old v7 action. The new assistant
      // placeholder is visible, but its v1 action part arrives on read 3.
      const messages = reads < 3 ? historyBeforeExpectedAction() : historyWithExpectedAction();
      return {
        status: () => 200,
        async json() {
          return {
            thread_id: THREAD_ID,
            snapshot_seq: String(reads),
            default_head_id: NEW_ASSISTANT_ID,
            messages,
            next_cursor: null,
          };
        },
      };
    },
  };

  const found = await waitForActionPart(
    request,
    'https://service.anywear.test',
    {},
    THREAD_ID,
    NEW_ASSISTANT_ID,
    { timeout: 5_000, description: 'The #554 v8 action-part race fixture', intervals: [1] },
  );
  assert.equal(found.message.message_id, NEW_ASSISTANT_ID);
  assert.equal(found.part.action_id, NEW_ACTION_PART.action_id);
  assert.equal(found.part.version, 1);
  assert.ok(reads >= 3, 'the waiter polled past the histories that had only the legacy action');
  assert.ok(reads > 0);
});
