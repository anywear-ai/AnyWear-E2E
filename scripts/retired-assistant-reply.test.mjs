import assert from 'node:assert/strict';
import test from 'node:test';
import { assistantHistoryPresentsRetiredReply } from '../tests/support/retired-assistant-reply.ts';

// #546: successful leaf Retry replaces only the newest assistant reply and reuses its parent
// user prompt. The retained canonical user occurrence keeps the retired run id in its `runId`
// and `occurrenceId`; only non-user (assistant-owned) entries are retired-reply evidence.

const FIRST_RUN = 'first-run';
const RETIRED_RUN = 'retired-run';
const RETRY_RUN = 'retry-run';
const FIRST_REPLY = 'FIRST-FERN-528';
const RETIRED_REPLY = 'SECOND-MAPLE-528';
const RETRY_REPLY = 'SECOND-MAPLE-528';

function userEntry(runId, content) {
  return {
    runId,
    occurrenceId: `user:${runId}:0`,
    message: { id: `user:${runId}:0`, role: 'user', content },
  };
}

function assistantEntry(runId, content) {
  return {
    runId,
    message: { id: `history:${runId}:1`, role: 'assistant', content },
  };
}

function activityEntry(runId) {
  return {
    runId,
    message: {
      id: `activity:${runId}:1`,
      role: 'activity',
      activityType: 'anywear.image',
      content: { version: 1, images: [] },
    },
  };
}

/** The successful Retry history from Beta run 51594704718: only the user prompt keeps RETIRED_RUN. */
function historyAfterRetry(extraEntries = []) {
  return {
    entries: [
      userEntry(FIRST_RUN, 'Remember FIRST-FERN-528. Reply with exactly that token and nothing else.'),
      assistantEntry(FIRST_RUN, FIRST_REPLY),
      userEntry(RETIRED_RUN, 'Remember SECOND-MAPLE-528. Reply with exactly that token and nothing else.'),
      assistantEntry(RETRY_RUN, RETRY_REPLY),
      ...extraEntries,
    ],
  };
}

const retired = {
  runId: RETIRED_RUN,
  replyText: RETIRED_REPLY,
  survivingReplyTexts: [FIRST_REPLY, RETRY_REPLY],
};

test('only the retained user prompt carrying the retired run id passes', () => {
  const history = historyAfterRetry();
  // The old whole-history substring check false-failed on exactly these valid entries.
  assert.equal(JSON.stringify(history.entries).includes(RETIRED_RUN), true);
  assert.equal(history.entries[2].occurrenceId, `user:${RETIRED_RUN}:0`);
  assert.equal(assistantHistoryPresentsRetiredReply(history, retired), false);
});

test('a replacement assistant reply that repeats the retired token passes', () => {
  assert.equal(RETRY_REPLY, RETIRED_REPLY);
  // Without the surviving-reply explanation the same text is retired-reply evidence.
  assert.equal(assistantHistoryPresentsRetiredReply(historyAfterRetry(), {
    ...retired,
    survivingReplyTexts: [FIRST_REPLY],
  }), true);
  assert.equal(assistantHistoryPresentsRetiredReply(historyAfterRetry(), retired), false);
});

test('an assistant entry that still carries the retired run id fails', () => {
  const history = historyAfterRetry([assistantEntry(RETIRED_RUN, 'A visible replacement reply.')]);
  assert.equal(assistantHistoryPresentsRetiredReply(history, retired), true);
});

test('an assistant entry that still names the retired run in its message id fails', () => {
  const forgedReply = assistantEntry(RETRY_RUN, RETRY_REPLY);
  forgedReply.message.id = `history:${RETIRED_RUN}:1`;
  assert.equal(assistantHistoryPresentsRetiredReply(historyAfterRetry([forgedReply]), retired), true);
});

test('an activity or other assistant-owned representation naming the retired run id fails', () => {
  const history = historyAfterRetry([activityEntry(RETIRED_RUN)]);
  assert.equal(assistantHistoryPresentsRetiredReply(history, retired), true);
});

test('retired assistant content distinct from every surviving reply fails', () => {
  const history = {
    entries: [
      userEntry(FIRST_RUN, 'Remember FIRST-FERN-528. Reply with exactly that token and nothing else.'),
      assistantEntry(FIRST_RUN, FIRST_REPLY),
      userEntry(RETIRED_RUN, 'Remember SECOND-MAPLE-528. Reply with exactly that token and nothing else.'),
      assistantEntry(RETRY_RUN, 'An obsolete reply that no surviving reply repeats.'),
    ],
  };
  assert.equal(assistantHistoryPresentsRetiredReply(history, {
    runId: RETIRED_RUN,
    replyText: 'An obsolete reply that no surviving reply repeats.',
    survivingReplyTexts: [FIRST_REPLY, 'A distinct replacement reply.'],
  }), true);
});

test('assistant markdown is compared as its rendered text', () => {
  const history = {
    entries: [
      userEntry(FIRST_RUN, 'A prompt.'),
      assistantEntry(FIRST_RUN, FIRST_REPLY),
      userEntry(RETIRED_RUN, 'Another prompt.'),
      assistantEntry(RETRY_RUN, 'An **obsolete** reply.'),
    ],
  };
  assert.equal(assistantHistoryPresentsRetiredReply(history, {
    runId: RETIRED_RUN,
    replyText: 'An obsolete reply.',
    survivingReplyTexts: [FIRST_REPLY, 'A distinct replacement reply.'],
  }), true);
});
