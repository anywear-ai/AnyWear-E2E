import assert from 'node:assert/strict';
import test from 'node:test';
import {
  assistantMarkdownAsRenderedText,
  expectedAssistantTranscript,
  normalizeTranscriptWhitespace,
} from '../tests/support/agent-chat.ts';

// #509: canonical history returns one assistant entry per committed root step, while the
// Client's approved same-run coalescing renders a prior run's text steps as ONE committed
// root. expectedAssistantTranscript must therefore produce one expected prior root per run,
// not one per raw history entry, keep distinct runs distinct and leave the parked snapshot
// expectations per message.

const RUN_A = 'run-a';
const RUN_B = 'run-b';
const RUN_CURRENT = 'run-current';

function entry(runId, message) {
  return { runId, message };
}

function assistant(id, content, extra = {}) {
  return { id, role: 'assistant', content, ...extra };
}

function parkedSnapshot(messages) {
  return [{ type: 'MESSAGES_SNAPSHOT', payload: { messages } }];
}

function combinedRendered(texts) {
  return normalizeTranscriptWhitespace(texts.map(assistantMarkdownAsRenderedText).join('\n'));
}

test('one prior run with two root-authored text steps coalesces into one prior root', () => {
  const first = "I'll check your wardrobe for **rainy-date** ideas.";
  const final = 'Your wardrobe currently has one item: [the coat](https://example.test/coat).';
  const transcript = expectedAssistantTranscript({
    historyEntries: [
      entry(RUN_A, assistant('history:run-a:1', first)),
      entry(RUN_A, assistant('history:run-a:2', final)),
    ],
    currentRunId: RUN_CURRENT,
    parkedEvents: [],
  });
  assert.equal(transcript.prior.length, 1);
  assert.deepEqual(transcript.prior[0], {
    text: "I'll check your wardrobe for rainy-date ideas. Your wardrobe currently has one item: the coat.",
    toolCalls: [],
  });
  assert.deepEqual(transcript.ordered, transcript.prior);
});

test('an ordinary one-step prior run remains one prior root', () => {
  const transcript = expectedAssistantTranscript({
    historyEntries: [entry(RUN_A, assistant('history:run-a:1', 'Plain prior reply.'))],
    currentRunId: RUN_CURRENT,
    parkedEvents: [],
  });
  assert.deepEqual(transcript.prior, [{ text: 'Plain prior reply.', toolCalls: [] }]);
});

test('distinct prior runs stay distinct roots in run order', () => {
  const a1 = 'First part of run A.';
  const a2 = 'Second part of run A.';
  const b = 'Run B reply.';
  const transcript = expectedAssistantTranscript({
    historyEntries: [
      entry(RUN_A, assistant('history:run-a:1', a1)),
      entry(RUN_A, assistant('history:run-a:2', a2)),
      entry(RUN_B, assistant('history:run-b:1', b)),
    ],
    currentRunId: RUN_CURRENT,
    parkedEvents: [],
  });
  assert.equal(transcript.prior.length, 2);
  assert.equal(transcript.prior[0].text, combinedRendered([a1, a2]));
  assert.equal(transcript.prior[1].text, b);
});

test('a child-attributed assistant history entry is excluded from the prior root text', () => {
  const first = 'Root preamble.';
  const final = 'Root final answer.';
  const transcript = expectedAssistantTranscript({
    historyEntries: [
      entry(RUN_A, assistant('history:run-a:1', first)),
      entry(RUN_A, assistant('history:run-a:child', 'CHILD_SCOPED_CHATTER', {
        subagentRunId: 'child-run-proof',
      })),
      entry(RUN_A, assistant('history:run-a:2', final)),
    ],
    currentRunId: RUN_CURRENT,
    parkedEvents: [],
  });
  assert.equal(transcript.prior.length, 1);
  assert.equal(transcript.prior[0].text, combinedRendered([first, final]));
  assert.equal(transcript.ordered.some((message) => message.text.includes('CHILD_SCOPED_CHATTER')), false);
});

test('a child-attributed parked snapshot assistant message is excluded from the current signature', () => {
  const transcript = expectedAssistantTranscript({
    historyEntries: [entry(RUN_A, assistant('history:run-a:1', 'Prior root reply.'))],
    currentRunId: RUN_CURRENT,
    parkedEvents: parkedSnapshot([
      assistant('snap-root', 'Current root reply.'),
      assistant('snap-child', 'CHILD_SCOPED_CHATTER', { subagentRunId: 'child-run-proof' }),
    ]),
  });
  assert.deepEqual(transcript.current, [{ text: 'Current root reply.', toolCalls: [] }]);
  assert.equal(transcript.ordered.some((message) => message.text.includes('CHILD_SCOPED_CHATTER')), false);
});

test('ordered tool signatures combine across same-run entries in record order', () => {
  const transcript = expectedAssistantTranscript({
    historyEntries: [
      entry(RUN_A, assistant('history:run-a:1', 'I will check the wardrobe.', {
        toolCalls: [{ id: 'call-task', type: 'function', function: { name: 'task', arguments: '{}' } }],
      })),
      entry(RUN_A, assistant('history:run-a:2', '', {
        toolCalls: [{
          id: 'call-show',
          type: 'function',
          function: { name: 'show_wardrobe_images', arguments: '{}' },
        }],
      })),
    ],
    currentRunId: RUN_CURRENT,
    parkedEvents: [],
  });
  assert.equal(transcript.prior.length, 1);
  assert.deepEqual(transcript.prior[0].toolCalls, ['task', 'show_wardrobe_images']);
  assert.equal(transcript.prior[0].text, 'I will check the wardrobe.');
});

test('current parked snapshot messages keep their per-message signatures after the coalesced prior roots', () => {
  const snapshot = [
    { id: 'snap-user', role: 'user', content: 'Please try it on.' },
    assistant('snap-tool', 'Waiting for approval.', {
      toolCalls: [{ id: 'call-start', type: 'function', function: { name: 'start_vto', arguments: '{}' } }],
    }),
    assistant('snap-final', 'Second parked snapshot message.'),
  ];
  const transcript = expectedAssistantTranscript({
    historyEntries: [
      entry(RUN_A, assistant('history:run-a:1', 'Prior preamble.')),
      entry(RUN_A, assistant('history:run-a:2', 'Prior final.')),
    ],
    currentRunId: RUN_CURRENT,
    parkedEvents: parkedSnapshot(snapshot),
  });
  assert.equal(transcript.prior.length, 1);
  assert.equal(transcript.current.length, 2);
  assert.deepEqual(transcript.current[0], { text: 'Waiting for approval.', toolCalls: ['start_vto'] });
  assert.deepEqual(transcript.current[1], { text: 'Second parked snapshot message.', toolCalls: [] });
  assert.deepEqual(transcript.ordered, [...transcript.prior, ...transcript.current]);
});

test('the current parked tool order comes from replayed root TOOL_CALL_START events, not only the last snapshot', () => {
  const snapshot = [
    assistant('snap-tool', '', {
      toolCalls: [{
        id: 'call-start',
        type: 'function',
        function: { name: 'start_vto', arguments: '{}' },
      }],
    }),
  ];
  const transcript = expectedAssistantTranscript({
    historyEntries: [entry(RUN_A, assistant('history:run-a:1', 'Prior reply.'))],
    currentRunId: RUN_CURRENT,
    parkedEvents: [
      {
        seq: 118016,
        type: 'TOOL_CALL_START',
        payload: { toolCallId: 'call-list', toolCallName: 'list_tryon_candidates' },
      },
      {
        seq: 118022,
        type: 'TOOL_CALL_START',
        payload: { toolCallId: 'call-start', toolCallName: 'start_vto' },
      },
      ...parkedSnapshot(snapshot),
    ],
  });
  assert.deepEqual(transcript.current, [{
    text: '',
    toolCalls: ['list_tryon_candidates', 'start_vto'],
  }]);
  assert.deepEqual(transcript.ordered, [
    { text: 'Prior reply.', toolCalls: [] },
    { text: '', toolCalls: ['list_tryon_candidates', 'start_vto'] },
  ]);
});

test('a child-scoped TOOL_CALL_START is excluded from the current parked root tool order', () => {
  const transcript = expectedAssistantTranscript({
    historyEntries: [],
    currentRunId: RUN_CURRENT,
    parkedEvents: [
      {
        seq: 1,
        type: 'TOOL_CALL_START',
        payload: {
          toolCallId: 'child-call',
          toolCallName: 'query_wardrobe',
          subagentRunId: 'child-run',
        },
      },
      {
        seq: 2,
        type: 'TOOL_CALL_START',
        payload: { toolCallId: 'root-call', toolCallName: 'start_vto' },
      },
      ...parkedSnapshot([assistant('snap-tool', '', {
        toolCalls: [{
          id: 'root-call',
          type: 'function',
          function: { name: 'start_vto', arguments: '{}' },
        }],
      })]),
    ],
  });
  assert.deepEqual(transcript.current[0].toolCalls, ['start_vto']);
});

test('a root task call stays in the replayed expected order while its child-scoped calls are excluded', () => {
  const transcript = expectedAssistantTranscript({
    historyEntries: [],
    currentRunId: RUN_CURRENT,
    parkedEvents: [
      {
        seq: 1,
        type: 'TOOL_CALL_START',
        payload: { toolCallId: 'root-task', toolCallName: 'task' },
      },
      {
        seq: 2,
        type: 'TOOL_CALL_START',
        payload: {
          toolCallId: 'child-call',
          toolCallName: 'query_wardrobe',
          subagentRunId: 'child-run',
        },
      },
      {
        seq: 3,
        type: 'TOOL_CALL_START',
        payload: { toolCallId: 'root-list', toolCallName: 'list_tryon_candidates' },
      },
      {
        seq: 4,
        type: 'TOOL_CALL_START',
        payload: { toolCallId: 'root-start', toolCallName: 'start_vto' },
      },
      ...parkedSnapshot([assistant('snap-tool', '', {
        toolCalls: [{
          id: 'root-start',
          type: 'function',
          function: { name: 'start_vto', arguments: '{}' },
        }],
      })]),
    ],
  });
  assert.deepEqual(transcript.current[0].toolCalls, ['task', 'list_tryon_candidates', 'start_vto']);
});

test('the exact ordered transcript still distinguishes omissions, duplicates, reorders and substitutions', () => {
  const transcript = expectedAssistantTranscript({
    historyEntries: [
      entry(RUN_A, assistant('history:run-a:1', 'Prior part one.')),
      entry(RUN_A, assistant('history:run-a:2', 'Prior part two.')),
      entry(RUN_B, assistant('history:run-b:1', 'Other prior reply.')),
    ],
    currentRunId: RUN_CURRENT,
    parkedEvents: parkedSnapshot([assistant('snap-tool', 'Waiting for approval.')]),
  });
  const ordered = transcript.ordered;
  assert.equal(ordered.length, 3);
  assert.notDeepEqual(ordered.slice(1), ordered, 'an omitted root must not compare equal');
  assert.notDeepEqual([ordered[0], ...ordered], ordered, 'a duplicated root must not compare equal');
  assert.notDeepEqual([ordered[1], ordered[0], ordered[2]], ordered, 'reordered roots must not compare equal');
  assert.notDeepEqual(
    [{ ...ordered[0], text: `${ordered[0].text} substituted` }, ordered[1], ordered[2]],
    ordered,
    'a text substitution must not compare equal',
  );
  assert.notDeepEqual(
    [ordered[0], { ...ordered[1], toolCalls: ['other_tool'] }, ordered[2]],
    ordered,
    'a tool-call substitution must not compare equal',
  );
});

test('GFM table separator rows with outer pipes and alignment colons are structural, while cell text stays', () => {
  const source = [
    '| Variant | Price | Notes |',
    '| :--- | ---: | :---: |',
    '| Rain coat | 120 | warm |',
    '| Light scarf | 18 | soft |',
  ].join('\n');
  const rendered = assistantMarkdownAsRenderedText(source);
  assert.equal(rendered, 'Variant Price Notes Rain coat 120 warm Light scarf 18 soft');
  assert.equal(rendered.includes('---'), false);
});

test('GFM table separator rows without outer pipes and with spaces normalize to visible cell text', () => {
  const source = [
    '  Item  |  Color  ',
    '  :---  |  ---:  ',
    '  Wide coat  |  navy  ',
  ].join('\n');
  assert.equal(assistantMarkdownAsRenderedText(source), 'Item Color Wide coat navy');
  assert.equal(
    assistantMarkdownAsRenderedText(['| Only |', '| --- |', '| cell |'].join('\n')),
    'Only cell',
  );
});

test('GFM tables keep every header and data row while only matching separators are dropped', () => {
  const source = [
    'Lead paragraph with A | B prose.',
    '',
    '| Name | Stock |',
    '| :--- | ---: |',
    '| Coat | 3 |',
    '',
    'Size | Fit',
    '--- | :---:',
    'M | loose',
    '',
    'Tail **text**.',
  ].join('\n');
  assert.equal(
    assistantMarkdownAsRenderedText(source),
    'Lead paragraph with A | B prose. Name Stock Coat 3 Size Fit M loose Tail text.',
  );
});

test('a delimiter-shaped row without a matching table header is not treated as structural', () => {
  assert.equal(assistantMarkdownAsRenderedText('alpha\n--- | ---\nbeta'), 'alpha --- | --- beta');
});

test('headings, lists, quotes and a bare horizontal rule keep the existing rendered-text normalization', () => {
  const source = [
    '# Heading',
    '',
    '- first item',
    '- second item',
    '',
    '---',
    '',
    '1. ordered one',
    '2. ordered two',
    '',
    '> quoted text',
  ].join('\n');
  assert.equal(
    assistantMarkdownAsRenderedText(source),
    'Heading first item second item ordered one ordered two quoted text',
  );
});

test('a child answer with a GFM table has no separator artifacts and matches the rendered cell text', () => {
  const childAnswer = [
    'Here is the wardrobe comparison:',
    '',
    '| Garment | Fit |',
    '| :--- | ---: |',
    '| Coat | loose |',
  ].join('\n');
  const renderedTranscript = 'Here is the wardrobe comparison: Garment Fit Coat loose';
  assert.equal(assistantMarkdownAsRenderedText(childAnswer), renderedTranscript);
  const transcript = expectedAssistantTranscript({
    historyEntries: [entry(RUN_A, assistant('history:run-a:table', childAnswer))],
    currentRunId: RUN_CURRENT,
    parkedEvents: [],
  });
  assert.equal(transcript.prior.length, 1);
  assert.equal(transcript.prior[0].text, renderedTranscript);
  assert.equal(transcript.prior[0].text.includes('---'), false);
});

test('fenced code keeps delimiter-shaped and markdown-looking text literally visible', () => {
  const fencedTable = ['```text', 'a | b', '--- | ---', '```'].join('\n');
  assert.equal(assistantMarkdownAsRenderedText(fencedTable), 'a | b --- | ---');
  assert.equal(
    assistantMarkdownAsRenderedText(['```', '| a | b |', '| --- | --- |', '```'].join('\n')),
    '| a | b | | --- | --- |',
  );
  const fencedMarkdown = [
    '```',
    '# literal heading',
    '**literal emphasis**',
    '`literal code`',
    '```',
  ].join('\n');
  assert.equal(
    assistantMarkdownAsRenderedText(fencedMarkdown),
    '# literal heading **literal emphasis** `literal code`',
  );
});

test('four-space-indented code keeps delimiter-shaped text; a non-code indented row is never a table delimiter', () => {
  assert.equal(
    assistantMarkdownAsRenderedText(['    a | b', '    --- | ---'].join('\n')),
    'a | b --- | ---',
  );
  assert.equal(
    assistantMarkdownAsRenderedText(['Intro.', '', '    a | b', '    --- | ---', '', 'Outro.'].join('\n')),
    'Intro. a | b --- | --- Outro.',
  );
  assert.equal(
    assistantMarkdownAsRenderedText('Lead | text\n    --- | ---'),
    'Lead | text --- | ---',
  );
});

test('escaped pipes are literal cell content and do not shift the GFM table cell count', () => {
  const source = [
    '| A \\| B | C |',
    '| --- | --- |',
    '| x \\| y | z |',
  ].join('\n');
  assert.equal(assistantMarkdownAsRenderedText(source), 'A | B C x | y z');
  assert.equal(assistantMarkdownAsRenderedText('prose \\| pipe'), 'prose | pipe');
});

test('fenced code inside a blockquote stays literal and is not a table', () => {
  const source = [
    '> ```',
    '> a | b',
    '> --- | ---',
    '> ```',
  ].join('\n');
  assert.equal(assistantMarkdownAsRenderedText(source), 'a | b --- | ---');
});

test('fenced code inside a list item stays literal and has no stray fence backtick', () => {
  const source = [
    '- ```',
    '  a | b',
    '  --- | ---',
    '  ```',
  ].join('\n');
  assert.equal(assistantMarkdownAsRenderedText(source), 'a | b --- | ---');
});

test('heading and paragraph pipes are not promoted to a synthetic table', () => {
  assert.equal(assistantMarkdownAsRenderedText('## a | b\n--- | ---'), 'a | b --- | ---');
});

test('list-item paragraph pipes are not promoted to a synthetic table', () => {
  assert.equal(assistantMarkdownAsRenderedText('- a | b\n--- | ---'), 'a | b --- | ---');
});
