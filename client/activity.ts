import type { HistoryRow, ScheduledJob } from "../shared/rpc";
import { modelShortLabel, placeLabel, providerLabel, upstreamId, upstreamName } from "./format";

type Row = ScheduledJob | HistoryRow;
export const dimensions = ["upstream", "workspace", "model"] as const;
export type Dimension = typeof dimensions[number];
export type Filters = Partial<Record<Dimension, string>>;

/** A routed and a bare selector for the same model belong to the same filter. */
export function activityModel(row: Row): string | undefined {
  const model = row.model?.trim();
  const route = upstreamId(row);
  return route && model?.startsWith(`${route}/`) ? modelShortLabel(model) ?? undefined : model || undefined;
}

export function filteredRows<T extends Row>(rows: T[], filters: Filters): T[] {
  if (!filters.upstream && !filters.workspace && !filters.model) return rows;
  return rows.filter((row) =>
    (!filters.workspace || row.workspaceId === filters.workspace) &&
    (!filters.upstream || (upstreamId(row) ?? row.provider) === filters.upstream) &&
    (!filters.model || activityModel(row) === filters.model),
  );
}

/** Build choices from both unfiltered lists, so a filter never hides the way to change it. */
export function filterChoices(jobs: readonly ScheduledJob[], history: readonly HistoryRow[]) {
  const choices: Record<Dimension, Map<string, string>> = {
    upstream: new Map(), workspace: new Map(), model: new Map(),
  };
  for (const rows of [jobs, history]) {
    for (const row of rows) {
      const route = upstreamId(row);
      choices.upstream.set(route ?? row.provider, route ? upstreamName(route) : providerLabel(row));
      const model = activityModel(row);
      if (model) choices.model.set(model, model);
      const workspace = row.workspaceId;
      if (workspace) {
        const name = "workspaceName" in row ? placeLabel(row) : null;
        if (name || !choices.workspace.has(workspace)) choices.workspace.set(workspace, name ?? workspace);
      }
    }
  }
  // Two workspaces may share a name; different routes can share a display label too.
  for (const options of [choices.workspace, choices.upstream]) {
    const labels = new Set<string>();
    const ambiguous = new Set<string>();
    for (const label of options.values()) {
      if (labels.has(label)) ambiguous.add(label);
      labels.add(label);
    }
    for (const [id, label] of options) if (ambiguous.has(label)) options.set(id, `${label} (${id})`);
  }
  return choices;
}

/** A skipped or canceled reservation still records a limit, but wasn't a failed resume. */
export function activityStats(entries: readonly HistoryRow[]) {
  let attempts = 0, successes = 0, totalWait = 0, knownWaits = 0, most = 0;
  const limits = new Map<string, { label: string; count: number }>();
  for (const entry of entries) {
    if (entry.kind !== "overload") {
      const route = upstreamId(entry);
      const key = route ?? entry.provider;
      const limit = limits.get(key) ?? { label: route ? upstreamName(route) : providerLabel(entry), count: 0 };
      limit.count++;
      most = Math.max(most, limit.count);
      limits.set(key, limit);
    }
    if (entry.outcome === "skipped" || entry.outcome === "canceled") continue;
    attempts++;
    if (entry.outcome !== "continued") continue;
    successes++;
    if (!entry.scheduledAt) continue;
    const wait = Date.parse(entry.at) - Date.parse(entry.scheduledAt);
    if (wait >= 0) {
      totalWait += wait;
      knownWaits++;
    }
  }
  const top: string[] = [];
  for (const { count, label } of limits.values()) if (count === most) top.push(label);
  return {
    successes, attempts, successRate: attempts ? Math.round(100 * successes / attempts) : null,
    averageWaitMs: knownWaits ? totalWait / knownWaits : null,
    mostExhausted: top.sort(), count: most,
  };
}

export function waitLabel(ms: number): string {
  if (ms < 60_000) return "Under a minute";
  const total = Math.round(ms / 60_000);
  const hours = Math.floor(total / 60), minutes = total % 60;
  const h = hours ? `${hours} ${hours === 1 ? "hour" : "hours"}` : "";
  const m = minutes ? `${minutes} ${minutes === 1 ? "minute" : "minutes"}` : "";
  return [h, m].filter(Boolean).join(" ");
}

/** Never round a nearly full window up to the warning threshold or to exhaustion. */
export function windowUsage(usedPct: number) {
  const percent = Math.floor(Math.max(0, Math.min(100, usedPct)) * 10) / 10;
  return { percent, warning: percent >= 100 ? "Window full" : percent >= 90 ? "Near limit" : null };
}
