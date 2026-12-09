// The app's device icons in both themes. The app draws them in dark colors and
// recolors them for light (app/src/editor/symbols.ts); the page shows the one
// that matches its theme through the .on-dark / .on-light classes.
import { symbolByKind } from "../../app/src/editor/symbols";

export function symbol(kind: string): { dark: string; light: string } {
  const sym = symbolByKind(kind);
  if (!sym) throw new Error(`No device symbol "${kind}" in app/src/editor/symbols.ts`);
  return sym.symbol;
}
