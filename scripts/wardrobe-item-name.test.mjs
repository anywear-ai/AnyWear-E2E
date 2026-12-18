import assert from 'node:assert/strict';
import test from 'node:test';
import {
  wardrobeImageCaption,
  wardrobeImageName,
  wardrobeItemLabel,
} from '../tests/support/wardrobe-item-name.ts';

// The delegated scene's seeded item comes from nullable auto-tagging. A named item keeps its
// exact caption/name assertions; null/blank names are valid ready states whose Agent image
// name is '' and whose figure has no caption (or an empty trimmed caption for whitespace).

test('a named item keeps the exact Agent image name and rendered caption', () => {
  assert.equal(wardrobeImageName('Wool Coat'), 'Wool Coat');
  assert.equal(wardrobeImageCaption('Wool Coat'), 'Wool Coat');
  assert.equal(wardrobeItemLabel('Wool Coat', 'Outerwear'), 'Wool Coat');
  // The renderer trims the figcaption text while the Agent passes a string unchanged.
  assert.equal(wardrobeImageName('  Wool Coat  '), '  Wool Coat  ');
  assert.equal(wardrobeImageCaption('  Wool Coat  '), 'Wool Coat');
});

test('a null name is a valid ready item: Agent image name empty, no rendered caption', () => {
  assert.equal(wardrobeImageName(null), '');
  assert.equal(wardrobeImageCaption(null), null);
  assert.equal(wardrobeItemLabel(null, 'Top'), 'Top');
  assert.equal(wardrobeItemLabel(null, null), 'wardrobe item');
});

test('an empty name behaves like null for the Agent image name and caption', () => {
  assert.equal(wardrobeImageName(''), '');
  assert.equal(wardrobeImageCaption(''), null);
  assert.equal(wardrobeItemLabel('', 'Top'), 'Top');
  assert.equal(wardrobeItemLabel('', ''), 'wardrobe item');
});

test('a whitespace-only name stays a string Agent name and renders an empty trimmed caption', () => {
  assert.equal(wardrobeImageName('   '), '   ');
  assert.equal(wardrobeImageCaption('   '), '');
  // The existing fallback expression treats a whitespace string as truthy; it is not invented
  // caption text and the labelled controls still receive the item's own raw name.
  assert.equal(wardrobeItemLabel('   ', 'Top'), '   ');
});
