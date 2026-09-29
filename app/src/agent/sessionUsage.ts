/** Token and spend totals for a chat, summed from the `usage` block pi attaches
 *  to every assistant message. Nothing is accumulated separately: the
 *  persisted transcript already carries the numbers, so old chats get totals
 *  too. `usage.cost` is pi's estimate from the catalog prices in buildModel,
 *  not OpenRouter's bill — turns made before the catalog loaded count as free. */
export interface SessionUsage {
  /** Prompt tokens sent, including cache reads and writes. */
  input: number;
  output: number;
  /** USD. */
  cost: number;
}

export const NO_USAGE: SessionUsage = { input: 0, output: 0, cost: 0 };

function num(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

/** Sum the usage of every assistant message. `carried` adds totals from
 *  messages that are no longer in the transcript (see compaction). */
export function sessionUsage(messages: unknown[], carried: SessionUsage = NO_USAGE): SessionUsage {
  const total = { ...carried };
  for (const m of messages) {
    if (!m || typeof m !== "object") continue;
    const msg = m as { role?: unknown; usage?: unknown };
    if (msg.role !== "assistant" || !msg.usage || typeof msg.usage !== "object") continue;
    total.input += usageInput(msg.usage);
    total.output += num((msg.usage as { output?: unknown }).output);
    total.cost += num((msg.usage as { cost?: { total?: unknown } }).cost?.total);
  }
  return total;
}

function usageInput(usage: object): number {
  const u = usage as { input?: unknown; cacheRead?: unknown; cacheWrite?: unknown };
  return num(u.input) + num(u.cacheRead) + num(u.cacheWrite);
}

/** Add two totals. */
export function addUsage(a: SessionUsage, b: SessionUsage): SessionUsage {
  return { input: a.input + b.input, output: a.output + b.output, cost: a.cost + b.cost };
}

/** Spend for display: 0 → "$0", 0.00001 → "<$0.0001", 0.0042 → "$0.0042", 0.187 → "$0.19",
 *  12.5 → "$12.50". Sub-cent amounts keep two significant digits so a
 *  cheap chat doesn't read as free. */
export function formatCost(usd: number): string {
  if (usd <= 0) return "$0";
  if (usd < 0.0001) return "<$0.0001";
  if (usd < 0.01) return `$${Number(usd.toPrecision(2))}`;
  return `$${usd.toFixed(2)}`;
}
