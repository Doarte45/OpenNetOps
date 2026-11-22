import { create } from "zustand";

/** Lets other parts of the app put a draft in the chat composer (the user
 *  still reviews and sends it). `nonce` makes a repeat of the same text land
 *  again. */
interface ComposerBridge {
  draft: { text: string; nonce: number } | null;
  prefill(text: string): void;
}

export const useComposerBridge = create<ComposerBridge>((set, get) => ({
  draft: null,
  prefill: (text) => set({ draft: { text, nonce: (get().draft?.nonce ?? 0) + 1 } }),
}));
