import type { QuotaRow } from "../shared/insights";

/** A rolling reset estimate can move on every poll. Rearm only after usage actually drops. */
export function createQuotaAlerts() {
  const warned = new Set<string>();
  return (rows: readonly QuotaRow[]) => {
    const alerts: { key: string; title: string; body: string }[] = [];
    for (const row of rows) {
      for (const window of row.windows) {
        const key = `${row.provider}:${row.account}:${window.id}`;
        if (window.usedPct < 90) {
          warned.delete(key);
        } else if (!warned.has(key)) {
          warned.add(key);
          alerts.push({ key, title: `${row.provider} quota warning`, body: `${window.id}: ${Math.floor(window.usedPct)}% used.` });
        }
      }
    }
    return alerts;
  };
}
