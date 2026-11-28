// In-app replacements for the native alert() and confirm(), which block the
// Electron renderer and look foreign: toasts for messages, and a promise-based
// confirm dialog. <NotificationHost /> (mounted once, in main.tsx) shows them.
//
// A confirm dialog is modal from the moment confirmDialog() is called, not
// from when React renders it: keys and clicks outside the dialog are swallowed
// at once, so the shortcut or click that asked can't fire again (and ask
// twice) before the dialog is on screen. Dialogs asked while one is open wait
// their turn.
import { create } from "zustand";

export type ToastVariant = "info" | "error";

export interface Toast {
  id: number;
  message: string;
  variant: ToastVariant;
}

export interface ConfirmOptions {
  title: string;
  message?: string;
  /** Label of the confirming button (default "OK"). */
  confirmLabel?: string;
  cancelLabel?: string;
  /** Style the confirming button as destructive. */
  danger?: boolean;
}

export interface PendingConfirm extends ConfirmOptions {
  id: number;
  resolve(ok: boolean): void;
}

interface NotifyState {
  toasts: Toast[];
  /** Open confirm dialogs, oldest first; only the first is shown. */
  confirms: PendingConfirm[];
}

export const useNotifications = create<NotifyState>(() => ({ toasts: [], confirms: [] }));

/** Info toasts close by themselves; error toasts stay until dismissed, as
 *  the alert() they replace did. */
export const INFO_TOAST_MS = 6000;
/** Oldest toasts are dropped beyond this many. */
const MAX_TOASTS = 4;

let nextId = 1;
const timers = new Map<number, ReturnType<typeof setTimeout>>();

export function notify(message: string, variant: ToastVariant = "info"): void {
  const { toasts } = useNotifications.getState();
  const last = toasts[toasts.length - 1];
  // The same message again (a repeated click) refreshes the toast instead of
  // stacking copies.
  if (last && last.message === message && last.variant === variant) dismissToast(last.id);
  const toast: Toast = { id: nextId++, message, variant };
  const kept = useNotifications.getState().toasts;
  for (const old of kept.slice(0, Math.max(0, kept.length - MAX_TOASTS + 1))) dismissToast(old.id);
  useNotifications.setState((s) => ({ toasts: [...s.toasts, toast] }));
  if (variant === "info") timers.set(toast.id, setTimeout(() => dismissToast(toast.id), INFO_TOAST_MS));
}

export function notifyError(message: string): void {
  notify(message, "error");
}

export function dismissToast(id: number): void {
  const timer = timers.get(id);
  if (timer) clearTimeout(timer);
  timers.delete(id);
  useNotifications.setState((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
}

// ---- confirm dialog ---------------------------------------------------------

/** Ask the user; resolves true if they confirm, false if they cancel. */
export function confirmDialog(options: ConfirmOptions): Promise<boolean> {
  return new Promise((resolve) => {
    const id = nextId++;
    if (useNotifications.getState().confirms.length === 0) beginModal();
    const entry: PendingConfirm = {
      ...options,
      id,
      resolve: (ok) => {
        const { confirms } = useNotifications.getState();
        if (!confirms.some((c) => c.id === id)) return; // already answered
        const rest = confirms.filter((c) => c.id !== id);
        useNotifications.setState({ confirms: rest });
        if (rest.length === 0) endModal();
        resolve(ok);
      },
    };
    useNotifications.setState((s) => ({ confirms: [...s.confirms, entry] }));
  });
}

/** Marks the dialog element; events inside it are let through. */
export const DIALOG_ATTR = "data-confirm-dialog";
const POINTER_EVENTS = ["pointerdown", "mousedown", "mouseup", "click", "dblclick", "auxclick", "contextmenu"] as const;
let restoreFocus: HTMLElement | null = null;

function dialogEl(): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[${DIALOG_ATTR}]`);
}

function insideDialog(target: EventTarget | null): boolean {
  const el = dialogEl();
  return !!el && target instanceof Node && el.contains(target);
}

function onPointer(e: Event): void {
  if (insideDialog(e.target)) return;
  e.stopPropagation();
  e.preventDefault();
}

/** Keyboard for the open dialog: Enter answers with the focused button
 *  (confirm unless Cancel has focus), Escape cancels, Tab stays inside.
 *  Nothing reaches the app's own shortcuts meanwhile. */
function onKey(e: KeyboardEvent): void {
  e.stopPropagation();
  const current = useNotifications.getState().confirms[0];
  const el = dialogEl();
  if (!current || !el) {
    e.preventDefault(); // not on screen yet: swallow
    return;
  }
  const buttons = [...el.querySelectorAll<HTMLButtonElement>("button")];
  const focused = document.activeElement;
  if (e.key === "Escape") {
    e.preventDefault();
    current.resolve(false);
  } else if (e.key === "Enter") {
    e.preventDefault();
    if (!e.repeat) current.resolve(!(focused instanceof HTMLElement && focused.dataset.role === "cancel"));
  } else if (e.key === "Tab") {
    e.preventDefault();
    const at = buttons.indexOf(focused as HTMLButtonElement);
    const step = e.shiftKey ? -1 : 1;
    buttons[(at + step + buttons.length) % buttons.length]?.focus();
  } else if (!insideDialog(e.target)) {
    e.preventDefault();
  }
}

function beginModal(): void {
  const active = document.activeElement;
  restoreFocus = active instanceof HTMLElement && active !== document.body ? active : null;
  window.addEventListener("keydown", onKey, true);
  for (const type of POINTER_EVENTS) window.addEventListener(type, onPointer, true);
}

function endModal(): void {
  window.removeEventListener("keydown", onKey, true);
  for (const type of POINTER_EVENTS) window.removeEventListener(type, onPointer, true);
  const target = restoreFocus;
  restoreFocus = null;
  if (target?.isConnected) target.focus();
}
