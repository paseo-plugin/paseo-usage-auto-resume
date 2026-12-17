import type { TimeFormat } from "./format";

// The composer pill's label is set outside React, so the setting reaches it through this store.
// A mounted surface that reads the setting (see use-time-format.ts) publishes it here.
let current: TimeFormat = "auto";
const listeners = new Set<() => void>();

export function getTimeFormat(): TimeFormat {
  return current;
}

export function setTimeFormat(next: TimeFormat) {
  if (next === current) return;
  current = next;
  for (const listener of [...listeners]) listener();
}

export function onTimeFormatChanged(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
