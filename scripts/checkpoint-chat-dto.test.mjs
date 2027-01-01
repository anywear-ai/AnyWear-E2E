import assert from 'node:assert/strict';
import test from 'node:test';
import {
  GARMENT_PREVIEW_MAX_ITEMS,
  GARMENT_PREVIEW_MAX_SERIALIZED_UTF8_BYTES,
  GARMENT_PREVIEW_NAME_MAX_CODE_POINTS,
  LEGACY_MACHINE_FORMATTED_TEXT_DISCLOSURE,
  STRUCTURED_PROPOSAL_TOOL_NAMES,
  TASK_ACTIVITY_MAX_PER_REPLY,
  TASK_ACTIVITY_MAX_PER_TASK,
  TASK_ACTIVITY_VERSION,
} from '../scripts/checkpoint-memory-contract.mjs';
import {
  IMAGE_ACTIVITY_NAME_MAX,
  TASK_EVENT_DESCRIPTION_MAX,
  SUBAGENT_TYPE_MAX,
  errorCodeOf,
  isFlatNotFoundBody,
  parseAdmissionReceipt,
  parseAgentCapabilities,
  parseAllowCardReceipt,
  parseCardActionReceipt,
  parseDeleteThreadAnswer,
  parseMessageView,
  parseReplyStream,
  parseReplyView,
  parseThreadSummary,
  parseVtoGenerateResponse,
  parseVtoOutcomeRead,
  readServiceDeployment,
  resolveAgentClientVersionFloor,
  resolveAndAdoptAgentClientVersionFloor,
  matchVtoResultRendition,
  vtoOutcomeResultRenditionCandidates,
  vtoOutcomeImageUrlOf,
} from '../tests/support/agent-chat.ts';

// #559 offline tests for the HTTP DTO/SSE parser. The parser is the one place the
// deployed candidate scenarios learn the published wire shapes; these cases pin the
// exact #559 capability JSON, the new MessageView part union, the admission receipt,
// the ephemeral reply stream and the API-level card receipts. They read no deployed
// system and make no HTTP request. The #575 reader cases add fake APIRequestContext
// responses for the delivered Service schema 35 and Client compiled 29 refusal paths.

const CONVERSATION = '33333333-3333-4333-8333-333333333333';
const USER_MESSAGE = '11111111-1111-4111-8111-111111111111';
const ASSISTANT_MESSAGE = '22222222-2222-4222-8222-222222222222';

const CAPABILITIES = {
  chat_protocol: 'durable-checkpoint-v1',
  min_client_version: 28,
  durable_checkpoint: { version: 1, min_client_version: 28 },
  checkpoint_memory: { version: 1, min_client_version: 28 },
  structured_proposals: { version: 1, min_client_version: 28 },
  task_activity: { version: 1, min_client_version: 28 },
  conversations: { version: 1, enabled: true },
  image_input: { available: true },
};

const ACTION_PART = {
  type: 'action',
  action_id: '44444444-4444-4444-8444-444444444444',
  kind: 'vto.start',
  state: 'open',
  disclosed_cost: { credits: 1, label: '1 credit' },
  summary: 'Try on the saved weekend outfit',
  // #559 VTO outcome-projection amendment (contract §6.1): the public action part
  // gains typed effect_id: UUID | null; non-null only for submitted vto.start.
  effect_id: null,
};

const ASSISTANT = {
  message_id: ASSISTANT_MESSAGE,
  parent_id: USER_MESSAGE,
  role: 'assistant',
  status: 'complete',
  parts: [{ type: 'text', text: 'Here is the proposal.' }, ACTION_PART],
  version: 2,
  reply_id: ASSISTANT_MESSAGE,
  created_at: '2026-12-26T00:00:01.000Z',
  terminal_at: '2026-12-26T00:00:02.000Z',
  error_code: null,
};

const USER = {
  message_id: USER_MESSAGE,
  parent_id: null,
  role: 'user',
  status: 'complete',
  parts: [{ type: 'text', text: 'Try the saved weekend outfit.' }],
  version: 1,
  reply_id: null,
  created_at: '2026-12-26T00:00:00.000Z',
  terminal_at: null,
  error_code: null,
};

test('#559 parser reads the exact durable-checkpoint capabilities and rejects Option S', () => {
  const parsed = parseAgentCapabilities(CAPABILITIES, 'fixture');
  assert.equal(parsed.chatProtocol, 'durable-checkpoint-v1');
  assert.equal(parsed.minClientVersion, 28);
  assert.deepEqual(parsed.durableCheckpoint, { version: 1, minClientVersion: 28 });
  assert.deepEqual(parsed.checkpointMemory, { version: 1, minClientVersion: 28 });
  assert.deepEqual(parsed.structuredProposals, { version: 1, minClientVersion: 28 });
  assert.deepEqual(parsed.taskActivity, { version: 1, minClientVersion: 28 });
  assert.equal(parsed.imageInput.available, true);
  assert.throws(
    () => parseAgentCapabilities({ ...CAPABILITIES, durable_messages: { version: 1, min_client_version: 26 } }, 'fixture'),
    /not exactly/,
  );
  // #529 was cancelled: try_on_selection is no longer a required or accepted capability.
  assert.throws(
    () => parseAgentCapabilities({ ...CAPABILITIES, try_on_selection: { version: 1, min_client_version: 28 } }, 'fixture'),
    /not exactly/,
  );
  assert.throws(() => parseAgentCapabilities({ ...CAPABILITIES, chat_protocol: 'durable-messages-v1' }, 'fixture'), /chat_protocol/);
  assert.throws(
    () => parseAgentCapabilities({ ...CAPABILITIES, image_input: { available: 'true' } }, 'fixture'),
    /image_input\.available is not a boolean/,
  );
});

test('#559 MessageView reads the full allowlisted part union and action state, never approval_id', () => {
  const message = parseMessageView(ASSISTANT, 'fixture');
  assert.equal(message.parts.length, 2);
  assert.deepEqual(message.parts[1], ACTION_PART);
  assert.equal(message.reply_id, ASSISTANT_MESSAGE);
  const userMessage = parseMessageView(USER, 'fixture');
  assert.equal(userMessage.role, 'user');
  assert.equal(userMessage.status, 'complete');
  assert.equal(userMessage.reply_id, null);

  const rich = parseMessageView({
    ...ASSISTANT,
    parts: [
      { type: 'image', image_id: 'owned-image-id', mime_type: 'image/png', width: 64, height: 64, alt: null },
      {
        type: 'task_card', task_id: 'task-1', title: 'Wardrobe scout', state: 'done',
        children: [{ role: 'assistant', text: 'Found a linen set.', state: 'done' }],
      },
      { type: 'tool_call', tool_call_id: 'call-1', name: 'get_weather', args: { city: 'Paris' } },
      { type: 'tool_call', tool_call_id: 'call-2', name: 'query_wardrobe', args: null, args_truncated: true },
      { type: 'tool_result', tool_call_id: 'call-1', name: 'get_weather', text: 'Sunny', state: 'done' },
      {
        type: 'image_activity',
        images: [{ image_id: '77777777-7777-4777-8777-777777777777', item_id: '88888888-8888-4888-8888-888888888888', name: 'Blue linen shirt' }],
      },
      { ...ACTION_PART, state: 'allow_intent', disclosed_cost: null },
    ],
  }, 'fixture');
  assert.deepEqual(rich.parts.map((part) => part.type), [
    'image', 'task_card', 'tool_call', 'tool_call', 'tool_result', 'image_activity', 'action',
  ]);
  assert.equal(rich.parts[6].state, 'allow_intent');
  assert.equal(rich.parts[6].disclosed_cost, null);

  // #529 "Change selection" was cancelled: selection_choice is no longer a public
  // part type for either role, never allowlisted or parsed.
  for (const message of [ASSISTANT, USER]) {
    assert.throws(
      () => parseMessageView({
        ...message,
        parts: [{ type: 'selection_choice', kind: 'vto.start', payload: { outfit_id: CONVERSATION } }],
      }, 'fixture'),
      /unknown message part type "selection_choice"/,
    );
  }

  for (const state of ['open', 'declined', 'allow_intent', 'unknown', 'submitted']) {
    assert.equal(parseMessageView({ ...ASSISTANT, parts: [{ ...ACTION_PART, state }] }, 'fixture').parts[0].state, state);
  }
  assert.throws(() => parseMessageView({ ...ASSISTANT, parts: [{ ...ACTION_PART, state: 'proposed' }] }, 'fixture'), /action\.state/);
  assert.throws(() => parseMessageView({ ...ASSISTANT, parts: [{ ...ACTION_PART, approval_id: 'old-approval' }] }, 'fixture'), /approval_id is retired/);
  assert.throws(() => parseMessageView({ ...ASSISTANT, role: 'user', status: 'pending' }, 'fixture'), /status/);
  assert.throws(() => parseMessageView({ ...ASSISTANT, parts: [{ type: 'reasoning', text: 'private' }] }, 'fixture'), /unknown message part type/);
  assert.throws(
    () => parseMessageView({ ...ASSISTANT, parts: [{ type: 'tool_call', tool_call_id: 'c', name: 'n', args: null }] }, 'fixture'),
    /args_truncated/,
  );
  assert.throws(
    () => parseMessageView({ ...ASSISTANT, parts: [{ ...ACTION_PART, kind: 'vto.cancel' }] }, 'fixture'),
    /action\.kind/,
  );
});

test('#559 task_card publishes at most one visible assistant child summary and bounded text', () => {
  const base = {
    type: 'task_card', task_id: 'task-1', title: 'Wardrobe scout', state: 'done', children: [],
  };
  assert.equal(parseMessageView({ ...ASSISTANT, parts: [base] }, 'fixture').parts.length, 1);
  assert.throws(
    () => parseMessageView({ ...ASSISTANT, parts: [{ ...base, children: [
      { role: 'assistant', text: 'one', state: 'done' }, { role: 'assistant', text: 'two', state: 'done' },
    ] }] }, 'fixture'),
    /at most one/,
  );
  assert.throws(
    () => parseMessageView({ ...ASSISTANT, parts: [{ ...base, children: [{ role: 'tool', text: 'raw', state: 'done' }] }] }, 'fixture'),
    /only a visible assistant summary/,
  );
  assert.throws(
    () => parseMessageView({ ...ASSISTANT, parts: [{ ...base, title: 'x'.repeat(201) }] }, 'fixture'),
    /200-char/,
  );
  // Optional Agent-public task_card.subagent_type: bounded lowercase identifier only.
  assert.equal(Object.hasOwn(parseMessageView({ ...ASSISTANT, parts: [base] }, 'fixture').parts[0], 'subagent_type'), false);
  const withSubagent = parseMessageView({ ...ASSISTANT, parts: [{ ...base, subagent_type: 'wardrobe_scout' }] }, 'fixture');
  assert.equal(withSubagent.parts[0].subagent_type, 'wardrobe_scout');
  for (const subagent_type of ['a-b_c9', 'a'.repeat(SUBAGENT_TYPE_MAX)]) {
    assert.equal(
      parseMessageView({ ...ASSISTANT, parts: [{ ...base, subagent_type }] }, 'fixture').parts[0].subagent_type,
      subagent_type,
    );
  }
  for (const subagent_type of ['Wardrobe Scout', 'wardrobe scout', 'Wardrobe_scout', 'wardrobe.scout', '1scout', 'scout!', 'a'.repeat(SUBAGENT_TYPE_MAX + 1), '', null, 42]) {
    assert.throws(
      () => parseMessageView({ ...ASSISTANT, parts: [{ ...base, subagent_type }] }, 'fixture'),
      /task_card\.subagent_type is not a lowercase identifier/,
      JSON.stringify(subagent_type),
    );
  }
});

test('#559 admission receipt is the full UUID receipt and reply_id equals assistant_message_id', () => {
  const receipt = {
    conversation_id: CONVERSATION,
    turn_id: 'turn-1',
    user_message_id: USER_MESSAGE,
    assistant_message_id: ASSISTANT_MESSAGE,
    reply_id: ASSISTANT_MESSAGE,
    duplicate: false,
  };
  assert.deepEqual(parseAdmissionReceipt(receipt, 'fixture', CONVERSATION), receipt);
  assert.throws(() => parseAdmissionReceipt({ ...receipt, reply_id: USER_MESSAGE }, 'fixture'), /reply_id/);
  assert.throws(() => parseAdmissionReceipt({ ...receipt, duplicate: 'yes' }, 'fixture'), /duplicate/);
  assert.throws(() => parseAdmissionReceipt(receipt, 'fixture', USER_MESSAGE), /not .*conversation|names conversation/);
});

test('#559 ReplyView derives terminal from the six-state MessageView and requires the reply id identity', () => {
  const view = parseReplyView({ reply_id: ASSISTANT_MESSAGE, conversation_id: CONVERSATION, message: ASSISTANT }, 'fixture');
  assert.equal(view.status, 'complete');
  assert.equal(view.terminal, true);
  const pending = parseReplyView({
    reply_id: ASSISTANT_MESSAGE,
    conversation_id: CONVERSATION,
    message: { ...ASSISTANT, status: 'pending', terminal_at: null, parts: [], version: 1 },
  }, 'fixture');
  assert.equal(pending.terminal, false);
  assert.throws(
    () => parseReplyView({ reply_id: USER_MESSAGE, conversation_id: CONVERSATION, message: ASSISTANT }, 'fixture'),
    /is not the message's own id/,
  );
});

test('#559 reply SSE stream is snapshot/status/delta/tool/done with no id, no [DONE] and no replay', () => {
  const body = [
    'event: snapshot',
    `data: ${JSON.stringify({ reply_id: ASSISTANT_MESSAGE, conversation_id: CONVERSATION, message: { ...ASSISTANT, status: 'running', terminal_at: null, parts: [{ type: 'text', text: 'Hel' }], version: 1 } })}`,
    '',
    'event: status',
    `data: ${JSON.stringify({ reply_id: ASSISTANT_MESSAGE, status: 'running', terminal: false })}`,
    '',
    'event: delta',
    `data: ${JSON.stringify({ reply_id: ASSISTANT_MESSAGE, text: 'lo' })}`,
    '',
    'event: tool',
    `data: ${JSON.stringify({ reply_id: ASSISTANT_MESSAGE, phase: 'start', tool_call_id: 'call-1', name: 'get_weather', ok: null })}`,
    '',
    ': keepalive',
    '',
    'event: done',
    `data: ${JSON.stringify({ reply_id: ASSISTANT_MESSAGE, conversation_id: CONVERSATION, status: 'complete', terminal: true, view_checkpoint_id: 'v1' })}`,
    '',
  ].join('\n');
  const stream = parseReplyStream(body, 'fixture');
  assert.deepEqual(stream.events.map((event) => event.event), ['snapshot', 'status', 'delta', 'tool', 'done']);
  assert.deepEqual(stream.comments, ['keepalive']);
  assert.equal(stream.events[0].view.terminal, false);
  assert.equal(stream.events[4].terminal, true);
  assert.equal(stream.events[4].view_checkpoint_id, 'v1');

  assert.throws(() => parseReplyStream(`id: 7\nevent: snapshot\ndata: {}\n\n`, 'fixture'), /retired SSE field "id"/);
  assert.throws(() => parseReplyStream('event: done\ndata: [DONE]\n\n', 'fixture'), /retired \[DONE\]/);
  assert.throws(() => parseReplyStream(`event: update\ndata: {}\n\n`, 'fixture'), /not snapshot\/status\/delta\/tool\/task_activity\/done/);
  const doneFrame = `event: done\ndata: ${JSON.stringify({ reply_id: ASSISTANT_MESSAGE, conversation_id: CONVERSATION, status: 'complete', terminal: true, view_checkpoint_id: 'v1' })}\n\n`;
  assert.throws(() => parseReplyStream(`${doneFrame}${doneFrame}`, 'fixture'), /event after done/);
  assert.throws(
    () => parseReplyStream(`event: done\ndata: ${JSON.stringify({ reply_id: ASSISTANT_MESSAGE, conversation_id: CONVERSATION, status: 'running', terminal: true, view_checkpoint_id: 'v1' })}\n\n`, 'fixture'),
    /non-terminal status/,
  );
  assert.throws(
    () => parseReplyStream(`event: tool\ndata: ${JSON.stringify({ reply_id: ASSISTANT_MESSAGE, phase: 'middle', tool_call_id: 'c', name: 'n', ok: null })}\n\n`, 'fixture'),
    /tool\.phase/,
  );
});

test('#559 Allow receipt carries the frozen ordinary Service request and disclosed cost', () => {
  const allow = {
    action_id: ACTION_PART.action_id,
    conversation_id: CONVERSATION,
    state: 'allow_intent',
    view_checkpoint_id: 'v2',
    service_request: {
      method: 'POST',
      path: '/vto/generations',
      headers: { 'idempotency-key': 'ordinary-service-idempotency-key' },
      body: { outfit_id: CONVERSATION },
    },
    disclosed_cost: { credits: 1, label: '1 credit' },
  };
  const parsed = parseAllowCardReceipt(allow, 'fixture');
  assert.equal(parsed.state, 'allow_intent');
  assert.deepEqual(parsed.service_request, allow.service_request);
  assert.deepEqual(parsed.disclosed_cost, allow.disclosed_cost);
  // Delta v1.1: allow on an unresolved allow_intent/unknown state is an idempotent read.
  assert.equal(parseAllowCardReceipt({ ...allow, state: 'unknown' }, 'fixture').state, 'unknown');
  assert.throws(() => parseAllowCardReceipt({ ...allow, state: 'submitted' }, 'fixture'), /state/);
  assert.throws(
    () => parseAllowCardReceipt({ ...allow, service_request: { ...allow.service_request, path: '/chat/actions' } }, 'fixture'),
    /service_request\.path/,
  );
  assert.throws(
    () => parseAllowCardReceipt({ ...allow, service_request: { ...allow.service_request, headers: { 'idempotency-key': 'chat-action:v1:abc' } } }, 'fixture'),
    /ordinary Service Idempotency-Key/,
  );
  assert.throws(
    () => parseAllowCardReceipt({ ...allow, service_request: { ...allow.service_request, headers: {} } }, 'fixture'),
    /idempotency-key/,
  );
});

test('#559 card receipts use the five-state vocabulary and the submitted receipt names the effect', () => {
  const declined = parseCardActionReceipt({
    action_id: ACTION_PART.action_id, conversation_id: CONVERSATION, state: 'declined', view_checkpoint_id: 'v3',
  }, 'fixture');
  assert.equal(declined.state, 'declined');
  assert.throws(
    () => parseCardActionReceipt({ action_id: ACTION_PART.action_id, conversation_id: CONVERSATION, state: 'cancelled', view_checkpoint_id: 'v3' }, 'fixture'),
    /five published states/,
  );
  const submitted = parseMessageView({
    ...ASSISTANT, parts: [{ ...ACTION_PART, state: 'submitted' }],
  }, 'fixture');
  assert.equal(submitted.parts[0].state, 'submitted');
});

test('#559 public action effect_id is UUID|null, non-null only for submitted vto.start', () => {
  const generationId = '55555555-5555-4555-8555-555555555555';
  const vtoSubmitted = { ...ACTION_PART, state: 'submitted', effect_id: generationId };
  const parsed = parseMessageView({ ...ASSISTANT, parts: [vtoSubmitted] }, 'fixture');
  assert.equal(parsed.parts[0].effect_id, generationId);
  assert.equal(parsed.parts[0].state, 'submitted');

  // null is legal for every state, including a submitted VTO with no reference.
  assert.equal(parseMessageView({ ...ASSISTANT, parts: [{ ...ACTION_PART, state: 'submitted' }] }, 'fixture').parts[0].effect_id, null);
  for (const state of ['open', 'declined', 'allow_intent', 'unknown']) {
    assert.equal(parseMessageView({ ...ASSISTANT, parts: [{ ...ACTION_PART, state }] }, 'fixture').parts[0].effect_id, null);
  }
  // Non-submitted VTO states never expose a non-null effect id.
  for (const state of ['open', 'declined', 'allow_intent', 'unknown']) {
    assert.throws(
      () => parseMessageView({ ...ASSISTANT, parts: [{ ...ACTION_PART, state, effect_id: generationId }] }, 'fixture'),
      /only exposed for a submitted vto\.start/,
    );
  }
  // Wardrobe actions (submitted or not) must carry null.
  for (const state of ['open', 'submitted']) {
    assert.throws(
      () => parseMessageView({ ...ASSISTANT, parts: [{ ...ACTION_PART, kind: 'wardrobe.add_item', state, effect_id: generationId }] }, 'fixture'),
      /only exposed for a vto\.start action part/,
    );
    assert.equal(
      parseMessageView({ ...ASSISTANT, parts: [{ ...ACTION_PART, kind: 'wardrobe.add_item', state }] }, 'fixture').parts[0].effect_id,
      null,
    );
  }
  // A migrated legacy card is history-only: optional legacy:true is allowed, but
  // it never exposes a non-null effect id.
  const legacy = parseMessageView({
    ...ASSISTANT, parts: [{ ...ACTION_PART, state: 'declined', legacy: true }],
  }, 'fixture').parts[0];
  assert.equal(legacy.legacy, true);
  assert.equal(legacy.effect_id, null);
  assert.throws(
    () => parseMessageView({ ...ASSISTANT, parts: [{ ...vtoSubmitted, legacy: true }] }, 'fixture'),
    /migrated legacy action part must carry effect_id null/,
  );
  // The member is required, and its non-null value must be a UUID.
  const missing = { ...ACTION_PART, state: 'submitted' };
  delete missing.effect_id;
  assert.throws(() => parseMessageView({ ...ASSISTANT, parts: [missing] }, 'fixture'), /no effect_id member/);
  assert.throws(
    () => parseMessageView({ ...ASSISTANT, parts: [{ ...vtoSubmitted, effect_id: 'generation-1' }] }, 'fixture'),
    /neither null nor a UUID/,
  );
});

test('#559 VTO generation acceptance is exactly {generation_id, outfit_id}; request selectors are never response fields', () => {
  const generationId = 'abcdefab-cdef-4abc-8def-abcdefabcdef';
  const outfitId = '12345678-1234-4234-8234-123456789abc';
  const response = { generation_id: generationId, outfit_id: outfitId };
  assert.deepEqual(parseVtoGenerateResponse(response, 'fixture'), response);
  assert.throws(
    () => parseVtoGenerateResponse({ ...response, wearable_item_ids: ['aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'] }, 'fixture'),
    /expected exactly \[generation_id, outfit_id\]/,
  );
  assert.throws(
    () => parseVtoGenerateResponse({ ...response, outfit_id: undefined }, 'fixture'),
    /outfit_id is not a non-empty string/,
  );
  assert.throws(
    () => parseVtoGenerateResponse({ generation_id: generationId }, 'fixture'),
    /expected exactly \[generation_id, outfit_id\]/,
  );
  assert.throws(
    () => parseVtoGenerateResponse({ ...response, outfit_id: null }, 'fixture'),
    /outfit_id is not a non-empty string/,
  );
  assert.throws(
    () => parseVtoGenerateResponse({ ...response, generation_id: generationId.toUpperCase() }, 'fixture'),
    /generation_id is not a UUID/,
  );
  assert.throws(
    () => parseVtoGenerateResponse({ ...response, outfit_id: outfitId.toUpperCase() }, 'fixture'),
    /outfit_id is not a UUID/,
  );
});

test('#559 VTO outcome read parses the existing owner-scoped Service GET shape', () => {
  const generationId = '55555555-5555-4555-8555-555555555555';
  const imageId = '66666666-6666-4666-8666-666666666666';
  const complete = {
    generation_id: generationId,
    status: 'Complete',
    state_version: 4,
    imageId,
    url: 'https://signed.example/result.png?signature=fresh',
    urls: { original: 'https://signed.example/result.png?signature=fresh', display: 'https://signed.example/display.png' },
    error_message: null,
    created_at: '2026-12-26T00:00:00.000Z',
    prompt_used: 'Studio lighting',
    rating: null,
  };
  const parsed = parseVtoOutcomeRead(complete, 'fixture');
  assert.equal(parsed.generationId, generationId);
  assert.equal(parsed.status, 'Complete');
  assert.equal(parsed.stateVersion, 4);
  assert.equal(parsed.imageId, imageId);
  assert.equal(parsed.url, complete.url);
  assert.deepEqual(parsed.urls, complete.urls);
  assert.equal(parsed.rating, null);

  const pending = parseVtoOutcomeRead({
    ...complete, status: 'Pending', state_version: 1, imageId: null, url: null, urls: null, error_message: undefined, prompt_used: undefined,
  }, 'fixture');
  assert.equal(pending.status, 'Pending');
  assert.equal(pending.imageId, null);
  assert.equal(pending.url, null);
  assert.equal(pending.urls, null);
  assert.equal(pending.errorMessage, null);

  const failed = parseVtoOutcomeRead({ ...complete, status: 'Failed', imageId: null, url: null, urls: null, error_message: 'Generation failed' }, 'fixture');
  assert.equal(failed.status, 'Failed');
  assert.equal(failed.errorMessage, 'Generation failed');

  assert.throws(() => parseVtoOutcomeRead({ ...complete, status: 'Queued' }, 'fixture'), /four Service VTO outcomes/);
  assert.throws(() => parseVtoOutcomeRead({ ...complete, state_version: 0 }, 'fixture'), /state_version/);
  assert.throws(() => parseVtoOutcomeRead({ ...complete, imageId: 'not-a-uuid' }, 'fixture'), /imageId/);
  assert.throws(() => parseVtoOutcomeRead({ ...complete, rating: 9 }, 'fixture'), /rating/);
  assert.throws(() => parseVtoOutcomeRead({ ...complete, urls: { original: 7 } }, 'fixture'), /urls\.original/);

  // Service allows nullable rendition entries; mirror the Client's
  // `urls.display ?? urls.original ?? url` fallback with null/empty treated as absent.
  const nullableUrls = parseVtoOutcomeRead({
    ...complete, urls: { display: null, original: 'https://signed.example/result.png?signature=1', thumb: null },
  }, 'fixture');
  assert.deepEqual(nullableUrls.urls, { display: null, original: 'https://signed.example/result.png?signature=1', thumb: null });
  assert.equal(vtoOutcomeImageUrlOf(nullableUrls), 'https://signed.example/result.png?signature=1');
  assert.equal(vtoOutcomeImageUrlOf(parsed), 'https://signed.example/display.png');
  const urlOnly = parseVtoOutcomeRead({
    ...complete, urls: { display: null, original: null }, url: 'https://signed.example/download.png',
  }, 'fixture');
  assert.equal(vtoOutcomeImageUrlOf(urlOnly), 'https://signed.example/download.png');
  const noImage = parseVtoOutcomeRead({
    ...complete, urls: { display: '', original: null }, url: null,
  }, 'fixture');
  assert.equal(vtoOutcomeImageUrlOf(noImage), null);
});

test('#559 VTO result oracle accepts original fallback and its delayed display derivative for the same imageId', () => {
  const generationId = '55555555-5555-4555-8555-555555555555';
  const imageId = '66666666-6666-4666-8666-666666666666';
  const firstOriginal = 'https://signed.example/outfit-generations/user-1/outfit-1/execution-1.png?X-Amz-Signature=original-first';
  const first = parseVtoOutcomeRead({
    generation_id: generationId,
    status: 'Complete',
    state_version: 4,
    imageId,
    url: firstOriginal,
    urls: { original: firstOriginal },
    error_message: null,
    created_at: '2026-12-26T00:00:00.000Z',
    prompt_used: null,
    rating: null,
  }, 'delayed-derivative first read');
  // Service marks Complete and enqueues the derivative task in the same transaction.
  // A first observation therefore legitimately has only the original rendition.
  assert.equal(vtoOutcomeImageUrlOf(first), firstOriginal);
  assert.deepEqual(vtoOutcomeResultRenditionCandidates(first), [
    { kind: 'original', url: firstOriginal },
    { kind: 'url', url: firstOriginal },
  ]);
  assert.equal(matchVtoResultRendition(first, firstOriginal, imageId)?.kind, 'original');

  const laterOriginal = 'https://signed.example/outfit-generations/user-1/outfit-1/execution-1.png?X-Amz-Signature=original-refreshed';
  const laterDisplay = 'https://signed.example/outfit-generations/user-1/outfit-1/execution-1-display.webp?X-Amz-Signature=display-fresh';
  const laterThumb = 'https://signed.example/outfit-generations/user-1/outfit-1/execution-1-thumb.webp?X-Amz-Signature=thumb-fresh';
  const laterRaw = {
    generation_id: generationId,
    status: 'Complete',
    state_version: 4,
    imageId,
    url: laterOriginal,
    urls: { original: laterOriginal, display: laterDisplay, thumb: laterThumb },
    error_message: null,
    created_at: '2026-12-26T00:00:00.000Z',
    prompt_used: null,
    rating: null,
  };
  const later = parseVtoOutcomeRead(laterRaw, 'delayed-derivative later read');
  assert.equal(later.stateVersion, first.stateVersion, 'a derived rendition does not bump state_version');
  assert.equal(later.imageId, first.imageId);
  assert.equal(vtoOutcomeImageUrlOf(later), laterDisplay, 'a later read prefers the now-present display rendition');
  assert.deepEqual(vtoOutcomeResultRenditionCandidates(later).map(({ kind }) => kind), ['display', 'original', 'url']);

  // The Client already painted the first read's original URL and stops polling at
  // Complete. The later oracle GET may now also name display; the painted original
  // is still a valid same-image rendition, and its refreshed signature is irrelevant.
  const originalMatch = matchVtoResultRendition(later, firstOriginal, imageId);
  assert.deepEqual(originalMatch, {
    kind: 'original',
    url: laterOriginal,
    origin: 'https://signed.example',
    pathname: '/outfit-generations/user-1/outfit-1/execution-1.png',
  });
  const displayMatch = matchVtoResultRendition(later, laterDisplay, imageId);
  assert.deepEqual(displayMatch, {
    kind: 'display',
    url: laterDisplay,
    origin: 'https://signed.example',
    pathname: '/outfit-generations/user-1/outfit-1/execution-1-display.webp',
  });

  // The retained top-level `url` is the documented final fallback when no urls map exists.
  const urlFallback = parseVtoOutcomeRead({
    ...laterRaw, urls: null, url: laterOriginal,
  }, 'url fallback read');
  assert.equal(vtoOutcomeImageUrlOf(urlFallback), laterOriginal);
  assert.deepEqual(vtoOutcomeResultRenditionCandidates(urlFallback), [{ kind: 'url', url: laterOriginal }]);
  assert.equal(matchVtoResultRendition(urlFallback, laterOriginal, imageId)?.kind, 'url');

  // Strictness: a different image, foreign origin, arbitrary same-origin object
  // path, unsupported thumb rendition, unsigned/non-https URL and malformed URL
  // all fail even though the outcome itself is valid.
  assert.equal(matchVtoResultRendition(later, firstOriginal, '77777777-7777-4777-8777-777777777777'), null, 'data-image-id mismatch');
  assert.equal(matchVtoResultRendition(later, laterOriginal.replace('https://signed.example', 'https://foreign.example'), imageId), null, 'foreign origin');
  assert.equal(matchVtoResultRendition(later, 'https://signed.example/outfit-generations/user-1/outfit-1/arbitrary.png?X-Amz-Signature=x', imageId), null, 'arbitrary pathname');
  assert.equal(matchVtoResultRendition(later, laterThumb, imageId), null, 'thumb is not a result rendition');
  assert.equal(matchVtoResultRendition(later, 'https://signed.example/outfit-generations/user-1/outfit-1/execution-1.png', imageId), null, 'missing signature query');
  assert.equal(matchVtoResultRendition(later, 'https://signed.example/outfit-generations/user-1/outfit-1/execution-1.png?signature=', imageId), null, 'empty signature value');
  assert.equal(matchVtoResultRendition(later, 'http://signed.example/outfit-generations/user-1/outfit-1/execution-1.png?X-Amz-Signature=x', imageId), null, 'not https');
  assert.equal(matchVtoResultRendition(later, 'not-a-url', imageId), null, 'malformed URL');
  assert.equal(matchVtoResultRendition(later, 'data:image/png;base64,AAAA', imageId), null, 'inline bytes');

  const unsignedDisplay = parseVtoOutcomeRead({
    ...laterRaw,
    urls: { original: laterOriginal, display: 'https://signed.example/outfit-generations/user-1/outfit-1/execution-1-display.webp' },
  }, 'unsigned display read');
  assert.deepEqual(
    vtoOutcomeResultRenditionCandidates(unsignedDisplay).map(({ kind }) => kind),
    ['original', 'url'],
    'an unsigned oracle display URL is not a permitted rendition',
  );

  const pending = parseVtoOutcomeRead({
    ...laterRaw, status: 'Pending', state_version: 1, imageId: null, url: null, urls: null,
  }, 'pending read');
  assert.deepEqual(vtoOutcomeResultRenditionCandidates(pending), []);
  assert.equal(matchVtoResultRendition(pending, laterOriginal, imageId), null);
});

test('#559 delete receipt and flat not-found readers match the published shapes', () => {
  const answer = parseDeleteThreadAnswer({
    thread_id: CONVERSATION,
    deleted: true,
    deleted_at: '2026-12-26T00:00:02.000Z',
    outcome: 'deleted',
    cleanup: { state: 'pending_cleanup', retryable: false, next_retry_at: '2026-12-26T00:00:03.000Z' },
  }, 'fixture');
  assert.equal(answer.outcome, 'deleted');
  assert.equal(answer.cleanup.state, 'pending_cleanup');
  assert.throws(() => parseDeleteThreadAnswer({ ...answer, deleted: false }, 'fixture'), /deleted\/already_deleted/);
  assert.equal(errorCodeOf({ error: 'idempotency_conflict' }), 'idempotency_conflict');
  assert.equal(errorCodeOf({ error: 404 }), undefined);
  assert.equal(isFlatNotFoundBody({ error: 'not_found' }), true);
  assert.equal(isFlatNotFoundBody({ error: 'not_found', detail: 'x' }), false);
  assert.equal(isFlatNotFoundBody({ error: 'Not Found', code: 'ROUTE_NOT_FOUND' }), false);
});

test('#559 ThreadSummary keeps its directory shape and the accepted default head', () => {
  const summary = parseThreadSummary({
    thread_id: CONVERSATION,
    title: 'A conversation',
    title_source: 'auto',
    title_version: 1,
    created_at: '2026-12-26T00:00:00.000Z',
    last_activity_at: '2026-12-26T00:00:01.000Z',
    default_head_id: ASSISTANT_MESSAGE,
    latest_reply: {
      reply_id: ASSISTANT_MESSAGE,
      assistant_message_id: ASSISTANT_MESSAGE,
      status: 'complete',
      terminal: true,
    },
  }, 'fixture');
  assert.equal(summary.thread_id, CONVERSATION);
  assert.equal(summary.default_head_id, ASSISTANT_MESSAGE);
  assert.equal(summary.latest_reply?.status, 'complete');
});

const IMAGE_ACTIVITY_REF = {
  image_id: '77777777-7777-4777-8777-777777777777',
  item_id: '88888888-8888-4888-8888-888888888888',
  name: 'Blue linen shirt',
};
const IMAGE_ACTIVITY_PART = { type: 'image_activity', images: [IMAGE_ACTIVITY_REF] };

test('#559 image_activity part accepts 1..4 structured owned image references after the tool parts', () => {
  const toolCall = { type: 'tool_call', tool_call_id: 'call-1', name: 'show_wardrobe_images', args: { items: [] } };
  const toolResult = {
    type: 'tool_result', tool_call_id: 'call-1', name: 'show_wardrobe_images',
    text: 'Sent 1 image to the user.', state: 'done',
  };
  const parsed = parseMessageView({
    ...ASSISTANT, parts: [toolCall, toolResult, IMAGE_ACTIVITY_PART],
  }, 'fixture');
  assert.deepEqual(parsed.parts.map((part) => part.type), ['tool_call', 'tool_result', 'image_activity']);
  assert.deepEqual(parsed.parts[2], IMAGE_ACTIVITY_PART);
  assert.equal(parsed.parts[2].images[0].name, 'Blue linen shirt');

  // Up to four references are accepted; every caption is non-empty and bounded.
  const fourRefs = Array.from({ length: 4 }, (_, index) => ({
    image_id: `77777777-7777-4777-8777-77777777770${index}`,
    item_id: `88888888-8888-4888-8888-88888888880${index}`,
    name: `Item ${index}`,
  }));
  assert.equal(
    parseMessageView({ ...ASSISTANT, parts: [{ type: 'image_activity', images: fourRefs }] }, 'fixture').parts[0].images.length,
    4,
  );
  const maxName = { ...IMAGE_ACTIVITY_REF, name: 'x'.repeat(IMAGE_ACTIVITY_NAME_MAX) };
  assert.equal(
    parseMessageView({ ...ASSISTANT, parts: [{ type: 'image_activity', images: [maxName] }] }, 'fixture').parts[0].images[0].name.length,
    IMAGE_ACTIVITY_NAME_MAX,
  );

  for (const images of [[], [...fourRefs, IMAGE_ACTIVITY_REF]]) {
    assert.throws(
      () => parseMessageView({ ...ASSISTANT, parts: [{ type: 'image_activity', images }] }, 'fixture'),
      /1\.\.4 wardrobe image references/,
    );
  }
  for (const bad of [
    { ...IMAGE_ACTIVITY_REF, image_id: 'not-a-uuid' },
    { ...IMAGE_ACTIVITY_REF, item_id: 'not-a-uuid' },
    { ...IMAGE_ACTIVITY_REF, name: 'x'.repeat(IMAGE_ACTIVITY_NAME_MAX + 1) },
    { ...IMAGE_ACTIVITY_REF, name: '' },
    { ...IMAGE_ACTIVITY_REF, name: null },
    { ...IMAGE_ACTIVITY_REF, url: 'https://signed.example/image.png' },
    { ...IMAGE_ACTIVITY_REF, base64: 'AAAA' },
    { image_id: IMAGE_ACTIVITY_REF.image_id, item_id: IMAGE_ACTIVITY_REF.item_id },
  ]) {
    assert.throws(
      () => parseMessageView({ ...ASSISTANT, parts: [{ type: 'image_activity', images: [bad] }] }, 'fixture'),
      /image_activity|exactly \{image_id, item_id, name\}/,
    );
  }
  assert.throws(
    () => parseMessageView({ ...ASSISTANT, parts: [{ type: 'image_activity' }] }, 'fixture'),
    /images|expected exactly/,
  );
  assert.throws(
    () => parseMessageView({ ...ASSISTANT, parts: [{ type: 'image_activity', images: [IMAGE_ACTIVITY_REF], url: 'x' }] }, 'fixture'),
    /expected exactly \[images, type\]/,
  );
});

test('#559 tool SSE end frame accepts optional image_activity descriptors only for successful show_wardrobe_images', () => {
  const base = {
    reply_id: ASSISTANT_MESSAGE,
    phase: 'end',
    tool_call_id: 'call-1',
    name: 'show_wardrobe_images',
    ok: true,
  };
  const frame = (data) => `event: tool\ndata: ${JSON.stringify(data)}\n\n`;

  const withImages = parseReplyStream(frame({ ...base, images: [IMAGE_ACTIVITY_REF] }), 'fixture');
  assert.equal(withImages.events.length, 1);
  assert.deepEqual(withImages.events[0].images, [IMAGE_ACTIVITY_REF]);
  const withoutImages = parseReplyStream(frame(base), 'fixture');
  assert.equal(withoutImages.events[0].images, undefined);

  // images is only legal on a successful show_wardrobe_images end frame.
  assert.throws(
    () => parseReplyStream(frame({ ...base, phase: 'start', ok: null, images: [IMAGE_ACTIVITY_REF] }), 'fixture'),
    /tool\.images is only legal on a successful end frame of show_wardrobe_images/,
  );
  assert.throws(
    () => parseReplyStream(frame({ ...base, name: 'get_weather', images: [IMAGE_ACTIVITY_REF] }), 'fixture'),
    /tool\.images is only legal/,
  );
  assert.throws(
    () => parseReplyStream(frame({ ...base, ok: false, images: [IMAGE_ACTIVITY_REF] }), 'fixture'),
    /tool\.images is only legal/,
  );
  for (const images of [
    [],
    [IMAGE_ACTIVITY_REF, IMAGE_ACTIVITY_REF, IMAGE_ACTIVITY_REF, IMAGE_ACTIVITY_REF, IMAGE_ACTIVITY_REF],
    [{ ...IMAGE_ACTIVITY_REF, image_id: 'bad' }],
    [{ ...IMAGE_ACTIVITY_REF, url: 'https://signed.example/image.png' }],
    'not-an-array',
  ]) {
    assert.throws(() => parseReplyStream(frame({ ...base, images }), 'fixture'), /images|image_id|expected exactly/);
  }
});

test('#559 task start tool frame accepts optional bounded title/subagent_type/description and rejects them elsewhere', () => {
  const base = {
    reply_id: ASSISTANT_MESSAGE, phase: 'start', tool_call_id: 'call-task', name: 'task', ok: null,
  };
  const frame = (data) => `event: tool\ndata: ${JSON.stringify(data)}\n\n`;

  const withFacts = parseReplyStream(
    frame({ ...base, title: 'Wardrobe scout research', subagent_type: 'wardrobe_scout', description: 'Find wardrobe facts' }),
    'fixture',
  );
  assert.equal(withFacts.events[0].title, 'Wardrobe scout research');
  assert.equal(withFacts.events[0].subagent_type, 'wardrobe_scout');
  assert.equal(withFacts.events[0].description, 'Find wardrobe facts');
  assert.equal(withFacts.events[0].images, undefined);

  // Both are independently optional; the bare task start frame remains valid.
  const plain = parseReplyStream(frame(base), 'fixture');
  assert.equal(plain.events[0].title, undefined);
  assert.equal(plain.events[0].subagent_type, undefined);
  assert.equal(plain.events[0].description, undefined);
  assert.equal(parseReplyStream(frame({ ...base, subagent_type: 'wardrobe_scout' }), 'fixture').events[0].description, undefined);
  assert.equal(parseReplyStream(frame({ ...base, description: 'Find wardrobe facts' }), 'fixture').events[0].subagent_type, undefined);
  assert.equal(parseReplyStream(frame({ ...base, title: 'Wardrobe scout research' }), 'fixture').events[0].description, undefined);

  const maxTitle = '😀'.repeat(200);
  assert.equal(parseReplyStream(frame({ ...base, title: maxTitle }), 'fixture').events[0].title, maxTitle);
  for (const title of ['', 'x'.repeat(201), '😀'.repeat(201), null, 42]) {
    assert.throws(
      () => parseReplyStream(frame({ ...base, title }), 'fixture'),
      /tool\.title is not a non-empty string of at most 200 code points/,
      JSON.stringify(title),
    );
  }

  const maxType = 'a'.repeat(SUBAGENT_TYPE_MAX);
  assert.equal(parseReplyStream(frame({ ...base, subagent_type: maxType }), 'fixture').events[0].subagent_type, maxType);
  assert.equal(parseReplyStream(frame({ ...base, subagent_type: 'a-b_c9' }), 'fixture').events[0].subagent_type, 'a-b_c9');
  for (const subagent_type of ['Wardrobe Scout', 'wardrobe scout', 'Wardrobe_scout', 'wardrobe.scout', '1scout', 'scout!', 'a'.repeat(65), '', null, 42]) {
    assert.throws(
      () => parseReplyStream(frame({ ...base, subagent_type }), 'fixture'),
      /tool\.subagent_type is not a lowercase identifier/,
      JSON.stringify(subagent_type),
    );
  }
  const maxDescription = 'd'.repeat(TASK_EVENT_DESCRIPTION_MAX);
  assert.equal(parseReplyStream(frame({ ...base, description: maxDescription }), 'fixture').events[0].description, maxDescription);
  // Agent bounds description by Unicode code points, not JS UTF-16 length:
  // 200 emoji is 400 UTF-16 units but only 200 code points and is legitimate.
  const emoji200 = '😀'.repeat(TASK_EVENT_DESCRIPTION_MAX);
  assert.equal(emoji200.length, 400);
  assert.equal(parseReplyStream(frame({ ...base, description: emoji200 }), 'fixture').events[0].description, emoji200);
  const mixed200 = `${'😀'.repeat(100)}${'a'.repeat(100)}`;
  assert.equal(parseReplyStream(frame({ ...base, description: mixed200 }), 'fixture').events[0].description, mixed200);
  const emoji201 = '😀'.repeat(TASK_EVENT_DESCRIPTION_MAX + 1);
  const mixed201 = `${'😀'.repeat(100)}${'a'.repeat(101)}`;
  for (const description of ['d'.repeat(201), emoji201, mixed201, null, 42, ['Find wardrobe facts']]) {
    assert.throws(
      () => parseReplyStream(frame({ ...base, description }), 'fixture'),
      /tool\.description is not a string of at most 200 code points/,
      JSON.stringify(description),
    );
  }

  // The three facts belong only to a task start frame: not task end, not other tools.
  for (const fields of [
    { subagent_type: 'wardrobe_scout' }, { title: 'Wardrobe scout research' }, { description: 'Find wardrobe facts' },
  ]) {
    assert.throws(
      () => parseReplyStream(frame({ ...base, phase: 'end', ok: true, ...fields }), 'fixture'),
      /only legal on a task start frame/,
    );
    for (const name of ['get_weather', 'show_wardrobe_images', 'anywear_proposal']) {
      assert.throws(
        () => parseReplyStream(frame({ ...base, name, ...fields }), 'fixture'),
        /only legal on a task start frame/,
        name,
      );
      assert.throws(
        () => parseReplyStream(frame({ ...base, name, phase: 'end', ok: true, ...fields }), 'fixture'),
        /only legal on a task start frame/,
        `${name} end`,
      );
    }
  }
});

test('#559 UUID parsers accept only canonical lowercase UUIDs and reject uppercase hex', () => {
  const uppercase = 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA';
  assert.throws(() => parseMessageView({ ...ASSISTANT, message_id: uppercase }, 'fixture'), /message\.message_id is not a UUID/);
  assert.throws(
    () => parseMessageView({
      ...ASSISTANT,
      parts: [{ type: 'image_activity', images: [{ ...IMAGE_ACTIVITY_REF, image_id: uppercase }] }],
    }, 'fixture'),
    /image_id is not a UUID/,
  );
  assert.throws(
    () => parseMessageView({ ...ASSISTANT, parts: [{ ...ACTION_PART, action_id: uppercase }] }, 'fixture'),
    /action\.action_id is not a UUID/,
  );
  const receipt = {
    conversation_id: CONVERSATION,
    turn_id: 'turn-1',
    user_message_id: USER_MESSAGE,
    assistant_message_id: ASSISTANT_MESSAGE,
    reply_id: ASSISTANT_MESSAGE,
    duplicate: false,
  };
  assert.throws(() => parseAdmissionReceipt({ ...receipt, user_message_id: uppercase }, 'fixture'), /user_message_id is not a UUID/);
  const replyView = { reply_id: ASSISTANT_MESSAGE, conversation_id: CONVERSATION, message: ASSISTANT };
  assert.equal(parseReplyView(replyView, 'fixture').reply_id, ASSISTANT_MESSAGE);
  assert.throws(() => parseReplyView({ ...replyView, reply_id: uppercase }, 'fixture'), /reply_id is not a UUID/);

  const outcome = {
    generation_id: CONVERSATION, status: 'Pending', state_version: 1, imageId: null, url: null, urls: null,
    error_message: null, created_at: '2026-12-26T00:00:00.000Z', prompt_used: null, rating: null,
  };
  assert.equal(parseVtoOutcomeRead(outcome, 'fixture').generationId, CONVERSATION);
  assert.throws(() => parseVtoOutcomeRead({ ...outcome, generation_id: uppercase }, 'fixture'), /generation_id is not a UUID/);
  assert.throws(() => parseVtoOutcomeRead({ ...outcome, imageId: uppercase }, 'fixture'), /imageId is not a UUID/);

  const frame = `event: tool\ndata: ${JSON.stringify({
    reply_id: uppercase, phase: 'start', tool_call_id: 'call-1', name: 'get_weather', ok: null,
  })}\n\n`;
  assert.throws(() => parseReplyStream(frame, 'fixture'), /reply_id is not a UUID/);
});

function taskActivityId(index) {
  return `00000000-0000-4000-8000-${index.toString(16).padStart(12, '0')}`;
}

test('#559 reserved structured-proposal calls/acks never appear in public history or tool SSE; legacy disclosure is text', () => {
  for (const name of STRUCTURED_PROPOSAL_TOOL_NAMES) {
    assert.throws(
      () => parseMessageView({
        ...ASSISTANT,
        parts: [{ type: 'tool_call', tool_call_id: 'call-1', name, args: { outfit_id: CONVERSATION } }],
      }, 'fixture'),
      /reserved proposal tool .* suppressed from generic tool_call parts/,
      name,
    );
    assert.throws(
      () => parseMessageView({
        ...ASSISTANT,
        parts: [{ type: 'tool_result', tool_call_id: 'call-1', name, text: 'ok', state: 'done' }],
      }, 'fixture'),
      /reserved proposal tool .* suppressed from generic tool_result parts/,
      name,
    );
    for (const phase of ['start', 'end']) {
      const frame = `event: tool\ndata: ${JSON.stringify({
        reply_id: ASSISTANT_MESSAGE,
        phase,
        tool_call_id: 'call-1',
        name,
        ok: phase === 'start' ? null : true,
      })}\n\n`;
      assert.throws(() => parseReplyStream(frame, 'fixture'), /suppressed from generic tool events/, `${name} ${phase}`);
    }
  }
  // Only the three exact names are reserved; old/misspelled names remain ordinary tools.
  for (const name of ['anywear_proposal', 'anywear_propose_vto_outfitx', 'Anywear_propose_vto_outfit', 'get_weather']) {
    const message = parseMessageView({
      ...ASSISTANT,
      parts: [
        { type: 'tool_call', tool_call_id: 'call-1', name, args: {} },
        { type: 'tool_result', tool_call_id: 'call-1', name, text: 'ok', state: 'done' },
      ],
    }, 'fixture');
    assert.deepEqual(message.parts.map((part) => part.name), [name, name]);
    const frame = `event: tool\ndata: ${JSON.stringify({
      reply_id: ASSISTANT_MESSAGE, phase: 'end', tool_call_id: 'call-1', name, ok: true,
    })}\n\n`;
    assert.equal(parseReplyStream(frame, 'fixture').events[0].name, name);
  }

  const disclosure = { type: 'text', text: LEGACY_MACHINE_FORMATTED_TEXT_DISCLOSURE };
  assert.deepEqual(parseMessageView({ ...ASSISTANT, parts: [disclosure] }, 'fixture').parts, [disclosure]);
});

test('#559 O7 TaskCardPart.tool_activity validates terminal compact rows, generic extras and caps', () => {
  const base = { type: 'task_card', task_id: 'task-1', title: 'Wardrobe scout', state: 'done', children: [] };
  const first = { activity_id: taskActivityId(1), tool_name: 'query_wardrobe', state: 'done' };
  const second = { activity_id: taskActivityId(2), tool_name: 'get_weather', state: 'failed' };
  const envelope = { version: TASK_ACTIVITY_VERSION, entries: [first, second], truncated: false };
  const parsed = parseMessageView({ ...ASSISTANT, parts: [{ ...base, tool_activity: envelope }] }, 'fixture');
  assert.deepEqual(parsed.parts[0].tool_activity, envelope);
  assert.equal(Object.hasOwn(parseMessageView({ ...ASSISTANT, parts: [base] }, 'fixture').parts[0], 'tool_activity'), false);

  const incomplete = { version: 1, entries: [first], truncated: true, incomplete: true };
  assert.deepEqual(
    parseMessageView({ ...ASSISTANT, parts: [{ ...base, tool_activity: incomplete }] }, 'fixture').parts[0].tool_activity,
    incomplete,
  );

  const goodEntry = { ...first };
  for (const bad of [
    { ...goodEntry, activity_id: 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA' },
    { ...goodEntry, activity_id: 'not-a-uuid' },
    { ...goodEntry, tool_name: 'show_wardrobe_images' },
    { ...goodEntry, tool_name: 'get_weather ' },
    { ...goodEntry, state: 'running' },
    { ...goodEntry, state: 'complete' },
    { ...goodEntry, arguments: { query: 'linen' } },
    { ...goodEntry, result: 'found it' },
  ]) {
    assert.throws(
      () => parseMessageView({ ...ASSISTANT, parts: [{ ...base, tool_activity: { ...envelope, entries: [bad] } }] }, 'fixture'),
      /activity_id is not a UUID|expected exactly \{activity_id, tool_name, state\}|tool_name is|accepted rows are done\/failed only/,
    );
  }
  assert.throws(
    () => parseMessageView({
      ...ASSISTANT,
      parts: [{ ...base, tool_activity: { ...envelope, entries: [first, { ...first }] } }],
    }, 'fixture'),
    /duplicate activity_id/,
  );
  assert.throws(
    () => parseMessageView({
      ...ASSISTANT,
      parts: [
        { ...base, task_id: 'task-a', tool_activity: { version: 1, entries: [first], truncated: false } },
        { ...base, task_id: 'task-b', tool_activity: { version: 1, entries: [{ ...first }], truncated: false } },
      ],
    }, 'fixture'),
    /duplicate activity_id .* across task cards/,
  );

  for (const badEnvelope of [
    { version: 2, entries: [], truncated: false },
    { version: 1, entries: [], truncated: 'no' },
    { version: 1, entries: [], truncated: false, incomplete: 'yes' },
    { version: 1, entries: {}, truncated: false },
    { version: 1, entries: [], truncated: false, arguments: [] },
    { entries: [], truncated: false },
    { version: 1, truncated: false },
  ]) {
    assert.throws(
      () => parseMessageView({ ...ASSISTANT, parts: [{ ...base, tool_activity: badEnvelope }] }, 'fixture'),
      /tool_activity/,
    );
  }

  const entriesFor = (count, seed = 0) => Array.from({ length: count }, (_, index) => ({
    activity_id: taskActivityId(seed + index + 1),
    tool_name: index % 2 === 0 ? 'query_wardrobe' : 'get_weather',
    state: 'done',
  }));
  assert.throws(
    () => parseMessageView({
      ...ASSISTANT,
      parts: [{ ...base, tool_activity: { version: 1, entries: entriesFor(TASK_ACTIVITY_MAX_PER_TASK + 1), truncated: false } }],
    }, 'fixture'),
    /at most 16 per task/,
  );
  const cardsAtReplyCap = TASK_ACTIVITY_MAX_PER_REPLY / TASK_ACTIVITY_MAX_PER_TASK;
  const fourCards = Array.from({ length: cardsAtReplyCap }, (_, index) => ({
    ...base,
    task_id: `task-${index + 1}`,
    tool_activity: { version: 1, entries: entriesFor(16, index * 16), truncated: false },
  }));
  assert.equal(parseMessageView({ ...ASSISTANT, parts: fourCards }, 'fixture').parts.length, cardsAtReplyCap);
  const fifthCard = {
    ...base,
    task_id: 'task-5',
    tool_activity: { version: 1, entries: entriesFor(1, TASK_ACTIVITY_MAX_PER_REPLY), truncated: false },
  };
  assert.throws(
    () => parseMessageView({ ...ASSISTANT, parts: [...fourCards, fifthCard] }, 'fixture'),
    /at most 64 per reply/,
  );
});

test('#559 task_activity SSE validates live states, tools, order and optional bounded root context', () => {
  const frame = (data) => `event: task_activity\ndata: ${JSON.stringify(data)}\n\n`;
  const base = {
    reply_id: ASSISTANT_MESSAGE,
    task_id: 'call-task-1',
    activity_id: taskActivityId(1),
    tool_name: 'query_wardrobe',
    state: 'running',
    order: 0,
  };
  assert.deepEqual(parseReplyStream(frame(base), 'fixture').events, [{ event: 'task_activity', ...base }]);
  for (const tool_name of ['query_wardrobe', 'get_weather']) {
    for (const state of ['running', 'done', 'failed']) {
      const event = parseReplyStream(frame({ ...base, tool_name, state, order: 7 }), 'fixture').events[0];
      assert.equal(event.tool_name, tool_name);
      assert.equal(event.state, state);
      assert.equal(event.order, 7);
    }
  }
  const context = {
    ...base,
    state: 'done',
    title: 'Wardrobe research',
    subagent_type: 'wardrobe_scout',
    description: '😀'.repeat(200),
  };
  const withContext = parseReplyStream(frame(context), 'fixture').events[0];
  assert.equal(withContext.title, 'Wardrobe research');
  assert.equal(withContext.subagent_type, 'wardrobe_scout');
  assert.equal(withContext.description, '😀'.repeat(200));
  assert.equal(parseReplyStream(frame({ ...context, title: '😀'.repeat(200) }), 'fixture').events[0].title.length, 400);

  for (const field of ['reply_id', 'task_id', 'activity_id', 'tool_name', 'state', 'order']) {
    const missing = { ...base };
    delete missing[field];
    assert.throws(() => parseReplyStream(frame(missing), 'fixture'), new RegExp(field), `missing ${field}`);
  }
  for (const tool_name of ['show_wardrobe_images', 'get_weather ', '', null, 42]) {
    assert.throws(() => parseReplyStream(frame({ ...base, tool_name }), 'fixture'), /task_activity\.tool_name/, String(tool_name));
  }
  for (const state of ['complete', 'cancelled', 'queued', '', null]) {
    assert.throws(() => parseReplyStream(frame({ ...base, state }), 'fixture'), /task_activity\.state/, String(state));
  }
  for (const order of [-1, 1.5, '0', null]) {
    assert.throws(() => parseReplyStream(frame({ ...base, order }), 'fixture'), /order is not an integer/, String(order));
  }
  assert.throws(
    () => parseReplyStream(frame({ ...base, activity_id: 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA' }), 'fixture'),
    /activity_id is not a UUID/,
  );
  assert.throws(
    () => parseReplyStream(frame({ ...base, arguments: { query: 'linen' } }), 'fixture'),
    /task_activity carries the unexpected field "arguments"/,
  );
  for (const [field, value, pattern] of [
    ['title', '', /task_activity\.title/],
    ['title', 'x'.repeat(201), /task_activity\.title/],
    ['subagent_type', 'Wardrobe Scout', /task_activity\.subagent_type/],
    ['subagent_type', 'a'.repeat(65), /task_activity\.subagent_type/],
    ['description', 'x'.repeat(201), /task_activity\.description/],
    ['description', '😀'.repeat(201), /task_activity\.description/],
    ['description', null, /task_activity\.description/],
  ]) {
    assert.throws(() => parseReplyStream(frame({ ...base, [field]: value }), 'fixture'), pattern, `${field} invalid`);
  }
});

function previewUuid(index) {
  return `00000000-0000-4000-8000-${index.toString(16).padStart(12, '0')}`;
}

function previewItem(index, overrides = {}) {
  return {
    item_id: previewUuid(index),
    name: `Garment ${index}`,
    image_id: previewUuid(index + 100),
    ...overrides,
  };
}

function previewPartWith(value) {
  return parseMessageView({ ...ASSISTANT, parts: [{ ...ACTION_PART, preview: value }] }, 'fixture').parts[0];
}

test('#563 garment preview is optional ordered data on nonlegacy vto.start only and immutable across states', () => {
  const first = previewItem(1, { name: 'Navy jacket' });
  const second = { ...previewItem(2, { name: 'White tee' }), image_id: first.image_id }; // repeated image is allowed
  const third = previewItem(3, { name: 'Linen shirt' });
  const preview = { items: [first, second, third] };
  const original = structuredClone(preview);
  for (const state of ['open', 'declined', 'allow_intent', 'unknown', 'submitted']) {
    const part = parseMessageView({
      ...ASSISTANT,
      parts: [{ ...ACTION_PART, state, preview }],
    }, 'fixture').parts[0];
    assert.equal(part.type, 'action');
    assert.equal(part.state, state);
    assert.deepEqual(part.preview, preview);
    assert.deepEqual(part.preview.items.map((item) => item.item_id), [first.item_id, second.item_id, third.item_id]);
    assert.equal(part.preview.items[1].image_id, first.image_id);
  }
  assert.deepEqual(preview, original, 'parse never mutates the input snapshot or reorders it');

  // Old cards omit the property and remain fully parseable.
  const oldPart = parseMessageView(ASSISTANT, 'fixture').parts[1];
  assert.deepEqual(oldPart, ACTION_PART);
  assert.equal(Object.hasOwn(oldPart, 'preview'), false);
  // Legacy and wardrobe cards never expose a preview, even when a stray field is present.
  for (const card of [
    { ...ACTION_PART, kind: 'wardrobe.add_item', preview },
    { ...ACTION_PART, state: 'declined', legacy: true, preview },
    { ...ACTION_PART, state: 'submitted', legacy: true, preview },
  ]) {
    const part = parseMessageView({ ...ASSISTANT, parts: [card] }, 'fixture').parts[0];
    assert.equal(part.type, 'action');
    assert.equal(Object.hasOwn(part, 'preview'), false);
  }
});

test('#563 garment preview validates closed shape, ids, name, bytes and tolerantly drops only the preview', () => {
  const valid = { items: [previewItem(1)] };
  assert.deepEqual(previewPartWith(valid).preview, valid);
  const longMultibyte = { items: [previewItem(1, { name: '😀'.repeat(GARMENT_PREVIEW_NAME_MAX_CODE_POINTS) })] };
  assert.deepEqual(previewPartWith(longMultibyte).preview, longMultibyte);
  assert.equal(Array.from(longMultibyte.items[0].name).length, GARMENT_PREVIEW_NAME_MAX_CODE_POINTS);

  const six = Array.from({ length: GARMENT_PREVIEW_MAX_ITEMS + 1 }, (_, index) => previewItem(index + 1));
  const badValues = [
    null, 'preview', [], {},
    { items: null }, { items: [] }, { items: six }, { items: {} },
    { items: [previewItem(1)], url: 'https://signed.example/secret' },
    { items: [previewItem(1)], version: 1 },
    { items: [{ ...previewItem(1), url: 'https://signed.example/secret' }] },
    { items: [{ ...previewItem(1), object_key: 'wardrobe-items/u/i.jpg' }] },
    { items: [{ ...previewItem(1), alt: 'alt copy' }] },
    { items: [{ ...previewItem(1), base64: 'AAAA' }] },
    { items: [{ ...previewItem(1), secret: 'secret' }] },
    { items: [{ item_id: previewItem(1).item_id, name: 'missing image' }] },
    { items: [{ image_id: previewItem(1).image_id, name: 'missing item' }] },
    { items: [{ ...previewItem(1), image_id: null }] },
    { items: [{ ...previewItem(1), item_id: null }] },
    { items: [{ ...previewItem(1), item_id: 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA' }] },
    { items: [{ ...previewItem(1), image_id: 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA' }] },
    { items: [previewItem(1), previewItem(1)] },
    { items: [previewItem(1, { name: '' })] },
    { items: [previewItem(1, { name: 'x'.repeat(GARMENT_PREVIEW_NAME_MAX_CODE_POINTS + 1) })] },
    { items: [previewItem(1, { name: '😀'.repeat(GARMENT_PREVIEW_NAME_MAX_CODE_POINTS + 1) })] },
    { items: [previewItem(1, { name: null })] },
    { items: [previewItem(1, { name: 42 })] },
    { items: [null] },
  ];
  for (const value of badValues) {
    const part = previewPartWith(value);
    assert.equal(part.type, 'action');
    assert.equal(part.action_id, ACTION_PART.action_id);
    assert.equal(part.kind, 'vto.start');
    assert.equal(part.summary, ACTION_PART.summary);
    assert.equal(Object.hasOwn(part, 'preview'), false, JSON.stringify(value));
  }

  // The whole serialized preview is capped at 4,096 UTF-8 bytes. These valid
  // 5×120-code-point fixtures use JSON-escaped controls to hit the exact boundary.
  const namesFor = (codePoints) => Array.from({ length: GARMENT_PREVIEW_MAX_ITEMS }, (_, index) => (
    codePoints.slice(index * GARMENT_PREVIEW_NAME_MAX_CODE_POINTS, (index + 1) * GARMENT_PREVIEW_NAME_MAX_CODE_POINTS).join('')
  ));
  const atCapNames = namesFor([
    ...Array.from({ length: 565 }, () => '\u0001'),
    ...Array.from({ length: 35 }, () => '😀'),
  ]);
  const atCap = { items: atCapNames.map((name, index) => previewItem(index + 1, { name })) };
  assert.equal(Buffer.byteLength(JSON.stringify(atCap), 'utf8'), GARMENT_PREVIEW_MAX_SERIALIZED_UTF8_BYTES);
  assert.deepEqual(previewPartWith(atCap).preview, atCap);

  const overCapNames = namesFor([
    ...Array.from({ length: 33 }, () => '😀'),
    '中',
    ...Array.from({ length: 566 }, () => '\u0001'),
  ]);
  const overCap = { items: overCapNames.map((name, index) => previewItem(index + 1, { name })) };
  assert.equal(Buffer.byteLength(JSON.stringify(overCap), 'utf8'), GARMENT_PREVIEW_MAX_SERIALIZED_UTF8_BYTES + 1);
  const dropped = previewPartWith(overCap);
  assert.equal(dropped.type, 'action');
  assert.equal(dropped.action_id, ACTION_PART.action_id);
  assert.equal(Object.hasOwn(dropped, 'preview'), false);
});

// ---------------------------------------------------------------------------------------------
// #575 delivered-tuple readers: fake APIRequestContext responses, no deployed request.
// ---------------------------------------------------------------------------------------------

const FAKE_SERVICE_URL = 'https://service.example.test';
const FAKE_CLIENT_URL = 'https://client.example.test';
const FAKE_SERVICE_COMMIT = '1111111111111111111111111111111111111111';
const FAKE_IMAGE_DIGEST = `sha256:${'2'.repeat(64)}`;
const FAKE_METADATA_URL = `${FAKE_CLIENT_URL}/build-metadata.json`;
const FAKE_CAPABILITIES_URL = `${FAKE_SERVICE_URL}/chat/capabilities`;

function fakeJsonResponse(body, status = 200) {
  return {
    status: () => status,
    json: async () => body,
  };
}

function fakeServiceHealth(overrides = {}) {
  return {
    status: 'ok',
    service_commit: FAKE_SERVICE_COMMIT,
    image_digest: FAKE_IMAGE_DIGEST,
    minimum_schema_version: 35,
    minimum_client_version: 27,
    ...overrides,
  };
}

function fakeServiceReadyz(overrides = {}) {
  return {
    status: 'ok',
    service_commit: FAKE_SERVICE_COMMIT,
    image_digest: FAKE_IMAGE_DIGEST,
    minimum_schema_version: 35,
    minimum_client_version: 27,
    schema_version: 35,
    dependencies: { database: 'ok' },
    ...overrides,
  };
}

function fakeRequest(routes) {
  const calls = [];
  return {
    calls,
    request: {
      async get(url, options) {
        calls.push({ url: String(url), options });
        const route = routes[String(url)];
        if (!route) throw new Error(`unexpected fake request: ${url}`);
        return route(options);
      },
    },
  };
}

test('#575 Service reader accepts the delivered schema 35 and returns the full Service identity', async () => {
  const { request, calls } = fakeRequest({
    [`${FAKE_SERVICE_URL}/health`]: () => fakeJsonResponse(fakeServiceHealth()),
    [`${FAKE_SERVICE_URL}/readyz`]: () => fakeJsonResponse(fakeServiceReadyz()),
  });
  const deployment = await readServiceDeployment(request, FAKE_SERVICE_URL);
  assert.deepEqual(deployment, {
    serviceCommit: FAKE_SERVICE_COMMIT,
    imageDigest: FAKE_IMAGE_DIGEST,
    minimumClientVersion: 27,
    schemaVersion: 35,
  });
  assert.deepEqual(calls.map((call) => call.url), [
    `${FAKE_SERVICE_URL}/health`,
    `${FAKE_SERVICE_URL}/readyz`,
  ]);
});

test('#575 Service reader refuses schema 34 and 36 with the delivered-schema message', async () => {
  for (const schemaVersion of [34, 36]) {
    // Keep /readyz minimum_schema_version at 35 so the only differing field is
    // schema_version: the reader must read schema_version, not the minimum.
    const { request, calls } = fakeRequest({
      [`${FAKE_SERVICE_URL}/health`]: () => fakeJsonResponse(fakeServiceHealth()),
      [`${FAKE_SERVICE_URL}/readyz`]: () => fakeJsonResponse(fakeServiceReadyz({ schema_version: schemaVersion })),
    });
    await assert.rejects(
      () => readServiceDeployment(request, FAKE_SERVICE_URL),
      (error) => {
        assert.ok(error instanceof Error);
        assert.equal(
          error.message,
          `The Service schema_version is ${schemaVersion}; the delivered Service schema is 35`,
        );
        return true;
      },
    );
    assert.deepEqual(calls.map((call) => call.url), [
      `${FAKE_SERVICE_URL}/health`,
      `${FAKE_SERVICE_URL}/readyz`,
    ]);
  }
});

test('#575 Client resolver refuses compiled 28 and 30 before any capability request, then adopts chat floor 28 at 29', async () => {
  for (const clientVersion of [28, 30]) {
    const { request, calls } = fakeRequest({
      [FAKE_METADATA_URL]: () => fakeJsonResponse({
        schema_version: 3,
        component: 'AnyWear-Client',
        source_commit: '3333333333333333333333333333333333333333',
        built_at: '2027-01-01T00:00:00.000Z',
        client_version: clientVersion,
      }),
    });
    await assert.rejects(
      () => resolveAndAdoptAgentClientVersionFloor(request, FAKE_SERVICE_URL, 'Bearer synthetic', FAKE_CLIENT_URL),
      (error) => {
        assert.ok(error instanceof Error);
        assert.equal(
          error.message,
          `The deployed Client compiled version ${clientVersion} is not the delivered Client compiled version 29`,
        );
        return true;
      },
    );
    // The refusal happens before the capability URL is requested.
    assert.deepEqual(calls.map((call) => call.url), [FAKE_METADATA_URL]);
  }

  const { request, calls } = fakeRequest({
    [FAKE_METADATA_URL]: () => fakeJsonResponse({
      schema_version: 3,
      component: 'AnyWear-Client',
      source_commit: '3333333333333333333333333333333333333333',
      built_at: '2027-01-01T00:00:00.000Z',
      client_version: 29,
    }),
    [FAKE_CAPABILITIES_URL]: () => fakeJsonResponse(CAPABILITIES),
  });
  const floor = await resolveAndAdoptAgentClientVersionFloor(
    request,
    FAKE_SERVICE_URL,
    'Bearer synthetic',
    FAKE_CLIENT_URL,
  );
  assert.equal(floor, 28);
  assert.equal(resolveAgentClientVersionFloor(), 28);
  assert.deepEqual(calls.map((call) => call.url), [FAKE_METADATA_URL, FAKE_CAPABILITIES_URL]);
  const capabilityCall = calls[1];
  assert.equal(capabilityCall.options.headers['X-AnyWear-Client-Version'], '29');
  assert.equal(capabilityCall.options.headers.Authorization, 'Bearer synthetic');
});
