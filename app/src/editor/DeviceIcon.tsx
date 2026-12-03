import type { SymbolKind } from "./symbols";
import { useTheme } from "../theme/theme";

/** A device kind's icon, drawn for the theme on screen. */
export function DeviceIcon({ sym, alt = "", className }: { sym: SymbolKind; alt?: string; className?: string }) {
  const theme = useTheme();
  return <img className={className} src={sym.symbol[theme]} alt={alt} draggable={false} />;
}
