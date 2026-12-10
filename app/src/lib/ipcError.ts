/** An IPC call's error message without Electron's "Error invoking remote
 *  method 'x': Error: " prefix. */
export function ipcErrorMessage(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  return msg.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, "");
}
