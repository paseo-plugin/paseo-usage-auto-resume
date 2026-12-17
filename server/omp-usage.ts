import { createHash } from "node:crypto";
import { runCli, type CliOptions } from "./cli-launch";
import type { QuotaWindow } from "./quota";
import { unknownCheck, type SubscriptionCheck } from "./subscription";

/** `omp usage` contacts every authenticated provider, so it gets longer than a single-endpoint probe. */
const OMP_USAGE_TIMEOUT_MS = 30_000;
const OMP_USAGE_MAX_BYTES = 4_000_000;

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const string = (value: unknown): string | undefined => typeof value === "string" && value ? value : undefined;
const number = (value: unknown): number | undefined => typeof value === "number" && Number.isFinite(value) ? value : undefined;
const hash = (...parts: unknown[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");

/** The upstream provider a `provider/model` selector routes through, or null for a bare model name. */
export function ompRoute(model: string | undefined): string | null {
  if (!model) return null;
  const slash = model.indexOf("/");
  if (slash <= 0 || slash === model.length - 1) return null;
  return model.slice(0, slash);
}

/** A limit's used fraction, following Oh My Pi's own resolution order; undefined when no amount field resolves. */
function usedFraction(amount: Record<string, unknown>): number | undefined {
  const explicit = number(amount.usedFraction);
  if (explicit !== undefined) return explicit;
  const used = number(amount.used), limit = number(amount.limit);
  if (used !== undefined && limit !== undefined && limit > 0) return used / limit;
  if (used !== undefined && amount.unit === "percent") return used / 100;
  const remaining = number(amount.remainingFraction);
  return remaining === undefined ? undefined : 1 - remaining;
}

/** A window reset as normalized ISO, or null when Oh My Pi reported none; its timestamps are epoch milliseconds. */
function resetInstant(window: Record<string, unknown>): string | null {
  const value = window.resetsAt;
  const time = typeof value === "number" ? value : typeof value === "string" ? Date.parse(value) : NaN;
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
}

/** The account a report belongs to, from its non-secret metadata; the report's place when it names none. */
function accountKey(report: Record<string, unknown>, index: number): string {
  const metadata = record(report.metadata);
  const credential = metadata.credentialId;
  return string(metadata.accountId) ?? string(metadata.email)
    ?? (typeof credential === "string" && credential ? credential : typeof credential === "number" ? String(credential) : undefined)
    ?? `report-${index}`;
}

/**
 * The model's upstream usage from an `omp usage --json` body, as a subscription check reads it.
 * A provider Oh My Pi has no usage report for follows the limit notice: ready
 * with no identity, so a stated reset decides and later checks retry within the usual bounds.
 * Where reports exist, every account of the provider must be used up before the route is limited,
 * since Oh My Pi itself rotates to a ready account in its pool.
 */
export function ompUsage(body: unknown, model: string | undefined, mode: "identity" | "usage" = "usage"): SubscriptionCheck {
  const reports = record(body).reports;
  if (!Array.isArray(reports)) return unknownCheck();
  const route = ompRoute(model);
  if (!route) return { auth: "subscription", status: "ready" };
  const bareModel = model!.slice(route.length + 1);
  const matching = reports.map((entry, index) => ({ report: record(entry), index }))
    .filter(({ report }) => string(report.provider) === route);
  if (!matching.length) return { auth: "subscription", status: "ready" };
  const identity = hash("omp", route, matching.map(({ report, index }) => accountKey(report, index)).sort(), model);
  if (mode === "identity") return { auth: "subscription", status: "unknown", identity };
  const windows: QuotaWindow[] = [];
  const exhausted = matching.map(({ report }) => {
    const metadata = record(report.metadata);
    let usedUp = metadata.limitReached === true;
    const limits = Array.isArray(report.limits) ? report.limits : [];
    for (const entry of limits) {
      const limit = record(entry), scope = record(limit.scope);
      // A limit scoped to another model does not gate this one.
      const scopedModel = string(scope.modelId);
      if (scopedModel && scopedModel !== bareModel) continue;
      const fraction = usedFraction(record(limit.amount));
      const spent = string(limit.status) === "exhausted" || (fraction !== undefined && fraction >= 1);
      if (fraction === undefined && !spent) continue;
      usedUp = usedUp || spent;
      windows.push({
        id: `${route}:${string(limit.id) ?? "limit"}`,
        usedPct: spent ? 100 : Math.min(100, Math.max(0, fraction! * 100)),
        resetAt: resetInstant(record(limit.window)),
      });
    }
    return usedUp;
  });
  if (!windows.length) return { auth: "subscription", status: "unknown", identity };
  return { auth: "subscription", status: exhausted.every(Boolean) ? "limited" : "ready", identity, windows };
}

/**
 * The one provider a bare model id belongs to in Oh My Pi's catalog, or null when it names none
 * or several. Paseo passes `provider/model` selectors for its own sessions, but an imported or
 * older session can carry the bare id (`gpt-6.2-sol`); the catalog is Oh My Pi's own
 * `omp models --json`, which lists only providers with credentials here. When several catalog
 * providers share the id, only one with a usage report in this run resolves it: the same-named
 * model through two routes has two quotas, and guessing would wait on the wrong one.
 */
export function ompCatalogProvider(catalog: unknown, model: string | undefined, reportedProviders: ReadonlySet<string>): string | null {
  if (!model || ompRoute(model)) return null;
  const models = record(catalog).models;
  if (!Array.isArray(models)) return null;
  const providers = [...new Set(models.map(record).filter((entry) => string(entry.id) === model)
    .map((entry) => string(entry.provider)).filter((provider): provider is string => provider !== undefined))];
  if (providers.length === 1) return providers[0]!;
  const reported = providers.filter((provider) => reportedProviders.has(provider));
  return reported.length === 1 ? reported[0]! : null;
}

/** Providers an `omp usage` body carries reports for. */
function reportedProviders(body: unknown): Set<string> {
  const reports = record(body).reports;
  if (!Array.isArray(reports)) return new Set();
  return new Set(reports.map(record).map((report) => string(report.provider)).filter((p): p is string => p !== undefined));
}

/**
 * Reads Oh My Pi's usage reports with its own CLI, which uses the credentials Oh My Pi already
 * holds; no credential value reaches this plugin. A bare model id is resolved through the model
 * catalog first; one that resolves to no single provider follows the notice like a provider
 * without a report. A failed usage run for a routed model waits for verification; output is
 * never logged.
 */
export function createOmpUsageReader(deps: {
  run?: typeof runCli;
  log?: (message: string) => void;
} = {}) {
  const run = deps.run ?? runCli;
  const log = deps.log ?? ((message: string) => console.warn(`[usage-auto-resume] ${message}`));
  return async (binary: string, options: CliOptions, model: string | undefined, mode: "identity" | "usage"): Promise<SubscriptionCheck> => {
    const routed = ompRoute(model) !== null;
    let body: unknown;
    try {
      body = JSON.parse(await run(binary, ["usage", "--json"], { ...options, timeoutMs: OMP_USAGE_TIMEOUT_MS, maxBytes: OMP_USAGE_MAX_BYTES }));
    } catch {
      log(`omp usage unavailable for ${binary}`);
      // An unrouted model was following the notice already; a routed one waits for its provider.
      return routed ? unknownCheck() : { auth: "subscription", status: "ready" };
    }
    let effectiveModel = model;
    if (!routed && model) {
      try {
        const catalog: unknown = JSON.parse(await run(binary, ["models", "--json"], { ...options, timeoutMs: OMP_USAGE_TIMEOUT_MS, maxBytes: OMP_USAGE_MAX_BYTES }));
        const provider = ompCatalogProvider(catalog, model, reportedProviders(body));
        if (provider) effectiveModel = `${provider}/${model}`;
      } catch {
        log("omp model catalog unavailable");
      }
    }
    const check = ompUsage(body, effectiveModel, mode);
    if (!routed && effectiveModel !== model) check.upstream = ompRoute(effectiveModel) ?? undefined;
    if (check.auth === "unknown") log("omp usage unavailable: no usable report");
    return check;
  };
}
