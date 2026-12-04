import { create } from "zustand";

/** How long a node keeps the focus pulse class (matches the `.focus-ring.pulse` animation in styles/06-motion.css). */
const PULSE_MS = 900;

/** Transient emphasis on canvas nodes driven from outside the canvas — chat
 *  entity chips softly highlight what they point at on hover and pulse it on
 *  click, so you can find a device without the camera having to move. */
interface CanvasHighlightState {
  /** Nodes under a hovered entity chip. */
  hovered: string[];
  /** Nodes currently pulsing. `nonce` restarts the animation on a repeat click. */
  pulse: { ids: string[]; nonce: number } | null;
  setHovered(ids: string[]): void;
  /** Pulse `ids` after `delayMs` — e.g. once a pan has settled. */
  pulseNodes(ids: string[], delayMs?: number): void;
}

let pulseTimers: ReturnType<typeof setTimeout>[] = [];

export const useCanvasHighlight = create<CanvasHighlightState>((set, get) => ({
  hovered: [],
  pulse: null,
  setHovered: (ids) => set({ hovered: ids }),
  pulseNodes: (ids, delayMs = 0) => {
    pulseTimers.forEach(clearTimeout);
    const nonce = (get().pulse?.nonce ?? 0) + 1;
    pulseTimers = [
      setTimeout(() => set({ pulse: { ids, nonce } }), delayMs),
      setTimeout(() => {
        if (get().pulse?.nonce === nonce) set({ pulse: null });
      }, delayMs + PULSE_MS),
    ];
  },
}));
