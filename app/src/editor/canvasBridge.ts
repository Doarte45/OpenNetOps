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

type FocusNodesFn = (ids: string[]) => void;

let focusNodesFn: FocusNodesFn | null = null;

/** Called by CanvasInner to publish a "bring these nodes into view" action. */
export function registerFocusNodes(fn: FocusNodesFn | null): void {
  focusNodesFn = fn;
}

/** Pan/zoom the canvas so the given nodes are in view, if a canvas is mounted. */
export function focusNodes(ids: string[]): void {
  if (ids.length > 0) focusNodesFn?.(ids);
}
