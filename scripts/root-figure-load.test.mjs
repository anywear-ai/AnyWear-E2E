import assert from 'node:assert/strict';
import test from 'node:test';
import { rootFigureLoadState, rootFigureIsLoaded } from '../tests/support/root-figure-load.ts';

// The root-image load wait must accept only a real loaded image. A loading placeholder may
// be polled until the bounded wait expires, but a missing figure or the official
// unavailable/retry state must never count as loaded.

test('a real loaded image without the unavailable state passes', () => {
  assert.equal(rootFigureLoadState({ loaded: true, unavailable: false }), 'loaded');
  assert.equal(rootFigureIsLoaded({ loaded: true, unavailable: false }), true);
});

test('a missing figure is not loaded', () => {
  assert.equal(rootFigureLoadState(undefined), 'missing');
  assert.equal(rootFigureIsLoaded(undefined), false);
});

test('a figure still in its loading placeholder is not loaded', () => {
  assert.equal(rootFigureLoadState({ loaded: false, unavailable: false }), 'not-loaded');
  assert.equal(rootFigureIsLoaded({ loaded: false, unavailable: false }), false);
});

test('the official unavailable or retry state never passes as loaded', () => {
  assert.equal(rootFigureLoadState({ loaded: false, unavailable: true }), 'unavailable');
  assert.equal(rootFigureIsLoaded({ loaded: false, unavailable: true }), false);
  // Even a contradictory loaded flag cannot mask the rendered unavailable/retry state.
  assert.equal(rootFigureLoadState({ loaded: true, unavailable: true }), 'unavailable');
  assert.equal(rootFigureIsLoaded({ loaded: true, unavailable: true }), false);
});
