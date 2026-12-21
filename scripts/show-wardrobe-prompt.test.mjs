import assert from 'node:assert/strict';
import test from 'node:test';
import { showWardrobeImagePrompt } from '../tests/support/show-wardrobe-prompt.ts';

// The image-exchange scene asks a real model to show one already-seeded wardrobe item. The
// prompt is built from that attempt's seeded itemId and name; this contract pins the whole
// message for two distinct synthetic ids and names. Removing or weakening the exact id, the
// single-item JSON, or any required clause turns this offline check red before a deployed run.

const WOOL_COAT = { id: '7a3ce9f1-2b4d-4e6f-8a90-c1d2e3f40516', name: 'Wool Coat' };
const SILK_SCARF = { id: '0b8d4c2e-6f1a-4d3b-9c7e-2a5f8d1b6c40', name: 'Silk Scarf' };

test('the full Wool Coat prompt is the pinned message with its own seeded id', () => {
  assert.equal(
    showWardrobeImagePrompt(WOOL_COAT),
    'Please call show_wardrobe_images exactly once now with items [{"itemId":"7a3ce9f1-2b4d-4e6f-8a90-c1d2e3f40516"}] to show me the picture of my Wool Coat wardrobe item. This item is already in my wardrobe and that exact itemId is valid, even though this item has not been shown in our conversation before; pass only the itemId (no imageId) because show_wardrobe_images reads it from my wardrobe. Do not look it up or delegate first, do not ask me to confirm, and do not substitute any other item (including the one you just added).',
  );
});

test('the full Silk Scarf prompt is the pinned message with its own seeded id', () => {
  assert.equal(
    showWardrobeImagePrompt(SILK_SCARF),
    'Please call show_wardrobe_images exactly once now with items [{"itemId":"0b8d4c2e-6f1a-4d3b-9c7e-2a5f8d1b6c40"}] to show me the picture of my Silk Scarf wardrobe item. This item is already in my wardrobe and that exact itemId is valid, even though this item has not been shown in our conversation before; pass only the itemId (no imageId) because show_wardrobe_images reads it from my wardrobe. Do not look it up or delegate first, do not ask me to confirm, and do not substitute any other item (including the one you just added).',
  );
});

test('each prompt embeds only the single-item JSON for its own id and has no imageId key', () => {
  for (const item of [WOOL_COAT, SILK_SCARF]) {
    const prompt = showWardrobeImagePrompt(item);
    const itemsJson = `[{"itemId":"${item.id}"}]`;
    assert.ok(prompt.includes(itemsJson), `${item.name}: embeds the single-item JSON ${itemsJson}`);
    const embedded = /with items (\[[^\]]*\])/.exec(prompt)?.[1];
    assert.equal(embedded, itemsJson, `${item.name}: the items argument is the exact single-item JSON`);
    assert.deepEqual(JSON.parse(embedded), [{ itemId: item.id }], `${item.name}: the only item is the seeded itemId`);
    assert.ok(!prompt.includes('"imageId"'), `${item.name}: the embedded JSON carries no imageId key`);
  }
});

test('each prompt states the wardrobe facts, the exactly-once-now call and every prohibition', () => {
  const clauses = [
    'show_wardrobe_images',
    'exactly once now',
    'already in my wardrobe',
    'that exact itemId is valid',
    'has not been shown in our conversation before',
    'pass only the itemId (no imageId)',
    'because show_wardrobe_images reads it from my wardrobe',
    'Do not look it up or delegate first',
    'do not ask me to confirm',
    'do not substitute any other item (including the one you just added)',
  ];
  for (const item of [WOOL_COAT, SILK_SCARF]) {
    const prompt = showWardrobeImagePrompt(item);
    assert.ok(prompt.includes(`my ${item.name} wardrobe item`), `${item.name}: names the seeded item`);
    for (const clause of clauses) {
      assert.ok(prompt.includes(clause), `${item.name}: prompt is missing the required clause: ${clause}`);
    }
  }
});

test('two distinct seeded ids and names produce different prompts with no cross-over', () => {
  const woolCoat = showWardrobeImagePrompt(WOOL_COAT);
  const silkScarf = showWardrobeImagePrompt(SILK_SCARF);
  assert.notEqual(woolCoat, silkScarf);
  assert.ok(woolCoat.includes(WOOL_COAT.id) && woolCoat.includes(WOOL_COAT.name));
  assert.ok(!woolCoat.includes(SILK_SCARF.id) && !woolCoat.includes(SILK_SCARF.name));
  assert.ok(silkScarf.includes(SILK_SCARF.id) && silkScarf.includes(SILK_SCARF.name));
  assert.ok(!silkScarf.includes(WOOL_COAT.id) && !silkScarf.includes(WOOL_COAT.name));
});
