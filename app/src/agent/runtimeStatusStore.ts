import { create } from "zustand";

export type RuntimeStatus = "referenced" | "running" | "success" | "failed";

interface RuntimeStatusState {
  byName: Record<string, RuntimeStatus>;
  setStatus(deviceName: string, status: RuntimeStatus, autoClearMs?: number): void;
  clearStatus(deviceName: string): void;
  clearAll(): void;
}

const timers = new Map<string, ReturnType<typeof setTimeout>>();

function cancelTimer(name: string) {
  const t = timers.get(name);
  if (t) {
    clearTimeout(t);
    timers.delete(name);
  }
}

export const useRuntimeStatus = create<RuntimeStatusState>((set, get) => ({
  byName: {},
  setStatus(deviceName, status, autoClearMs) {
    cancelTimer(deviceName);
    set((s) => ({ byName: { ...s.byName, [deviceName]: status } }));
    const fallback =
      autoClearMs ??
      (status === "success" || status === "failed"
        ? 6000
        : status === "referenced"
        ? 2000
        : undefined);
    if (fallback !== undefined) {
      const handle = setTimeout(() => {
        timers.delete(deviceName);
        if (get().byName[deviceName] === status) get().clearStatus(deviceName);
      }, fallback);
      timers.set(deviceName, handle);
    }
  },
  clearStatus(deviceName) {
    cancelTimer(deviceName);
    set((s) => {
      if (!(deviceName in s.byName)) return s;
      const next = { ...s.byName };
      delete next[deviceName];
      return { byName: next };
    });
  },
  clearAll() {
    for (const name of timers.keys()) cancelTimer(name);
    set({ byName: {} });
  },
}));
