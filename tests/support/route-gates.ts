import type { Page, Route } from '@playwright/test';

export interface TrackedRouteInvocations<RouteType> {
  readonly handler: (route: RouteType) => Promise<void>;
  readonly waitForIdle: () => Promise<void>;
}

/**
 * Track every invocation of a route handler until its returned promise settles.
 * Playwright 1.62's page.unroute() auto-continues an in-flight route whose
 * current handler is removed. Waiting for all invocations before unroute avoids
 * that fallback racing the handler's own route.continue()/fulfill().
 */
export function trackRouteInvocations<RouteType>(
  handler: (route: RouteType) => Promise<void>,
): TrackedRouteInvocations<RouteType> {
  const active = new Set<Promise<void>>();
  let failure: { readonly error: unknown } | null = null;
  const waitForIdle = async (): Promise<void> => {
    while (active.size > 0) await Promise.allSettled([...active]);
    if (failure !== null) {
      const { error } = failure;
      failure = null;
      throw error;
    }
  };
  const wrapped = (route: RouteType): Promise<void> => {
    const invocation = Promise.resolve().then(() => handler(route));
    active.add(invocation);
    void invocation.then(
      () => { active.delete(invocation); },
      (error: unknown) => {
        active.delete(invocation);
        if (failure === null) failure = { error };
      },
    );
    return invocation;
  };
  return { handler: wrapped, waitForIdle };
}

export interface TrackedRouteHandle {
  readonly dispose: () => Promise<void>;
}

/**
 * Register a route handler whose dispose() waits for every current handler
 * invocation to settle before calling page.unroute(). Disposal is idempotent.
 */
export async function installTrackedRoute(
  page: Page,
  pattern: string | RegExp,
  handler: (route: Route) => Promise<void>,
): Promise<TrackedRouteHandle> {
  const tracked = trackRouteInvocations(handler);
  await page.route(pattern, tracked.handler);
  let disposed: Promise<void> | null = null;
  return {
    dispose: () => {
      if (disposed !== null) return disposed;
      disposed = (async () => {
        try {
          await tracked.waitForIdle();
        } finally {
          await page.unroute(pattern, tracked.handler);
        }
      })();
      return disposed;
    },
  };
}

export interface OutcomeReadGate {
  readonly held: () => number;
  readonly release: () => void;
  readonly dispose: () => Promise<void>;
}

/**
 * Hold matching generation-detail GETs before they reach Service, so reload/
 * default pre-load UI can be observed. Multiple simultaneous held requests are
 * supported. release() only opens the gate; dispose() releases, waits for every
 * handler invocation (and its single route.continue) to settle, then unroutes.
 */
export async function holdOutcomeDetailReads(
  page: Page,
  generationIds: readonly string[],
): Promise<OutcomeReadGate> {
  const ids = new Set(generationIds);
  const pattern = /\/vto\/generations\/[0-9a-f-]{36}(?:\?.*)?$/;
  let releaseAll!: () => void;
  const gate = new Promise<void>((resolve) => { releaseAll = resolve; });
  let released = false;
  let held = 0;
  const release = (): void => {
    if (released) return;
    released = true;
    releaseAll();
  };
  const tracked = trackRouteInvocations(async (route: Route): Promise<void> => {
    if (route.request().method() !== 'GET') {
      await route.continue();
      return;
    }
    const id = new URL(route.request().url()).pathname.split('/').pop() ?? '';
    if (!ids.has(id)) {
      await route.continue();
      return;
    }
    held += 1;
    if (!released) await gate;
    await route.continue();
  });
  await page.route(pattern, tracked.handler);
  let disposed: Promise<void> | null = null;
  const dispose = (): Promise<void> => {
    if (disposed !== null) return disposed;
    disposed = (async () => {
      release();
      try {
        await tracked.waitForIdle();
      } finally {
        await page.unroute(pattern, tracked.handler);
      }
    })();
    return disposed;
  };
  return { held: () => held, release, dispose };
}

export interface ResultImageGate {
  readonly heldUrl: () => string | null;
  readonly release: () => void;
  readonly dispose: () => Promise<void>;
}

/**
 * Hold the first real result-image GET (the actual bytes) so collapse-before-
 * load is distinguishable. Later image requests continue without waiting.
 */
export async function holdNextResultImage(page: Page): Promise<ResultImageGate> {
  const pattern = /\/outfit-generations\//;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let released = false;
  let heldUrl: string | null = null;
  let holding = true;
  const releaseGate = (): void => {
    if (released) return;
    released = true;
    release();
  };
  const tracked = trackRouteInvocations(async (route: Route): Promise<void> => {
    if (!holding) {
      await route.continue();
      return;
    }
    holding = false;
    heldUrl = route.request().url();
    if (!released) await gate;
    await route.continue();
  });
  await page.route(pattern, tracked.handler);
  let disposed: Promise<void> | null = null;
  const dispose = (): Promise<void> => {
    if (disposed !== null) return disposed;
    disposed = (async () => {
      releaseGate();
      try {
        await tracked.waitForIdle();
      } finally {
        await page.unroute(pattern, tracked.handler);
      }
    })();
    return disposed;
  };
  return { heldUrl: () => heldUrl, release: releaseGate, dispose };
}
