import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AGENT_RUN_PAGE_MAX_PAGES,
  AgentRunPageFailure,
  adoptAgentClientVersionFloorForOfflineTest,
  protocolRunsOf,
  readAgentRunPage,
  wireEventsOf,
} from '../tests/support/agent-chat.ts';

const SERVICE_URL = 'https://service.example.test/base';
const SERVICE_ORIGIN = 'https://service.example.test';
const RUN_ID = '1271d7d2-454b-4c6b-bb54-c2bea450f8bf';
const PROTOCOL_RUN_ID = `${RUN_ID}#0`;
const THREAD_ID = 'thread-535';
const HEADERS = {
  Authorization: 'Bearer deterministic-test-token',
  'X-AnyWear-Client-Version': '1',
};
// This unit test's fake request context is not the deployed Agent: adopt the exact floor the
// test headers already present instead of resolving a live native_thread_tree capability.
adoptAgentClientVersionFloorForOfflineTest(1);
const CREATED_AT = '2026-12-23T14:38:02.400Z';

function pageEvent(seq, type, fields = {}, anywear = {}) {
  return {
    seq,
    kind: type,
    child_run_id: null,
    payload: {
      type,
      ...fields,
      metadata: { anywear: { seq, ...anywear } },
    },
    created_at: CREATED_AT,
  };
}

function runPage(events, lastSeq, options = {}) {
  const { status = 'running', terminal = false, continuation } = options;
  return {
    run_id: RUN_ID,
    status,
    terminal,
    last_seq: lastSeq,
    events,
    replacement: { version: 1, kind: 'ordinary', target: null },
    ...(continuation === undefined ? {} : { continuation }),
  };
}

function fakeRequest(pages) {
  const calls = [];
  let index = 0;
  return {
    calls,
    async get(url, options) {
      calls.push({ url, headers: options.headers, accept: options.headers.Accept, timeout: options.timeout });
      if (index >= pages.length) {
        throw new Error(`Unexpected request ${calls.length}: GET ${url}`);
      }
      const body = pages[index];
      index += 1;
      return {
        status: () => 200,
        headers: () => ({ 'content-type': 'application/json' }),
        json: async () => body,
      };
    },
  };
}

function pageURL(afterSeq) {
  return `${SERVICE_ORIGIN}/chat/runs/${RUN_ID}/events?after_seq=${afterSeq}`;
}

async function assertNamedContinuationFailure(request, pattern) {
  await assert.rejects(
    () => readAgentRunPage(request, SERVICE_URL, RUN_ID, HEADERS),
    (error) => {
      assert.ok(error instanceof AgentRunPageFailure);
      assert.equal(error.name, 'AgentRunPageFailure');
      assert.match(error.message, pattern);
      return true;
    },
  );
}

/** Page 1 stops at a TEXT_MESSAGE_CONTENT under the byte bound; page 2 carries the terminator. */
function byteLimitedFirstPage() {
  return runPage([
    pageEvent(10, 'RUN_STARTED', { runId: PROTOCOL_RUN_ID, threadId: THREAD_ID }),
    pageEvent(11, 'TEXT_MESSAGE_START', { messageId: 'message-535', role: 'assistant' }),
    pageEvent(12, 'TEXT_MESSAGE_CONTENT', { messageId: 'message-535', delta: 'First page, ' }),
  ], 12, {
    status: 'succeeded',
    terminal: true,
    continuation: { reason: 'byte_limit', next_seq: 13, accept: 'application/json' },
  });
}

function byteLimitedSecondPage() {
  return runPage([
    pageEvent(13, 'TEXT_MESSAGE_CONTENT', { messageId: 'message-535', delta: 'second page.' }),
    pageEvent(14, 'TEXT_MESSAGE_END', { messageId: 'message-535' }),
    pageEvent(15, 'RUN_FINISHED', {
      threadId: THREAD_ID,
      runId: PROTOCOL_RUN_ID,
      outcome: { type: 'success' },
    }, { status: 'succeeded' }),
  ], 15, { status: 'succeeded', terminal: true });
}

test('follows a byte_limit continuation at last_seq and reconstructs one closed protocol run', async () => {
  const request = fakeRequest([byteLimitedFirstPage(), byteLimitedSecondPage()]);

  const page = await readAgentRunPage(request, SERVICE_URL, RUN_ID, HEADERS);

  assert.equal(request.calls.length, 2);
  assert.equal(request.calls[0].url, pageURL(0));
  assert.equal(request.calls[1].url, pageURL(12));
  assert.deepEqual(request.calls.map((call) => call.accept), ['application/json', 'application/json']);
  assert.equal(request.calls[0].headers.Authorization, HEADERS.Authorization);
  assert.equal(request.calls[0].headers['X-AnyWear-Client-Version'], HEADERS['X-AnyWear-Client-Version']);
  assert.equal(request.calls[0].timeout, 30_000);

  assert.equal(page.runId, RUN_ID);
  assert.equal(page.status, 'succeeded');
  assert.equal(page.terminal, true);
  assert.equal(page.lastSeq, 15);
  assert.deepEqual(page.events.map((event) => event.seq), [10, 11, 12, 13, 14, 15]);
  assert.deepEqual(page.events.map((event) => event.kind), [
    'RUN_STARTED',
    'TEXT_MESSAGE_START',
    'TEXT_MESSAGE_CONTENT',
    'TEXT_MESSAGE_CONTENT',
    'TEXT_MESSAGE_END',
    'RUN_FINISHED',
  ]);
  // The first page ends at a TEXT_MESSAGE_CONTENT and the read does not stop there.
  assert.equal(page.events[2].kind, 'TEXT_MESSAGE_CONTENT');

  const runs = protocolRunsOf(RUN_ID, wireEventsOf(page));
  assert.equal(runs.length, 1);
  assert.equal(runs[0].runId, PROTOCOL_RUN_ID);
  assert.equal(runs[0].threadId, THREAD_ID);
  assert.equal(runs[0].attempt, 0);
  assert.deepEqual(runs[0].events.map((event) => event.seq), [10, 11, 12, 13, 14, 15]);
  assert.equal(runs[0].terminator.type, 'RUN_FINISHED');
  assert.equal(runs[0].terminator.seq, 15);
});

test('a non-zero afterSeq reads from that cursor through the end and event_limit resumes at last_seq', async () => {
  const request = fakeRequest([
    runPage([
      pageEvent(20, 'TEXT_MESSAGE_CONTENT', { messageId: 'message-535', delta: 'from the cursor, ' }),
    ], 20, {
      status: 'succeeded',
      terminal: true,
      continuation: { reason: 'event_limit', next_seq: 21, accept: 'application/json' },
    }),
    runPage([
      pageEvent(21, 'TEXT_MESSAGE_CONTENT', { messageId: 'message-535', delta: 'through the terminator.' }),
      pageEvent(22, 'RUN_FINISHED', {
        threadId: THREAD_ID,
        runId: PROTOCOL_RUN_ID,
        outcome: { type: 'success' },
      }, { status: 'succeeded' }),
    ], 22, { status: 'succeeded', terminal: true }),
  ]);

  const page = await readAgentRunPage(request, SERVICE_URL, RUN_ID, HEADERS, 19);

  assert.equal(request.calls.length, 2);
  assert.equal(request.calls[0].url, pageURL(19));
  assert.equal(request.calls[1].url, pageURL(20));
  assert.deepEqual(request.calls.map((call) => call.accept), ['application/json', 'application/json']);
  assert.equal(page.status, 'succeeded');
  assert.equal(page.terminal, true);
  assert.equal(page.lastSeq, 22);
  assert.deepEqual(page.events.map((event) => event.seq), [20, 21, 22]);
});

const malformedContinuations = [
  {
    label: 'an unknown reason',
    continuation: { reason: 'journal_limit', next_seq: 13, accept: 'application/json' },
    pattern: /continuation reason "journal_limit"/,
  },
  {
    label: 'a next_seq equal to last_seq',
    continuation: { reason: 'event_limit', next_seq: 12, accept: 'application/json' },
    pattern: /next_seq 12 for last_seq 12.*must be greater than last_seq/,
  },
  {
    label: 'a next_seq below last_seq',
    continuation: { reason: 'byte_limit', next_seq: 11, accept: 'application/json' },
    pattern: /next_seq 11 for last_seq 12.*must be greater than last_seq/,
  },
  {
    label: 'a missing next_seq',
    continuation: { reason: 'byte_limit', accept: 'application/json' },
    pattern: /next_seq undefined for last_seq 12/,
  },
  {
    label: 'an event_limit accept that asks for SSE',
    continuation: { reason: 'event_limit', next_seq: 13, accept: 'text/event-stream' },
    pattern: /accept "text\/event-stream" for reason event_limit; expected application\/json/,
  },
  {
    label: 'a byte_limit accept that asks for SSE',
    continuation: { reason: 'byte_limit', next_seq: 13, accept: 'text/event-stream' },
    pattern: /accept "text\/event-stream" for reason byte_limit; expected application\/json/,
  },
  {
    label: 'an event_too_large accept that asks for JSON',
    continuation: { reason: 'event_too_large', next_seq: 13, accept: 'application/json' },
    pattern: /accept "application\/json" for reason event_too_large; expected text\/event-stream/,
  },
  {
    label: 'a missing accept',
    continuation: { reason: 'byte_limit', next_seq: 13 },
    pattern: /accept undefined for reason byte_limit; expected application\/json/,
  },
  {
    label: 'a continuation that is not an object',
    continuation: 'application/json',
    pattern: /continuation that is not an object/,
  },
];

for (const { label, continuation, pattern } of malformedContinuations) {
  test(`rejects ${label} as a named continuation failure`, async () => {
    const request = fakeRequest([runPage([], 12, { continuation })]);

    await assertNamedContinuationFailure(request, pattern);

    assert.equal(request.calls.length, 1);
  });
}

test('rejects a stalled continuation whose page advances no cursor', async () => {
  const request = fakeRequest([
    runPage([], 0, {
      status: 'succeeded',
      terminal: true,
      continuation: { reason: 'byte_limit', next_seq: 1, accept: 'application/json' },
    }),
  ]);

  await assertNamedContinuationFailure(request, /did not make progress.*after_seq=0/);

  assert.equal(request.calls.length, 1);
});

test('rejects a repeated last_seq cursor instead of looping', async () => {
  const request = fakeRequest([
    runPage([
      pageEvent(12, 'TEXT_MESSAGE_CONTENT', { messageId: 'message-535', delta: 'first page' }),
    ], 12, {
      continuation: { reason: 'byte_limit', next_seq: 13, accept: 'application/json' },
    }),
    runPage([], 12, {
      continuation: { reason: 'byte_limit', next_seq: 13, accept: 'application/json' },
    }),
  ]);

  await assertNamedContinuationFailure(request, /did not make progress.*after_seq=12/);

  assert.equal(request.calls.length, 2);
  assert.equal(request.calls[0].url, pageURL(0));
  assert.equal(request.calls[1].url, pageURL(12));
});

test('refuses event_too_large by name instead of treating its empty page as the end', async () => {
  const request = fakeRequest([
    runPage([], 12, {
      status: 'succeeded',
      terminal: true,
      continuation: { reason: 'event_too_large', next_seq: 13, accept: 'text/event-stream' },
    }),
  ]);

  await assert.rejects(
    () => readAgentRunPage(request, SERVICE_URL, RUN_ID, HEADERS, 12),
    (error) => {
      assert.ok(error instanceof AgentRunPageFailure);
      assert.equal(error.name, 'AgentRunPageFailure');
      assert.match(error.message, /event_too_large/);
      assert.match(error.message, /Accept: text\/event-stream/);
      assert.match(error.message, /SSE/);
      assert.match(error.message, /does not support/);
      return true;
    },
  );

  assert.equal(request.calls.length, 1);
  assert.equal(request.calls[0].url, pageURL(12));
  assert.equal(request.calls[0].accept, 'application/json');
});

test('raises a named failure when continuation paging reaches its bound', async () => {
  const pages = Array.from({ length: AGENT_RUN_PAGE_MAX_PAGES + 5 }, (_, index) => {
    const lastSeq = index + 1;
    return runPage([], lastSeq, {
      status: 'running',
      terminal: false,
      continuation: { reason: 'byte_limit', next_seq: lastSeq + 1, accept: 'application/json' },
    });
  });
  const request = fakeRequest(pages);

  await assertNamedContinuationFailure(request, new RegExp(`${AGENT_RUN_PAGE_MAX_PAGES}-page bound`));

  assert.equal(request.calls.length, AGENT_RUN_PAGE_MAX_PAGES);
});
