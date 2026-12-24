import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ASSISTANT_CHROME_SELECTOR,
  ASSISTANT_CHROME_SLOTS,
  assistantRootProse,
  normalizeTranscriptWhitespace,
} from '../tests/support/assistant-root-prose.ts';

// #544: assistant transcript checks compare root-owned `.aui-md` prose, never the
// whole-root textContent that interleaves task, reasoning, tool and image chrome.

const FIRST_ROOT_RUN = 'Let me check your wardrobe for the rainy-day look.';
const SECOND_ROOT_RUN = 'I found your navy coat and would style it with the tan scarf.';
const COMMITTED_ROOT_REPLY = `${FIRST_ROOT_RUN} ${SECOND_ROOT_RUN}`;
const REQUIRED_CHROME_SLOTS = [
  'stylist-task',
  'reasoning-root',
  'tool-fallback-root',
  'tool-group-root',
  'anywear-image-activity',
];

const rootProseNode = (text) => ({ text, chromeSlot: null });
const chromeNode = (chromeSlot, text) => ({ text, chromeSlot });

/** The assistant-side condition `expectRenderedTranscript` applies to the normalized reply. */
function committedRootReplyPasses(nodes, expected = COMMITTED_ROOT_REPLY) {
  return assistantRootProse(nodes).includes(normalizeTranscriptWhitespace(expected));
}

test('the shared selector covers exactly the required rich-part chrome slots', () => {
  assert.deepEqual([...ASSISTANT_CHROME_SLOTS], REQUIRED_CHROME_SLOTS);
  assert.equal(
    ASSISTANT_CHROME_SELECTOR,
    REQUIRED_CHROME_SLOTS.map((slot) => `[data-slot="${slot}"]`).join(', '),
  );
});

test('root prose split by every rich-part chrome slot yields and passes the committed reply', () => {
  const nodes = [
    rootProseNode(` \n${FIRST_ROOT_RUN}\t`),
    chromeNode('stylist-task', 'Done: Wardrobe scout\nChild answer: a child-only wardrobe summary.'),
    chromeNode('reasoning-root', 'Reasoning\nPlanning the rainy-day look.'),
    chromeNode('tool-fallback-root', 'Waiting on tool: show_wardrobe_images'),
    chromeNode('tool-group-root', '1 tool call\nUsed tool: task'),
    chromeNode('anywear-image-activity', 'Prada Argyle Short-Sleeve Knit Sweater'),
    rootProseNode(`\n${SECOND_ROOT_RUN}  `),
  ];

  assert.equal(assistantRootProse(nodes), COMMITTED_ROOT_REPLY);
  assert.equal(committedRootReplyPasses(nodes), true);
});

test('missing root prose fails even when every chrome slot is present', () => {
  const onlyChrome = REQUIRED_CHROME_SLOTS.map((slot) => chromeNode(
    slot,
    `${slot} chrome: Reasoning and tool activity that is not the root reply.`,
  ));

  assert.equal(assistantRootProse(onlyChrome), '');
  assert.equal(committedRootReplyPasses(onlyChrome), false);
});

test('incorrect, inserted-extra or missing root prose fails the committed reply check', () => {
  assert.equal(committedRootReplyPasses([
    rootProseNode(FIRST_ROOT_RUN),
    rootProseNode('I found your green coat and would style it with the tan scarf.'),
  ]), false, 'a substituted word in root prose is not the committed reply');
  assert.equal(committedRootReplyPasses([
    rootProseNode(FIRST_ROOT_RUN),
    rootProseNode('An extra root-owned sentence.'),
    rootProseNode(SECOND_ROOT_RUN),
  ]), false, 'extra root prose inside the reply breaks its contiguous text');
  assert.equal(committedRootReplyPasses([rootProseNode(FIRST_ROOT_RUN)]), false,
    'a missing continuation is not the committed reply');
  assert.equal(committedRootReplyPasses([rootProseNode(SECOND_ROOT_RUN)]), false,
    'a missing preamble is not the committed reply');
});

test('chrome text can never satisfy the committed-root-reply assertion', () => {
  const expectedOnlyInChrome = REQUIRED_CHROME_SLOTS.map((slot) => chromeNode(
    slot,
    `${COMMITTED_ROOT_REPLY} (${slot})`,
  ));

  assert.equal(assistantRootProse(expectedOnlyInChrome), '');
  assert.equal(committedRootReplyPasses(expectedOnlyInChrome), false);

  const otherRootWithExpectedChrome = [
    rootProseNode('An unrelated root-owned reply.'),
    ...expectedOnlyInChrome,
  ];
  assert.equal(assistantRootProse(otherRootWithExpectedChrome), 'An unrelated root-owned reply.');
  assert.equal(committedRootReplyPasses(otherRootWithExpectedChrome), false);
});
