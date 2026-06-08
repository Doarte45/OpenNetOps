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
