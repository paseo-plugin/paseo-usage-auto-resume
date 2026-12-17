import { createHash, randomUUID } from "node:crypto";
import type { QuotaRow } from "../shared/insights";
import { runCli, type CliOptions } from "./cli-launch";
import { ompCatalogProvider, ompRoute, ompUsage } from "./omp-usage";
import type { PaseoApi } from "./paseo-types";
import { cliFor } from "./providers";
import { isExhausted } from "./quota";
import { subscriptionModel } from "./subscription";
import { providerLaunch } from "./usage";

type Fields = Record<string, unknown>;
type Listing = { rows: QuotaRow[]; model?: string; error?: string };
type Route = { key: string; binary: string; options: CliOptions; model?: string; agentId?: string };
type Candidate = { target: string; signature: string; expires: number };
type Snapshot = Listing & { candidates: Map<QuotaRow, Candidate> };
const CACHE_MS = 15_000;
const OFFER_MS = 120_000;
const MAX_REPORT_AGE_MS = 600_000; // OMP's saved-reset freshness limit.
const changed = "The reset offer expired or changed. Refresh quota and confirm again.";
const hash = (...parts: unknown[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");
const fields = (value: unknown): Fields => value && typeof value === "object" && !Array.isArray(value) ? value as Fields : {};
const entries = (value: unknown): Fields[] => Array.isArray(value) ? value.map(fields) : [];
const text = (value: unknown) => typeof value === "string" && value.trim() ? value.trim() : undefined;
const count = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
const RESET_PROVIDERS = ["openai-codex", "anthropic"];

/** Never propagate daemon, CLI, or JSON errors: they can contain credentials and complete reports. */
class Diagnostic extends Error {}

async function routeFor(api: PaseoApi, agentId?: string): Promise<Route> {
  const [{ config }, loaded] = await Promise.all([
    api.config.get(), agentId === undefined ? undefined : api.agents.ref(agentId).refresh(),
  ]);
  const agent = loaded?.agent;
  if (agentId !== undefined && (!agent || agent.id !== agentId)) throw new Diagnostic("Agent not found.");
  const provider = agent?.provider ?? "omp";
  if (cliFor(config, provider) !== "omp") throw new Diagnostic("This provider does not run OMP.");
  const { env: overrides, command = ["omp"] } = providerLaunch(config, provider);
  if (command.length !== 1 || !command[0]?.trim()) throw new Diagnostic("Quota requires a single OMP executable without launcher arguments.");
  const env = { ...process.env, ...overrides };
  for (const key of Object.keys(env)) {
    if (key.startsWith("RUNTIME_PROXY_") || ["CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT", "CLAUDE_CODE_SSE_PORT", "CLAUDE_AGENT_SDK_VERSION"].includes(key)) delete env[key];
  }
  const model = agent && subscriptionModel(agent);
  const cwd = agent?.cwd ?? process.cwd();
  const key = hash(agentId, agent?.runtimeInfo?.sessionId, provider, model, command, cwd, Object.entries(env).sort());
  return { key, binary: command[0], options: { cwd, env }, model, agentId };
}

/** Include model-specific meters on the global dashboard, but only applicable ones on an agent's route. */
function quotaRow(report: Fields, index: number, model?: string): QuotaRow | undefined {
  const provider = text(report.provider);
  if (!provider) return;
  const metadata = fields(report.metadata);
  const bound = provider === ompRoute(model);
  const identity = [text(metadata.accountId), text(metadata.email)?.toLowerCase(), text(metadata.orgId), text(metadata.projectId), metadata.credentialId];
  const account = hash(provider, identity.some(Boolean) ? identity : index);
  const limits = entries(report.limits).flatMap<Fields>(limit => {
    const scope = fields(limit.scope);
    if (!bound && scope.modelId) return [{ ...limit, scope: { ...scope, modelId: undefined } }];
    const tier = text(scope.tier);
    if (bound && provider === "anthropic" && tier && !model!.includes(tier)) return [];
    return [limit];
  });
  const check = ompUsage({ reports: [{ provider, metadata, limits }] }, bound ? model : `${provider}/all`);
  const windows = check.windows ?? [];
  for (const window of windows) window.id = window.id.slice(provider.length + 1);
  // Codex can explicitly allow requests past a rounded 100% (including paid overage).
  const status = provider === "openai-codex" && metadata.allowed === true && metadata.limitReached === false
    && windows.length ? "ready" : check.status;
  // Shown on the plugin's own screens in place of the opaque `account` key; never logged or taken from an error.
  const email = text(metadata.email);
  return { provider, account, bound, status, windows, ...(email ? { email } : {}) };
}

/** The reset command addresses a particular stored login, never a provider's active account. */
function linkedAccount(report: Fields, accounts: Fields[]): Fields | undefined {
  const meta = fields(report.metadata);
  if (Array.isArray(meta.credentialIds) && meta.credentialIds.length > 1) return;
  const matches = accounts.filter(account => {
    if (account.provider !== report.provider || !count(account.credentialId)) return false;
    if (meta.credentialId !== undefined && meta.credentialId !== account.credentialId) return false;
    let identified = meta.credentialId !== undefined;
    for (const key of ["accountId", "email", "orgId"]) {
      const a = text(meta[key]), b = text(account[key]);
      if (!a || !b) continue;
      if (key === "email" ? a.toLowerCase() !== b.toLowerCase() : a !== b) return false;
      if (key !== "orgId") identified = true;
    }
    return identified;
  });
  return matches.length === 1 ? matches[0] : undefined;
}

/** Claude pins a grant. Codex chooses the available credit with the earliest expiry. */
function selectedCredit(account: Fields): Fields | undefined {
  const credits = entries(account.credits);
  if (account.provider === "anthropic") {
    const id = text(account.nextCreditId);
    return id ? credits.find(credit => credit.id === id && credit.usable === true) : undefined;
  }
  let best: Fields | undefined, earliest = Infinity;
  for (const credit of credits) {
    if (credit.status !== undefined && credit.status !== "available") continue;
    const expiry = Date.parse(text(credit.expiresAt) ?? "");
    if (!best || expiry < earliest) {
      best = credit;
      earliest = Number.isFinite(expiry) ? expiry : Infinity;
    }
  }
  return best;
}

function candidate(row: QuotaRow, account: Fields, report: Fields, model: string, now: number): Candidate | undefined {
  if (!row.saved || !row.usable || row.usable > row.saved || account.unavailableReason) return;
  if (!text(account.accountId) && !text(account.email)) return; // OMP cannot fence this login.
  const credit = selectedCredit(account);
  if (!credit || !text(credit.id) || credit.usable === false || credit.remainingCount === 0) return;
  const exhausted = row.windows.filter(isExhausted);
  if (!exhausted.length) return;
  if (row.provider === "openai-codex") {
    if (model.includes("-spark") || exhausted.some(w => !/^openai-codex:(primary|secondary)$/.test(w.id))) return;
  } else {
    const clears = credit.clears;
    if (!Array.isArray(clears) || exhausted.some(w => !clears.includes(w.id))) return;
  }
  // The CLI can return a cached last-good report. Do not spend on a stale or already renewed wall.
  const fetched = count(report.fetchedAt);
  if (!fetched || fetched > now + 60_000) return;
  const expires = Math.min(now + OFFER_MS, fetched + MAX_REPORT_AGE_MS,
    credit.expiresAt === undefined ? Infinity : Date.parse(String(credit.expiresAt)),
    ...exhausted.map(w => w.resetAt ? Date.parse(w.resetAt) : Infinity));
  if (!(expires > now)) return;
  const target = `${row.provider}/${account.credentialId}`;
  const signature = hash(model, row.account, target, account.accountId, account.email, account.orgId,
    row.saved, row.usable, credit.id, credit.expiresAt, credit.remainingCount, exhausted.map(w => w.id).sort());
  return { signature, target, expires };
}

export function createInsights({ run = runCli, now = Date.now }: { run?: typeof runCli; now?: () => number } = {}) {
  const cache = new Map<string, { expires: number; snapshot: Snapshot }>();
  const pending = new Map<string, Promise<Snapshot>>();
  const offers = new Map<string, Candidate & { key: string; agentId: string }>();
  let spending = false;
  let generation = 0;

  async function probe(route: Route): Promise<Snapshot> {
    const json = async (...args: string[]) => fields(JSON.parse(await run(route.binary, [...args, "--json"], {
      ...route.options, timeoutMs: 30_000, maxBytes: 4_000_000,
    })));
    const usage = await json("usage");
    if (!Array.isArray(usage.reports)) throw new Diagnostic("OMP did not return a usage report.");
    const reports = entries(usage.reports);
    const providers = new Set(reports.map(r => text(r.provider)).filter((p): p is string => !!p));
    const missing = entries(usage.accountsWithoutUsage);
    const needsResets = RESET_PROVIDERS.some(p => providers.has(p) || missing.some(account => account.provider === p));
    const [catalog, resets] = await Promise.all([
      route.model && !ompRoute(route.model) ? json("models").catch(() => undefined) : undefined,
      needsResets ? json("usage", "reset").catch(() => undefined) : { accounts: [] },
    ]);
    let model = route.model;
    const upstream = ompRoute(model) ?? ompCatalogProvider(catalog, model, providers);
    if (upstream && model && !ompRoute(model)) model = `${upstream}/${model}`;
    const rows: QuotaRow[] = [];
    const candidates = new Map<QuotaRow, Candidate>();
    const accounts = entries(resets?.accounts);
    const resetError = !Array.isArray(resets?.accounts);
    for (const account of missing) reports.push({ provider: account.provider, metadata: account });
    for (const [index, report] of reports.entries()) {
      const row = quotaRow(report, index, model);
      if (!row) continue;
      rows.push(row);
      if (!RESET_PROVIDERS.includes(row.provider)) continue;
      const account = linkedAccount(report, accounts);
      if (!account || account.error) {
        if (!resetError) row.resetUnavailable = true;
        continue;
      }
      row.saved = count(account.availableCount);
      row.usable = count(account.redeemableCount);
      if (!model || !row.bound || row.status !== "limited") continue;
      const offer = candidate(row, account, report, model, now());
      if (offer) candidates.set(row, offer);
    }
    // OMP rotates accounts. An available or unverifiable peer is not evidence that a spend is necessary.
    if (rows.some(row => row.bound && row.status !== "limited")) candidates.clear();
    let error: string | undefined;
    if (route.agentId !== undefined && !upstream) error = "The agent's model does not resolve to a unique OMP provider.";
    else if (upstream && !providers.has(upstream)) error = "OMP has no usage report for the agent's provider.";
    else if (resetError) error = "Saved reset balances could not be verified.";
    return { rows, candidates, model, error };
  }

  function snapshot(route: Route, refresh: boolean): Promise<Snapshot> {
    const active = pending.get(route.key);
    if (active) return active;
    const cached = cache.get(route.key);
    if (!refresh && cached && cached.expires > now()) return Promise.resolve(cached.snapshot);
    cache.delete(route.key);
    const request = probe(route).then(result => {
      if (pending.get(route.key) === request) {
        if (cache.size >= 64) cache.delete(cache.keys().next().value!);
        cache.set(route.key, { snapshot: result, expires: now() + CACHE_MS });
      }
      return result;
    }).finally(() => {
      if (pending.get(route.key) === request) pending.delete(route.key);
    });
    pending.set(route.key, request);
    return request;
  }

  async function list(api: PaseoApi, { agentId, refresh }: { agentId?: string; refresh?: boolean }): Promise<Listing> {
    try {
      const version = generation;
      const route = await routeFor(api, agentId);
      const { rows, candidates, error, model } = await snapshot(route, !!refresh);
      const result: Listing = { rows, ...(model ? { model } : {}), ...(error ? { error } : {}) };
      if (!agentId || !candidates.size || spending || version !== generation) return result;
      const at = now();
      for (const [token, offer] of offers) if (offer.expires <= at) offers.delete(token);
      result.rows = rows.map(row => {
        const offer = candidates.get(row);
        if (!offer || offer.expires <= at) return row;
        if (offers.size >= 256) offers.delete(offers.keys().next().value!);
        const credit = randomUUID();
        offers.set(credit, { ...offer, key: route.key, agentId });
        return { ...row, credit };
      });
      return result;
    } catch (error) {
      return { rows: [], error: error instanceof Diagnostic ? error.message : "Unable to read OMP usage. Check the provider configuration and sign-in." };
    }
  }

  async function spend(api: PaseoApi, agentId: string, credit: string, beforeSpend?: () => Promise<boolean>): Promise<void> {
    const offer = offers.get(credit);
    offers.delete(credit);
    if (spending || !offer || offer.agentId !== agentId || offer.expires <= now()) throw new Error(changed);
    // Serialize across agents and aliases of the same login. Never join a dashboard probe for a spend.
    spending = true;
    try {
      const route = await routeFor(api, agentId);
      if (route.key !== offer.key) throw new Diagnostic(changed);
      const { candidates } = await probe(route);
      const live = [...candidates.values()].find(c => c.signature === offer.signature);
      if (!live || (await routeFor(api, agentId)).key !== offer.key) throw new Diagnostic(changed);
      if (beforeSpend && !await beforeSpend()) throw new Diagnostic(changed);
      if ((await routeFor(api, agentId)).key !== offer.key) throw new Diagnostic(changed);
      if (now() >= Math.min(offer.expires, live.expires)) throw new Diagnostic(changed);
      try {
        const confirmation = await run(route.binary, ["usage", "reset", live.target], { ...route.options, timeoutMs: 60_000, maxBytes: 64_000 });
        // A launcher that ignores the target and prints help or another listing did not confirm a reset.
        if (!confirmation.trimStart().startsWith("Reset applied for ")) throw new Error("Unconfirmed");
      } catch {
        throw new Diagnostic("Reset not confirmed. Check OMP usage before trying again.");
      }
    } catch (error) {
      throw new Error(error instanceof Diagnostic ? error.message : "Unable to verify the reset offer. Refresh quota and try again.");
    } finally {
      // Even an ambiguous timeout may have spent a credit. Retire sibling offers and in-flight reads.
      generation++;
      pending.clear();
      cache.clear();
      offers.clear();
      spending = false;
    }
  }

  return { list, spend };
}
