import assert from 'node:assert/strict';
import test from 'node:test';
import {
  holdNextResultImage,
  holdOutcomeDetailReads,
  installTrackedRoute,
  trackRouteInvocations,
} from '../tests/support/route-gates.ts';

const tick = () => new Promise((resolve) => setImmediate(resolve));

class FakeRoute {
  constructor(url, { continueGate = null } = {}) {
    this.url = url;
    this.continueGate = continueGate;
    this.handled = false;
    this.continues = 0;
    this.fallbackContinues = 0;
    this.currentHandler = null;
  }

  request() {
    return { method: () => 'GET', url: () => this.url };
  }

  async continue(options = {}) {
    if (this.handled) throw new Error('Route is already handled!');
    this.handled = true;
    this.currentHandler = null;
    this.continues += 1;
    if (options.isFallback === true) this.fallbackContinues += 1;
    if (this.continueGate !== null) await this.continueGate;
  }
}

/**
 * Models Playwright 1.62's route lifecycle: page.unroute() auto-continues an
 * in-flight route while the removed handler is still its current handler.
 */
class FakePage {
  constructor() {
    this.handler = null;
    this.unrouteCalls = 0;
    this.routes = [];
  }

  async route(_pattern, handler) {
    this.handler = handler;
  }

  dispatch(route) {
    if (this.handler === null) throw new Error('No fake route handler is installed');
    route.currentHandler = this.handler;
    this.routes.push(route);
    return Promise.resolve().then(() => this.handler(route));
  }

  async unroute(_pattern, handler) {
    this.unrouteCalls += 1;
    for (const route of [...this.routes]) {
      if (route.currentHandler === handler) await route.continue({ isFallback: true });
    }
    if (this.handler === handler) this.handler = null;
  }
}

test('route invocation tracker waits for every active handler before continuing', async () => {
  const gates = [];
  const handled = [];
  const tracker = trackRouteInvocations(async (route) => {
    await new Promise((resolve) => { gates.push(resolve); });
    handled.push(route);
  });
  const first = tracker.handler('one');
  const second = tracker.handler('two');
  await tick();
  assert.equal(gates.length, 2);

  let idle = false;
  const waited = tracker.waitForIdle().then(() => { idle = true; });
  await tick();
  assert.equal(idle, false, 'waitForIdle is still waiting for both active invocations');
  gates[0]();
  await tick();
  assert.equal(idle, false, 'waitForIdle does not return after only one invocation settles');
  gates[1]();
  await Promise.all([first, second, waited]);
  assert.equal(idle, true);
  assert.deepEqual(handled, ['one', 'two']);
});

test('route invocation tracker surfaces a failed handler after active invocations settle', async () => {
  const tracker = trackRouteInvocations(async () => {
    throw new Error('route handler failed');
  });
  const invocation = tracker.handler('failing');
  await assert.rejects(invocation, /route handler failed/);
  await assert.rejects(tracker.waitForIdle(), /route handler failed/);
});

test('holdNextResultImage dispose releases and awaits the single continue before unroute', async () => {
  const page = new FakePage();
  const gate = await holdNextResultImage(page);
  const route = new FakeRoute('https://signed.example/outfit-generations/user/outfit/gen/execution-1.png?X-Amz-Signature=signed');
  const invocation = page.dispatch(route);
  await tick();
  assert.equal(gate.heldUrl(), route.url);

  // No release() call here: dispose() itself must release the gate, wait for
  // the paused handler's one route.continue() to settle, and only then unroute.
  const disposing = gate.dispose();
  assert.equal(page.unrouteCalls, 0, 'unroute is never called while the handler is still paused');
  await Promise.all([invocation, disposing]);
  assert.equal(route.continues, 1, 'exactly one continue is issued');
  assert.equal(route.fallbackContinues, 0, 'Playwright never auto-continues a removed in-flight handler');
  assert.equal(page.unrouteCalls, 1, 'unroute runs once, after the handler settles');

  await gate.dispose();
  await gate.release();
  assert.equal(page.unrouteCalls, 1, 'idempotent dispose/release does not unroute twice');
});

test('holdOutcomeDetailReads releases all simultaneous held GETs with one continue each', async () => {
  const page = new FakePage();
  const firstId = '11111111-1111-4111-8111-111111111111';
  const secondId = '22222222-2222-4222-8222-222222222222';
  const gate = await holdOutcomeDetailReads(page, [firstId, secondId]);
  const first = new FakeRoute(`https://service.example/vto/generations/${firstId}`);
  const second = new FakeRoute(`https://service.example/vto/generations/${secondId}`);
  const firstInvocation = page.dispatch(first);
  const secondInvocation = page.dispatch(second);
  await tick();
  assert.equal(gate.held(), 2);

  gate.release();
  const disposed = gate.dispose();
  await Promise.all([firstInvocation, secondInvocation, disposed]);
  assert.equal(first.continues, 1);
  assert.equal(second.continues, 1);
  assert.equal(first.fallbackContinues, 0);
  assert.equal(second.fallbackContinues, 0);
  assert.equal(page.unrouteCalls, 1);
  await gate.dispose();
  assert.equal(page.unrouteCalls, 1, 'abandoning a second dispose is a no-op');
});

test('installTrackedRoute dispose waits for an active handler promise before unroute', async () => {
  const page = new FakePage();
  let releaseContinue;
  const continueGate = new Promise((resolve) => { releaseContinue = resolve; });
  const route = new FakeRoute('https://service.example/route-target', { continueGate });
  const handle = await installTrackedRoute(page, /route-target$/, async (routed) => {
    await routed.continue();
  });
  const invocation = page.dispatch(route);
  await tick();
  assert.equal(route.handled, true);
  assert.equal(route.continues, 1);
  const disposing = handle.dispose();
  await tick();
  assert.equal(page.unrouteCalls, 0, 'dispose waits for the handler and its pending continue promise');
  releaseContinue();
  await Promise.all([invocation, disposing]);
  assert.equal(page.unrouteCalls, 1);
  assert.equal(route.continues, 1);
  assert.equal(route.fallbackContinues, 0);
});
