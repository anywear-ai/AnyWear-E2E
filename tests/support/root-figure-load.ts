/**
 * Pure evidence predicate for the delegated reply's root-image load wait.
 *
 * `renderedRootReplies` reports a figure as `loaded` only when its real `<img>` is
 * `complete` with `naturalWidth > 0`, and `unavailable` when the official
 * `anywear-image-unavailable` (including retry) state is rendered. A missing figure, a
 * figure still in its loading placeholder, or an unavailable/retry figure all fail the
 * positive "eventually loaded" proof. The E2E helper polls the not-loaded state within a
 * bounded wait and fails immediately on the unavailable state; this decision is shared here
 * so the focused tests can cover every outcome without a deployed stack.
 */
export interface RootFigureLoadEvidence {
  readonly loaded: boolean;
  readonly unavailable: boolean;
}

export type RootFigureLoadState = 'loaded' | 'not-loaded' | 'unavailable' | 'missing';

export function rootFigureLoadState(figure: RootFigureLoadEvidence | undefined): RootFigureLoadState {
  if (figure === undefined) return 'missing';
  if (figure.unavailable) return 'unavailable';
  return figure.loaded ? 'loaded' : 'not-loaded';
}

export function rootFigureIsLoaded(figure: RootFigureLoadEvidence | undefined): boolean {
  return rootFigureLoadState(figure) === 'loaded';
}
