import { randomUUID } from "node:crypto";
import { fallbackModel, type FallbackInput, type FallbackOutput, type FallbackRoute } from "../shared/fallback";
import type { ResumeNowResult } from "../shared/rpc";
import { isProviderOn, isUpstreamOn, type ProviderSettings } from "../shared/settings";
import { agentGate } from "./decisions";
import { ompRoute } from "./omp-usage";
import type { PaseoAgent } from "./paseo-types";
import { cliFor } from "./providers";
import { isSameJob, pinned } from "./reservation";
import type { ResumerApi } from "./resumer";
import type { JobStore, ResumeJob } from "./store";
import { isSubagent } from "./subagent";
import type { SubscriptionCheck } from "./subscription";

/** Passed directly to one manual delivery, never accepted over RPC or saved as a setting. */
export interface FallbackPermit { model: string; identity: string }
interface Switch {
  job: ResumeJob;
  route: FallbackRoute;
  permit: FallbackPermit;
  token: string;
  phase: "armed" | "sending" | "return";
  created: number;
}

const changed = { kind: "refused", reason: "changed" } as const;
const busy = { kind: "refused", reason: "busy" } as const;
const ok = { kind: "ok" } as const;

/** Ask the normal OMP subscription reader about a different model in the same launch context. */
function withModel(agent: PaseoAgent, model: string): PaseoAgent {
  return { ...agent, model, runtimeInfo: agent.runtimeInfo && { ...agent.runtimeInfo, model } };
}

export function createFallback(deps: {
  store: Pick<JobStore, "list">;
  now(): Date;
  loadAgent(api: ResumerApi, agentId: string): Promise<PaseoAgent | null>;
  readSettings(): Promise<ProviderSettings | null>;
  isBackground(api: ResumerApi, agent: PaseoAgent): Promise<boolean>;
  inspect(api: ResumerApi, agent: PaseoAgent, job: ResumeJob): Promise<SubscriptionCheck>;
  send(api: ResumerApi, job: ResumeJob, permit: FallbackPermit): Promise<ResumeNowResult>;
}) {
  // One short lock per agent bridges setModel and delivery. Keep just a return option afterwards,
  // even when a client disconnects during the switch. No authorization survives a plugin restart.
  const switches = new Map<string, Switch>();
  function current(agentId: string) {
    const entry = switches.get(agentId);
    if (!entry || entry.phase === "sending") return entry;
    const age = deps.now().getTime() - entry.created;
    if (age >= 60_000) entry.phase = "return";
    if (age < 86_400_000) return entry;
    switches.delete(agentId);
  }
  function locked(job: ResumeJob): boolean {
    const entry = current(job.agentId);
    return !!entry && entry.phase !== "return" && entry.job.id === job.id;
  }
  const reservation = async (agentId: string) =>
    (await deps.store.list()).find((job) => job.agentId === agentId) ?? null;

  async function eligible(api: ResumerApi, job: ResumeJob, settings: ProviderSettings | null) {
    if (cliFor((await api.config.get()).config, job.provider) !== "omp") return null;
    const agent = await deps.loadAgent(api, job.agentId);
    if (!agent || isSubagent(agent)) return null;
    if (settings) {
      if (!isProviderOn(job.provider, settings) || !isUpstreamOn(ompRoute(job.model), settings)) return null;
      if (!settings.resumeBackground && (job.background || await deps.isBackground(api, agent))) return null;
    }
    // Returning (no schedule settings) sends nothing. The continue itself changed lastUserMessageAt.
    const gate = agentGate(settings ? job : { ...job, baseline: agent.lastUserMessageAt ?? null }, agent, "manual");
    return gate ? null : agent;
  }

  async function handle(api: ResumerApi, input: FallbackInput): Promise<FallbackOutput> {
    const { agentId } = input;
    const entry = current(agentId);
    if (input.action === "status") {
      return { kind: "status", route: entry?.phase === "return" ? entry.route : null };
    }
    if (input.action === "back" || input.action === "restored") {
      if (!entry || entry.phase !== "return" || entry.route.id !== input.route.id || entry.route.provider !== input.route.provider ||
          entry.route.original !== input.route.original || entry.route.target !== input.route.target) return changed;
      if (input.action === "restored") {
        switches.delete(agentId);
        return ok;
      }
      const target = { ...entry.job, ...entry.permit };
      const agent = await eligible(api, target, null);
      if (!agent) return busy;
      const original = await deps.inspect(api, withModel(agent, entry.route.original), entry.job);
      if (original.auth !== "subscription" || original.identity !== entry.job.identity) return changed;
      const live = await reservation(agentId);
      if (live && (live.id !== entry.job.id || live.state === "sending" || (live.state !== "sent" && !isSameJob(live, entry.job)))) return changed;
      return await eligible(api, target, null) && current(agentId) === entry ? ok : changed;
    }
    if (input.action === "resume" || input.action === "abort") {
      if (!entry || entry.phase !== "armed" || entry.token !== input.token) return changed;
      if (input.action === "abort") {
        entry.phase = "return";
        return ok;
      }
      // Consume before the first await: two clients or a replay can never share the permit.
      entry.phase = "sending";
      try {
        const live = await reservation(agentId);
        if (!live?.enabled || !isSameJob(live, entry.job) || live.provider !== entry.job.provider) return changed;
        const settings = await deps.readSettings();
        if (!settings || !isUpstreamOn(ompRoute(live.model), settings)) return changed;
        const agent = await eligible(api, { ...live, ...entry.permit }, settings);
        if (!agent) return changed;
        const source = await deps.inspect(api, withModel(agent, entry.route.original), live);
        if (source.auth !== "subscription" || source.identity !== live.identity || source.status !== "limited") return changed;
        // Delivery repeats the agent gates, re-reads target identity/usage and atomically claims
        // the ORIGINAL reservation. A mismatch never authorizes an ordinary tick to switch.
        return { kind: "delivery", delivery: await deps.send(api, live, entry.permit) };
      } finally {
        entry.phase = "return";
      }
    }

    const job = await reservation(agentId);
    if (!job?.enabled || job.kind || pinned(job, input) !== "pending" || job.model !== input.model) return changed;
    if (locked(job)) return busy;
    if (!job.identity) return { kind: "refused", reason: "source" };
    const settings = await deps.readSettings();
    if (!settings) return changed;
    const agent = await eligible(api, job, settings);
    if (!agent) return changed;
    const catalog = await api.providers.listModels(job.provider, { cwd: agent.cwd });
    if (catalog.error || catalog.provider !== job.provider) return changed;
    const models = (catalog.models ?? []).filter(({ id, isSelectable }) =>
      isSelectable !== false && fallbackModel(id) && ompRoute(id) !== ompRoute(job.model) && isUpstreamOn(ompRoute(id), settings)
    ).map(({ id }) => id);
    if (input.action === "models") return { kind: "models", models };
    if (!models.includes(input.target)) return changed;
    const [source, target] = await Promise.all([
      deps.inspect(api, agent, job), deps.inspect(api, withModel(agent, input.target), job),
    ]);
    if (source.auth !== "subscription" || source.status !== "limited" || source.identity !== job.identity) {
      return { kind: "refused", reason: "source" };
    }
    if (target.auth !== "subscription" || target.status !== "ready" || !target.identity || !target.windows?.some(w => w.usedPct < 100)) {
      return { kind: "refused", reason: "target" };
    }
    const live = await reservation(agentId);
    if (!live?.enabled || !isSameJob(live, job) || live.provider !== job.provider) return changed;
    const latest = await deps.readSettings();
    if (!latest || !isUpstreamOn(ompRoute(input.target), latest) || !await eligible(api, job, latest)) return changed;
    if (locked(job)) return busy;
    for (const id of switches.keys()) current(id); // expire abandoned return options
    const token = randomUUID();
    switches.set(agentId, {
      job: { ...job, note: undefined }, token, phase: "armed", created: deps.now().getTime(),
      permit: { model: input.target, identity: target.identity },
      route: { id: job.id, provider: job.provider, original: input.model, target: input.target },
    });
    return { kind: "prepared", token };
  }
  return { busy: locked, handle };
}
