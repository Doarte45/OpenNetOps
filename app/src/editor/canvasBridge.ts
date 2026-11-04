// Tiny bridge so code outside the ReactFlow provider (e.g. the command
// palette assembled in App.tsx) can trigger viewport actions that require
// the `useReactFlow` hook. CanvasInner registers its callback on mount;
// callers invoke the latest registered function.

type FitViewFn = () => void;

let fitViewFn: FitViewFn | null = null;

/** Called by CanvasInner to publish its fitView implementation. */
export function registerFitView(fn: FitViewFn | null): void {
  fitViewFn = fn;
}

/** Fit the canvas viewport to the current nodes, if a canvas is mounted. */
export function fitView(): void {
  fitViewFn?.();
}

/** Returns how long (ms) the viewport will be moving — 0 if it stayed put. */
export interface FocusOptions {
  /** Only pan, never zoom — and only if the nodes fit at the current zoom. */
  panOnly?: boolean;
}
type FocusNodesFn = (ids: string[], opts?: FocusOptions) => number;

let focusNodesFn: FocusNodesFn | null = null;

/** Called by CanvasInner to publish a "bring these nodes into view" action. */
export function registerFocusNodes(fn: FocusNodesFn | null): void {
  focusNodesFn = fn;
}

/** Bring the given nodes into view if they aren't already, if a canvas is
 *  mounted. Returns how long the viewport will be moving (0 if it didn't). */
export function focusNodes(ids: string[], opts?: FocusOptions): number {
  if (ids.length === 0) return 0;
  return focusNodesFn?.(ids, opts) ?? 0;
}
