import type { AgentTimelineEntry, AgentTimelineItem, PaseoAgent, PaseoApi } from "./paseo-types";
import type { PluginHookEvents, PluginSessionOpenRequest } from "@getpaseo/plugin/server";
import { randomUUID } from "node:crypto";
import { ACCOUNT_CHANGED, agentGate, API_ROUTE, canceled, NEW_MESSAGE, turnAction, turnEventOf, type Cancellation, type Gate, type Outcome, type TurnEvent } from "./decisions";
import { claimed, isSameJob, noted, pinned, postponed, replan, replanOverload, rescheduled, sent, switched, verified, type Pin, type Plan } from "./reservation";
import { detectOverloadStop } from "./overload";
import { detectLimitStop } from "./limit";
import type { HistoryRow, RescheduleResult, ResumeNowResult, ScheduledJob, SetNoteResult, Waiting } from "../shared/rpc";
import type { HistoryStore } from "./history";
import type { JobStore, ResumeJob } from "./store";
import { captureLaunch, createSubscriptionReader, subscriptionModel, unknownCheck, type LaunchContext, type SubscriptionCheck, type SubscriptionReader } from "./subscription";
import { RETRY_DELAYS_MS, rescheduleWindow, wholeMinuteAtOrAfter } from "../shared/schedule";
import { allowedAt, type SchedulePolicy } from "../shared/policy";
import { isUpstreamOn } from "../shared/settings";
import { applyTiming, boundReached } from "./reservation";
import { ompRoute } from "./omp-usage";
import { DEFAULT_PROVIDER_SETTINGS, DEFAULT_RESUME_SETTINGS, isProviderOn, type ProviderSettings, type ResumeSettings } from "../shared/settings";
import { cliFor, providerLabels } from "./providers";
import { isExhausted } from "./quota";
import { continuePrompt, DEFAULT_CONTINUE_PROMPT } from "../shared/prompt";
import { readBackground } from "./background";
import { isConnectionClosed, throwIfConnectionClosed } from "./connection";
import { isSubagent } from "./subagent";
import { promptRecordedAfter } from "./timeline";
import { createFallback, type FallbackPermit } from "./fallback";

/** Kept for callers that compare against the built-in prompt; sends go through `continuePrompt`. */
export const CONTINUE_PROMPT = DEFAULT_CONTINUE_PROMPT;

/** Startup scan looks at agents active this recently; older stops are left to the user. */
const SCAN_WINDOW_MS = 12 * 3_600_000;
const TAIL_TIMELINE_ITEMS = 20;

export type ResumerApi = Pick<PaseoApi, "agents" | "config" | "providers" | "workspaces">;
type TurnEnded = PluginHookEvents["agent.turn.after"];

/** A stop at a limit or an overload as the plugin saw it: on which provider, its stated reset, and when. */
interface SeenStop {
  provider: string;
  resetAt: Date | null;
  at: Date;
  overload?: boolean;
}

const itemsOf = (entries: readonly AgentTimelineEntry[]): AgentTimelineItem[] => entries.map((entry) => entry.item);

function log(message: string): void {
  console.log(`[usage-auto-resume] ${message}`);
}

const titleOf = (agent: Pick<PaseoAgent, "title">): string | null => agent.title?.trim() || null;

function exhaustedReset(check: SubscriptionCheck, at: Date): Date | null {
  const times = (check.windows ?? []).filter(isExhausted).map((w) => w.resetAt ? Date.parse(w.resetAt) : NaN);
  // Every applicable exhausted window must have a known future reset.
  return times.length && times.every((time) => Number.isFinite(time) && time > at.getTime()) ? new Date(Math.max(...times)) : null;
}

/** What the account says about sending now, before the notice's stated reset is considered. */
type UsageHold =
  | { kind: "ready" }
  | { kind: "used_up"; renews: Date | null }
  | { kind: "unverified"; waiting: Waiting };

function usageHold(check: SubscriptionCheck, at: Date): UsageHold {
  if (check.auth !== "subscription") return { kind: "unverified", waiting: "auth" };
  if (check.status === "limited") return { kind: "used_up", renews: exhaustedReset(check, at) };
  if (check.status !== "ready") return { kind: "unverified", waiting: "usage" };
  return { kind: "ready" };
}

/**
 * Without a reset in the notice, the applicable usage windows decide when to continue.
 * Credits and spending notices are limit stops like any other.
 */
function planFor(check: SubscriptionCheck, at: Date): Plan {
  const hold = usageHold(check, at);
  switch (hold.kind) {
    case "unverified":
      return { kind: "check", waiting: hold.waiting };
    case "used_up":
      return hold.renews ? { kind: "reset", resetAt: hold.renews } : { kind: "check", waiting: "usage" };
    case "ready":
      return { kind: "retry" };
  }
}

const providerOff = (provider: string) => canceled("provider_off", `automatic resume is turned off for ${provider}`);
const backgroundOff = () => canceled("background_off", "automatic resume is turned off for background agents");
const subagentCanceled = () => canceled("subagent", "subagents are managed by their parent agent");

/** The tick's attempt at a due job, or Resume now's on the user's request. */
type DeliverMode = "auto" | "manual";

/**
 * What one delivery attempt did. `skipped` (turned off at its time) and `postponed` (moved to
 * when its usage renews or can be checked again) belong to the tick alone.
 */
type Delivery = ResumeNowResult | { result: "skipped" } | { result: "postponed" };

/**
 * When a held continue can go: the used-up window's renewal, or a reset the notice stated, which
 * counts once the account is verified even while its usage is not. Null leaves only a check.
 */
function renewalFor(hold: UsageHold, stated: Date | null): Date | null {
  switch (hold.kind) {
    case "used_up":
      return hold.renews;
    case "unverified":
      return hold.waiting === "auth" ? null : stated;
    case "ready":
      return stated;
  }
}

/** What an attempt reports when the row is no longer the one it was given. */
const staleResult = (row: ResumeJob | null | undefined): ResumeNowResult =>
  row?.state === "sending" ? { result: "sending" } : { result: "changed" };


/**
 * Detects usage-limit stops, keeps one durable resume job per agent, and continues the same
 * agent once its limit resets. Paseo hands plugins an API only inside hooks and RPCs, so the
 * tick waits until a hook has attached it.
 */
export function createResumer(options: {
  store: JobStore;
  /** Where final results are recorded; without one nothing is kept. */
  history?: HistoryStore;
  notify?: (agentId: string, key: string, body: string) => void;
  now?: () => Date;
  random?: () => number;
  /** Null means unreadable settings: wait instead of enabling the public defaults. */
  readSettings?: () => Promise<ProviderSettings | null>;
  /**
   * Null means unreadable settings. A continue still goes with the built-in prompt; overload
   * retries are neither made nor canceled until the Labs switch can be read.
   */
  readResumeSettings?: () => Promise<ResumeSettings | null>;
  readSubscription?: SubscriptionReader;
}) {
  const { store, notify } = options;
  const history: HistoryStore = options.history ?? { list: async () => [], append: async () => {} };
  const now = options.now ?? (() => new Date());
  const readSettings = options.readSettings ?? (async () => DEFAULT_PROVIDER_SETTINGS);
  const readResumeSettings = async (): Promise<ResumeSettings | null> => {
    try { return await (options.readResumeSettings?.() ?? DEFAULT_RESUME_SETTINGS); }
    catch { return null; }
  };
  /** The Labs overload switch; null while it cannot be read. */
  const overloadRetry = async () => (await readResumeSettings())?.overloadRetry ?? null;
  const random = options.random ?? Math.random;
  let paseo: ResumerApi | null = null;
  let ticking = false;
  let activeScans = 0;
  // Also covers the interval between a final job write and its separate history append.
  const finalized = new Map<string, number>();
  /**
   * Each agent's latest session, with the provider it was opened on: the context a reservation saves.
   */
  const launches = new Map<string, { provider: string; context: LaunchContext }>();
  const readSubscription = options.readSubscription ?? createSubscriptionReader();
  /**
   * The session the agent opened on `provider` in this process, else the context its reservation
   * for that provider saved. A session or reservation of another provider is never used: Paseo
   * 0.19 switches a conversation's provider under the same agent, and two Oh My Pi profiles keep
   * their accounts in different places.
   */
  const launchOf = (agentId: string, provider: string, saved: ResumeJob | null | undefined) => {
    const remembered = launches.get(agentId);
    if (remembered?.provider === provider) return { launch: remembered.context };
    return { launch: saved?.provider === provider ? saved.launch : undefined };
  };
  const inspect = async (api: ResumerApi, agent: PaseoAgent, at: Date, { launch }: ReturnType<typeof launchOf>, mode?: "identity" | "usage") => {
    try { return await readSubscription(api, agent, at, launch, mode); }
    catch (error) {
      // An unreadable account is that check's fallback; a closed connection says nothing about it.
      throwIfConnectionClosed(error);
      return unknownCheck();
    }
  };

  /** Whether Paseo treats the agent as background; a workspace read failure is logged once. */
  const unreadableWorkspaces = new Set<string>();
  function isBackground(api: ResumerApi, agent: Pick<PaseoAgent, "id" | "background" | "workspaceId">): Promise<boolean> {
    return readBackground(api, agent, (workspaceId, error) => {
      if (unreadableWorkspaces.has(workspaceId)) return;
      unreadableWorkspaces.add(workspaceId);
      console.error(`[usage-auto-resume] could not read workspace ${workspaceId}; using the agent's own background flag`, String(error));
    });
  }

  /** The session a check verified the reservation's account with, saved so a restart finds the same environment. */
  const verifiedLaunch = (check: SubscriptionCheck, launch: LaunchContext | undefined) => check.identity ? launch : undefined;

  // Only the fields read here, so the request type can grow across Paseo versions.
  function rememberSession(request: Pick<PluginSessionOpenRequest, "agentId" | "provider" | "purpose" | "env"> & { labels?: PluginSessionOpenRequest["labels"] | null }): void {
    // A subagent's session belongs to its parent; nothing here is resumed on its own.
    if (request.purpose === "interactive" && !isSubagent(request)) {
      launches.set(request.agentId, { provider: request.provider, context: captureLaunch(request) });
    }
  }

  async function loadAgent(api: ResumerApi, agentId: string): Promise<PaseoAgent | null> {
    return (await api.agents.ref(agentId).refresh())?.agent ?? null;
  }

  /** Whether a provider is turned on and runs Oh My Pi, so its agents are resumed. */
  async function isResumable(api: ResumerApi, provider: string, settings: ProviderSettings): Promise<boolean> {
    return isProviderOn(provider, settings) && cliFor((await api.config.get()).config, provider) === "omp";
  }

  async function onTurnEnded(event: TurnEnded, api: ResumerApi): Promise<void> {
    try {
      const { outcome } = event;
      // A subagent is the parent's to resume, so its turn end is not inspected: with no row, or a
      // claim left sending, nothing is read or planned. A legacy row is still settled below.
      const subagent = isSubagent(event.agent);
      let seenRow: ResumeJob | null = null;
      if (subagent) {
        seenRow = (await store.list()).find((job) => job.agentId === event.agent.id) ?? null;
        if (!seenRow || seenRow.state === "sending") return;
      }
      const observedAt = now();
      let stop = null;
      let overloaded = false;
      if (outcome.kind !== "canceled") {
        // The event carries an empty timeline, so the agent's own tail is read instead.
        const timeline = itemsOf(await timelineTail(api, event.agent.id));
        stop = detectLimitStop(outcome, timeline, observedAt);
        if (!stop) overloaded = await isOverloadStop(api, event, timeline);
      }
      const kind = turnEventOf(outcome.kind, !!stop, overloaded);
      const { provider } = event.agent;
      const seen = stop || overloaded ? { provider, resetAt: stop?.resetAt ?? null, at: observedAt, overload: overloaded } : undefined;
      await onTurn(api, event.agent.id, provider, kind, seen, subagent ? { subagent, seenRow } : undefined);
    } catch (error) {
      // A daemon stopping mid-turn decides nothing here; the same turn may be seen after a restart.
      if (isConnectionClosed(error)) return log("turn end stopped: the daemon connection closed");
      throw error;
    }
  }

  /**
   * Overload is read on top of the turn event Labs off would see, so anything it cannot read
   * leaves that event: a finished turn still cancels and clears as without Labs.
   */
  async function isOverloadStop(api: ResumerApi, event: TurnEnded, timeline: readonly AgentTimelineItem[]): Promise<boolean> {
    try {
      if (!(await overloadRetry())) return false;
      return cliFor((await api.config.get()).config, event.agent.provider) === "omp" && detectOverloadStop(event.outcome, timeline);
    } catch (error) {
      // An unreadable switch or provider config leaves the event Labs off would see; a closed connection
      // says nothing about it, so it stops the turn end instead.
      throwIfConnectionClosed(error);
      console.error(`[usage-auto-resume] could not check ${event.agent.id} for an overload`, String(error));
      return false;
    }
  }

  function onTurnStarted(agent: { id: string; provider: string }, api: ResumerApi): Promise<void> {
    return onTurn(api, agent.id, agent.provider, "started").catch((error) => {
      if (isConnectionClosed(error)) return log(`turn start of ${agent.id} stopped: the daemon connection closed`);
      throw error;
    });
  }

  /**
   * Applies the table's turn events for a turn of `provider`. The agent is read only when a new
   * message could matter. A cancel or a clear acts on the reservation the event read, by its id,
   * wherever it has moved meanwhile; a stop at a limit is planned by `replan` inside its own write.
   */
  async function onTurn(
    api: ResumerApi,
    agentId: string,
    provider: string,
    event: TurnEvent,
    stop?: SeenStop,
    options?: { subagent: boolean; seenRow: ResumeJob | null },
  ): Promise<void> {
    // A legacy subagent's turn end acts on the row it saw before reading the timeline, so a
    // replacement stored meanwhile is not taken for it.
    const row = options ? options.seenRow : (await store.list()).find((job) => job.agentId === agentId) ?? null;
    // An agent that cannot be read only loses the message check; a finished turn still clears. A
    // closed connection says nothing about the agent, so the turn event stops instead.
    const agent = row?.state === "pending" || event === "limit" || event === "overload"
      ? await loadAgent(api, agentId).catch((error) => {
        throwIfConnectionClosed(error);
        return null;
      })
      : null;
    const action = turnAction(row, agent, event, provider);
    // A reservation that replaced the one read is not this event's.
    const stillSeen = (current: ResumeJob | null, state: ResumeJob["state"]) => !!current && !!row && current.id === row.id && current.state === state;
    if (action.cancel) await retire(agentId, (current) => stillSeen(current, "pending"), action.cancel);
    // A continue already sent was reported when it went, so it is cleared quietly.
    if (action.clearSent) await store.update(agentId, (current) => (stillSeen(current, "sent") ? null : undefined));
    // A subagent is planned by its parent: a legacy row above is settled, but nothing new is made.
    // The hook knows this even when the refreshed snapshot omits the labels.
    if (options?.subagent || (agent && isSubagent(agent))) return;
    if (!action.schedules || !agent || !stop) return;
    const settings = await readSettings();
    if (!settings) return;
    if ((await isResumable(api, agent.provider, settings)) && isUpstreamOn(ompRoute(subscriptionModel(agent)), settings)) {
      await schedule(api, agent, stop, { onlyIfNone: false });
    }
  }

  /**
   * Plans a reservation for a stop seen on `agent`. A stop belongs to the provider it happened on:
   * after Paseo 0.19 switches the agent to another provider, that provider has not stopped, so the
   * stop changes nothing. The account check takes seconds, so the agent is read again just before
   * either write the stop makes (the plan, or the cleanup for API billing), which an agent archived,
   * deleted or switched meanwhile does not get.
   */
  async function schedule(
    api: ResumerApi,
    agent: PaseoAgent,
    seen: SeenStop,
    options: { onlyIfNone: boolean },
  ): Promise<void> {
    // Only a parent agent's stops are resumed; a subagent's reservation is never planned.
    if (isSubagent(agent) || agent.provider !== seen.provider) return;
    const { resetAt: stated, at: observedAt, overload } = seen;
    if (overload && !(await overloadRetry())) return;
    const previous = (await store.list()).find((job) => job.agentId === agent.id);
    // A missed stop is planned unless a reservation is still waiting or being sent; after a sent
    // continue it counts as one more.
    // A pending row of a provider the agent has left does not wait: `replan` replaces it.
    const waits = (row: ResumeJob | null | undefined) => !!row && (row.state === "sending" || (row.state === "pending" && row.provider === seen.provider));
    const alreadyHandled = (row: ResumeJob | null | undefined) => {
      if (waits(row)) return true;
      const at = finalized.get(agent.id);
      if (at === undefined) return false;
      // Renames, labels and marking an agent read also move updatedAt. Only a new prompt
      // can make an already finalized conversation eligible for a missed-stop scan.
      const prompt = Date.parse(agent.lastUserMessageAt ?? "");
      return !(observedAt.getTime() > at && (prompt > at ||
        (row?.state === "sent" && prompt > Date.parse(row.baseline ?? ""))));
    };
    if (options.onlyIfNone && alreadyHandled(previous)) return;
    const session = launchOf(agent.id, seen.provider, previous);
    const { launch } = session;
    const at = now();
    // A notice or capacity failure supplies the schedule; bind identity without reading usage.
    const check = await inspect(api, agent, at, session, stated || overload ? "identity" : "usage");
    if (check.auth === "api") {
      // Only this provider's reservation still waiting is canceled; a continue already sent was
      // reported. The session stays open, so its capture stays too: its next stop must find the
      // same route.
      if (!(await stopStillApplies(api, agent.id, seen.provider))) return;
      const own = (current: ResumeJob) => current.provider === seen.provider;
      await retire(agent.id, (current) => own(current) && current.state === "pending",
        { ...API_ROUTE, title: titleOf(agent) }, { clearSent: own });
      return;
    }
    const plan: Plan = stated ? { kind: "reset", resetAt: stated } : planFor(check, at);
    const settings = await readSettings();
    if (!settings || !isProviderOn(agent.provider, settings)) return;
    const upstream = check.upstream ?? ompRoute(subscriptionModel(agent)) ?? undefined;
    if (!isUpstreamOn(upstream, settings)) return;
    // A background agent is resumed only when the user turns that on.
    const background = await isBackground(api, agent);
    if (background && !settings.resumeBackground) return;
    if (overload && !(await overloadRetry())) return;
    if (!(await stopStillApplies(api, agent.id, seen.provider))) return;
    const stop = {
      id: randomUUID(),
      agentId: agent.id, provider: seen.provider, plan, at: overload ? observedAt : at, baseline: agent.lastUserMessageAt ?? null,
      upstream, policy: settings.policy,
      stoppedAt: observedAt.toISOString(), identity: check.identity, model: subscriptionModel(agent), launch, background,
    };
    // Assigned inside the callback, which TypeScript does not follow.
    let ended = null as { row: ResumeJob; outcome: Outcome } | null;
    let written = null as ResumeJob | null;
    await store.update(agent.id, (current) => {
      if (options.onlyIfNone && (alreadyHandled(current) || previous?.id !== current?.id || previous?.state !== current?.state)) return undefined;
      const next = overload ? replanOverload(current, stop, random) : replan(current, stop);
      if (!next) return undefined;
      // A plan only ends the row it found.
      if (next.end && current) {
        log(`${next.end.outcome} ${agent.id}: ${next.end.detail}`);
        ended = { row: current, outcome: next.end };
      }
      const job = next.write;
      if (!job) return null;
      log(`scheduled ${agent.id} (${agent.provider}) for ${job.dueAt}; ${job.kind === "overload" ? `overload retry ${job.overloadStep} of 3` : plan.kind === "retry" ? `retry ${job.retries} of ${settings.policy?.retryMinutes?.length ?? RETRY_DELAYS_MS.length}` : `reset ${job.resetAt ?? "unknown"}`}`);
      written = job;
      return job;
    });
    // Recorded outside the update so the job file is never held waiting on the history file.
    if (ended) await record(ended.row, { ...ended.outcome, title: titleOf(agent) });
    if (written) {
      await retireIfSwitchedOff(written);
      const id = written.id;
      if (notify && written.enabled && (await store.list()).some((row) => row.id === id && row.state === "pending")) {
        notify(agent.id, written.id, written.waiting ? "Waiting for quota verification." : `Resume scheduled for ${new Date(written.dueAt).toUTCString()}.`);
      }
    }
  }

  /**
   * Whether a stop on `provider` still concerns the agent, read now: it still exists, is not
   * archived, and runs that provider. Archiving or deleting it, or a Paseo 0.19 switch to another
   * provider, during the account check would otherwise leave a reservation the archive hook or the
   * switch never saw. An agent that cannot be read is left to the due-time checks.
   */
  async function stopStillApplies(api: ResumerApi, agentId: string, provider: string): Promise<boolean> {
    let agent: PaseoAgent | null;
    try {
      agent = await loadAgent(api, agentId);
    } catch (error) {
      throwIfConnectionClosed(error);
      return true;
    }
    return !!agent && !agent.archivedAt && agent.provider === provider;
  }

  /**
   * The switches were read before the write, and turning one off sweeps only the reservations
   * stored when it runs. Reading them again after the write closes that gap for both switches: a
   * sweep that ran first is seen here as the switch being off, and one that runs later finds the
   * row. The row stored now decides, as in the sweeps, so one planned again or a switch turned
   * back on meanwhile is left alone. Unreadable settings retire nothing.
   */
  async function retireIfSwitchedOff(job: ResumeJob): Promise<void> {
    const pending = (current: ResumeJob) => current.id === job.id && current.state === "pending";
    const settings = await readSettings();
    if (settings && !isProviderOn(job.provider, settings)) {
      if (await retire(job.agentId, (current) => pending(current) && !isProviderOn(current.provider, settings), providerOff(job.provider))) return;
    }
    if (settings && job.upstream && !isUpstreamOn(job.upstream, settings)) {
      if (await retire(job.agentId, (current) => pending(current) && !isUpstreamOn(current.upstream, settings), providerOff(job.upstream))) return;
    }
    if (settings && !settings.resumeBackground) {
      if (await retire(job.agentId, (current) => pending(current) && current.background === true, backgroundOff())) return;
    }
    if ((await overloadRetry()) === false) {
      await retire(job.agentId, (current) => pending(current) && current.kind === "overload", canceled("overload_off", "overload retry turned off"));
    }
  }

  /** The agent's latest timeline entries, oldest first; none, and a log line, when they cannot be read. */
  async function timelineTail(api: ResumerApi, agentId: string): Promise<AgentTimelineEntry[]> {
    let page;
    try {
      page = await api.agents.ref(agentId).timeline.refetch({ direction: "tail", limit: TAIL_TIMELINE_ITEMS });
    } catch (error) {
      // A timeline this one agent cannot supply counts as empty; a closed connection is not
      // about the agent at all, so the scan or turn end stops there.
      throwIfConnectionClosed(error);
      page = { error: String(error), entries: [] };
    }
    if (page.error) {
      console.error(`[usage-auto-resume] could not read the timeline of ${agentId}`, page.error);
      return [];
    }
    return [...page.entries].sort((left, right) => left.seqStart - right.seqStart);
  }

  /**
   * Finds agents that a limit stopped while this plugin was not running (before install, or
   * during a reload), whose turn_ended was therefore never seen. A failure leaves the agent in
   * `error` with the notice as `lastError`; Oh My Pi over ACP can also end idle with a closing
   * notice. An agent whose runtime Paseo released since is `closed`
   * and keeps that error until its next turn, so it is judged by the error alone: its timeline is
   * not read, which would load the agent again on Paseo 0.18 and earlier. Its stop is counted from
   * updatedAt, which is the stop or a later change to the closed agent, never earlier.
   */
  async function scan(api: ResumerApi): Promise<void> {
    activeScans++;
    try {
      await scanAgents(api);
    } finally {
      activeScans--;
    }
  }

  async function scanAgents(api: ResumerApi): Promise<void> {
    const settings = await readSettings();
    if (!settings) return;
    const { config } = await api.config.get();
    // Visibility does not opt an agent out of recovery, so background work is scanned too.
    const filter = { statuses: ["idle", "error", "closed"] satisfies PaseoAgent["status"][], includeBackground: true };
    const query: NonNullable<Parameters<ResumerApi["agents"]["list"]>[0]> = {
      filter,
      sort: [{ key: "updated_at", direction: "desc" }],
      page: { limit: 200 },
    };
    const { entries } = await api.agents.list(query);
    const since = now().getTime() - SCAN_WINDOW_MS;
    for (const [id, at] of finalized) if (at < since) finalized.delete(id);
    for (const entry of await history.list()) {
      const at = Date.parse(entry.at);
      if (at >= since && at > (finalized.get(entry.agentId) ?? -Infinity)) finalized.set(entry.agentId, at);
    }
    const jobs = new Map((await store.list()).map((job) => [job.agentId, job]));
    for (const { agent } of entries) {
      // A subagent is the parent's to resume, so it is skipped before any workspace or timeline read.
      if (isSubagent(agent)) continue;
      if (!isProviderOn(agent.provider, settings) || cliFor(config, agent.provider) !== "omp" || agent.archivedAt) continue;
      if (!isUpstreamOn(ompRoute(subscriptionModel(agent)), settings)) continue;
      const existing = jobs.get(agent.id);
      if (existing?.state === "sending" || (existing?.state === "pending" && existing.provider === agent.provider)) continue;
      if (Date.parse(agent.updatedAt) <= (finalized.get(agent.id) ?? -Infinity)) continue;
      if (Date.parse(agent.updatedAt) < since) continue;
      // Paseo also moves a closed agent's updatedAt when it is marked read, renamed, labelled or restored,
      // so its error is recent only if the prompt of the turn that failed is.
      if (agent.status === "closed" && !(Date.parse(agent.lastUserMessageAt ?? "") >= since)) continue;
      if (agent.activeTurn || agent.pendingPermissions.length > 0 || agent.attentionReason === "permission") continue;
      // Read the workspace only for agents that could be scheduled; it is not needed to filter.
      if (!settings.resumeBackground && (await isBackground(api, agent))) continue;
      // Paseo moves updatedAt when a turn ends, so a prompt recorded after it is a new message.
      const observedAt = new Date(agent.updatedAt);
      let stop = null;
      if (agent.status !== "idle" && agent.lastError) {
        stop = detectLimitStop({ kind: "failed", error: { message: agent.lastError } }, [], observedAt);
      }
      // A generic saved error can hide the closing notice Oh My Pi leaves instead.
      if (!stop && agent.status !== "closed") {
        stop = detectLimitStop({ kind: "completed" }, itemsOf(await timelineTail(api, agent.id)), observedAt);
      }
      if (stop) await schedule(api, agent, { provider: agent.provider, resetAt: stop.resetAt, at: observedAt }, { onlyIfNone: true });
    }
  }

  /**
   * Adds how a reservation ended to the history, described by that row; a failed write is logged
   * and never stops a resume.
   */
  async function record(row: ResumeJob, outcome: Outcome): Promise<void> {
    const { agentId, provider, kind } = row;
    finalized.set(agentId, now().getTime());
    if (outcome.outcome === "continued" || outcome.outcome === "send_failed" || outcome.outcome === "gave_up") {
      notify?.(agentId, `${row.id}:${outcome.outcome}`, outcome.outcome === "continued" ? "Continue sent." :
        outcome.outcome === "gave_up" ? "Retry limit reached. Open the conversation to continue." : "Could not send the continue prompt.");
    }
    await history.append({ agentId, provider, ...(kind ? { kind } : {}), model: row.model, upstream: row.upstream,
      scheduledAt: row.stoppedAt, outcome: outcome.outcome, reason: outcome.reason, title: outcome.title ?? null, trigger: outcome.trigger })
      .catch((error) => console.error("[usage-auto-resume] could not record history", String(error)));
  }

  /**
   * Removes the agent's job when `matches` accepts the current row, then logs and records why.
   * A sent record `matches` rejects is removed in the same update without a report when
   * `clearSent` accepts it; a continue still being sent keeps its claim.
   * Returns whether a matching job was removed; one that changed meanwhile is left alone, or only
   * cleared, and nothing is recorded.
   */
  async function retire(agentId: string, matches: (current: ResumeJob) => boolean, outcome: Outcome, options: { clearSent?: (current: ResumeJob) => boolean } = {}): Promise<boolean> {
    // Assigned inside the callback, which TypeScript does not follow.
    let removed = null as ResumeJob | null;
    await store.update(agentId, (current) => {
      if (!current) return undefined;
      if (!matches(current)) return current.state === "sent" && options.clearSent?.(current) ? null : undefined;
      removed = current;
      return null;
    });
    if (!removed) return false;
    log(outcome.outcome === "interrupted" ? `dropped interrupted continue for ${agentId}` : `${outcome.outcome} ${agentId}: ${outcome.detail}`);
    await record(removed, outcome);
    return true;
  }

  /** An archived agent's reservation goes with it; a continue already sent is cleared quietly. */
  async function forget(agentId: string): Promise<void> {
    launches.delete(agentId);
    await retire(agentId, (job) => job.state === "pending", canceled("archived", "agent was archived"), { clearSent: () => true });
  }

  /**
   * A used-up window, or a stated reset still ahead, moves a due job to when it renews; unverified
   * auth or usage moves it to the next check. False when nothing holds it.
   */
  async function postpone(job: ResumeJob, check: SubscriptionCheck, at: Date, launch: ResumeJob["launch"], policy?: SchedulePolicy): Promise<boolean> {
    const hold = usageHold(check, at);
    const stated = job.resetAt && Date.parse(job.resetAt) > at.getTime() ? new Date(job.resetAt) : null;
    const renewsAt = renewalFor(hold, stated);
    if (hold.kind === "ready" && !renewsAt) return false;
    const waiting = hold.kind === "unverified" ? hold.waiting : "usage";
    let beganWaiting = false;
    await store.update(job.agentId, (current) => {
      if (!current || !isSameJob(current, job) || !current.enabled) return undefined;
      const next = postponed(current, { renewsAt, waiting, identity: check.identity, at, usedUp: hold.kind === "used_up", launch: verifiedLaunch(check, launch) }, policy);
      beganWaiting = !current.waiting && !!next.waiting;
      return next;
    });
    if (beganWaiting) notify?.(job.agentId, `${job.id}:waiting`, "Waiting for quota verification.");
    return true;
  }

  /**
   * One delivery attempt: the due-time checks of the table in docs/behavior.md, then the claim
   * and the send. Resume now differs where the table says. Only the tick skips or postpones, so
   * each mode gets its own result type.
   */
  function deliver(job: ResumeJob, api: ResumerApi, at: Date, mode: "auto"): Promise<Delivery>;
  function deliver(job: ResumeJob, api: ResumerApi, at: Date, mode: "manual", permit?: FallbackPermit): Promise<ResumeNowResult>;
  async function deliver(job: ResumeJob, api: ResumerApi, at: Date, mode: DeliverMode, permit?: FallbackPermit): Promise<Delivery> {
    if (!permit && fallback.busy(job)) return { result: "busy" };
    const routeJob = permit ? { ...job, ...permit, upstream: permit.model.split("/")[0] } : job;
    const manual = mode === "manual";
    // Its results say Resume now caused them; the tick's carry no trigger.
    const trigger = manual ? "manual" : undefined;
    const same = (current: ResumeJob) => isSameJob(current, job);
    const cancel = async (outcome: Cancellation): Promise<Delivery> =>
      await retire(job.agentId, same, { ...outcome, trigger }) ? { result: "canceled", reason: outcome.reason } : { result: "changed" };
    const gated = async (gate: Exclude<Gate, null>, title: string | null): Promise<Delivery> => {
      // A turn holds the continue without reading usage; the tick tries again after it.
      if (gate === "wait") return { result: "busy" };
      if (gate !== "skip") return cancel({ ...gate, title });
      // Switching it back on just now keeps it; the next tick sends it.
      const removed = await retire(job.agentId, (current) => same(current) && !current.enabled, { outcome: "skipped", detail: "turned off in Auto Resume" });
      return removed ? { result: "skipped" } : { result: "changed" };
    };
    const labsGate = async (title: string | null): Promise<Delivery | null> => {
      if (job.kind !== "overload") return null;
      const on = await overloadRetry();
      if (on === null) return { result: "unavailable" };
      return on ? null : cancel({ ...canceled("overload_off", "overload retry turned off"), title });
    };
    const checkProvider = async (title: string | null): Promise<Delivery | ProviderSettings> => {
      const settings = await readSettings();
      if (!settings) return { result: "unavailable" };
      if (!isProviderOn(job.provider, settings)) return cancel({ ...providerOff(job.provider), title });
      return settings;
    };
    const checkAgent = async (
      agent: PaseoAgent | null,
      settings: ProviderSettings,
      title: string | null,
    ): Promise<Delivery | PaseoAgent> => {
      // A subagent is the parent's to resume: a reservation made before this check ends here, ahead
      // of the background switch and every other check, like an agent that is gone.
      if (agent && isSubagent(agent)) return cancel({ ...subagentCanceled(), title });
      // Step 2 precedes the agent's state: the stored flag decides on its own, even when the agent
      // is gone, and a row written before the switch existed reads the agent when it still exists.
      if (!settings.resumeBackground && (job.background === true || (agent && (await isBackground(api, agent))))) {
        return cancel({ ...backgroundOff(), title });
      }
      if (permit && !isUpstreamOn(routeJob.upstream, settings)) return { result: "changed" };
      const gate = agentGate(routeJob, agent, mode);
      if (gate && typeof gate !== "string" && gate.reason === "model_changed" && (permit || fallback.busy(job))) return { result: "changed" };
      if (gate) return gated(gate, title);
      // agentGate returned null, which it only does for an agent it found.
      const upstream = job.upstream ?? ompRoute(job.model ?? subscriptionModel(agent!));
      if (upstream && !isUpstreamOn(upstream, settings)) return cancel({ ...providerOff(upstream), title });
      // Resume now is an explicit request; only automatic continues observe pauses and caps.
      if (!manual) {
        const reached = boundReached(job.attempts, job.kind ? 0 : job.retries, settings.policy);
        if (reached) {
          await retire(job.agentId, same, { ...reached, title });
          return { result: "skipped" };
        }
        const time = now().getTime();
        const adjusted = applyTiming(job, settings.policy, time);
        if (Date.parse(adjusted.dueAt) > time) {
          await store.update(job.agentId, (current) => current && same(current) && current.enabled
            ? applyTiming(current, settings.policy, time) : undefined);
          return { result: "postponed" };
        }
      }
      return agent!;
    };

    const labs = await labsGate(null);
    if (labs) return labs;
    const settings = await checkProvider(null);
    if ("result" in settings) return settings;
    if (cliFor((await api.config.get()).config, job.provider) !== "omp") {
      return cancel(canceled("unsupported_cli", `${job.provider} no longer runs Oh My Pi`));
    }
    const preAgent = await loadAgent(api, job.agentId);
    const title = preAgent && titleOf(preAgent);
    const agent = await checkAgent(preAgent, settings, title);
    if ("result" in agent) return agent;
    const session = launchOf(job.agentId, job.provider, job);
    const report = await inspect(api, agent, at, session);
    // A formerly bound login disappearing must not downgrade delivery to notice-only.
    const check = routeJob.identity && !report.identity && report.auth === "subscription"
      ? unknownCheck() : report;
    if (check.upstream && !isUpstreamOn(check.upstream, settings)) {
      return permit ? { result: "changed" } : cancel({ ...providerOff(check.upstream), title });
    }
    if (permit && (check.auth !== "subscription" || check.identity !== permit.identity || check.status !== "ready")) return { result: "changed" };
    if (check.auth === "api") return cancel({ ...API_ROUTE, title });
    if (routeJob.identity && check.identity && routeJob.identity !== check.identity) {
      return cancel({ ...ACCOUNT_CHANGED, title });
    }
    if (manual) {
      // Only the account's own usage holds a continue the user asked for; the notice may be outdated.
      const hold = usageHold(check, at);
      if (hold.kind !== "ready") {
        // Blocked, it keeps its time and switch, but the account and the session that verified it are still saved.
        const update = { identity: check.identity, launch: verifiedLaunch(check, session.launch) };
        if (verified(job, update)) {
          await store.update(job.agentId, (current) => current && same(current) ? verified(current, update) : undefined);
        }
      }
      if (hold.kind === "used_up") return { result: "used_up", until: hold.renews?.toISOString() ?? null };
      if (hold.kind === "unverified") return { result: "unverified", waiting: hold.waiting };
    } else if (await postpone(job, check, at, session.launch, settings.policy)) {
      return { result: "postponed" };
    }
    // Once usage lets the continue go, and before the second reading below, so a provider switched
    // during this read is still seen: the prompts the timeline recorded stand in for a message time
    // the agent record lost. On Paseo 0.18 and earlier, reading the timeline loads a closed agent,
    // which the continue would reopen anyway. One that cannot be read leaves the agent's message
    // time to decide.
    if (job.stoppedAt && promptRecordedAfter(await timelineTail(api, job.agentId), job.stoppedAt)) {
      return cancel({ ...NEW_MESSAGE, title });
    }
    // The usage lookup takes seconds, and Paseo's send unarchives an agent, clears its permission
    // requests and replaces a running turn, so the agent and the switches are read once more just
    // before the claim. The agent is read first, then the provider settings and the workspace's
    // background flag, and Labs last, so a switch turned off during any of them is seen.
    const latestAgent = await loadAgent(api, job.agentId);
    const latestTitle = (latestAgent && titleOf(latestAgent)) ?? title;
    const currentSettings = await checkProvider(latestTitle);
    if ("result" in currentSettings) return currentSettings;
    if (check.upstream && !isUpstreamOn(check.upstream, currentSettings)) {
      return permit ? { result: "changed" } : cancel({ ...providerOff(check.upstream), title: latestTitle });
    }
    const rechecked = await checkAgent(latestAgent, currentSettings, latestTitle);
    if ("result" in rechecked) return rechecked;
    const latestLabs = await labsGate(latestTitle);
    if (latestLabs) return latestLabs;
    // Claim before sending so a crash mid-send, or a tick and Resume now at once, never delivers
    // a second continue. The current row decides: the job may have been turned off while the
    // agent was being checked, which only stops the tick.
    // Assigned inside the callback, which TypeScript does not follow. The returned row cannot
    // tell: a row another attempt already claimed comes back unchanged, also as `sending`.
    // The note is taken from the claimed row, not `job`: one saved while the agent was being
    // checked must go with it, and `isSameJob` ignores notes so that saving one never fails a claim.
    let won = false as boolean;
    let note: string | undefined;
    const latest = await store.update(job.agentId, (current) => {
      if (!current || !isSameJob(current, job) || ((!manual || permit) && !current.enabled) || (!permit && fallback.busy(job))) return undefined;
      won = true;
      note = current.note;
      return claimed(permit ? { ...current, ...permit, upstream: routeJob.upstream } : current, check.identity, verifiedLaunch(check, session.launch));
    });
    if (!won) return staleResult(latest);
    // Read once claimed, so a prompt saved while the agent was being checked is the one sent. A
    // failure here must not leave the claim behind, so it falls back to the built-in prompt.
    const custom = (await readResumeSettings())?.continuePrompt ?? null;
    try {
      // A turn that starts after the last check is steered, not replaced, where the provider can.
      await api.agents.ref(job.agentId).send(continuePrompt({ custom, note, kind: job.kind }), { activeTurnBehavior: "steer" });
    } catch (error) {
      // A send cut by the daemon closing may already have gone, and its claim is what the next
      // start's recover() drops as interrupted. Only a real send failure is reported as one.
      if (isConnectionClosed(error)) throw error;
      await store.update(job.agentId, (current) => (current?.state === "sending" && current.id === job.id ? null : undefined));
      console.error(`[usage-auto-resume] could not continue ${job.agentId}`, String(error));
      await record(routeJob, { outcome: "send_failed", title: latestTitle, trigger });
      return { result: "send_failed" };
    }
    // The sent row stays until the agent's next turn ends, which clears it without a report. The
    // note went with the continue, so the user's text is not kept any longer.
    await store.update(job.agentId, (current) => (current?.state === "sending" && current.id === job.id ? sent(current) : undefined));
    log(`continued ${job.agentId}${manual ? " on request" : ""}`);
    await record(routeJob, { outcome: "continued", title: latestTitle, trigger });
    return { result: "sent" };
  }

  const fallback = createFallback({
    store, now, loadAgent, readSettings, isBackground,
    inspect: (api, agent, job) => inspect(api, agent, now(), launchOf(job.agentId, job.provider, job)),
    send: (api, job, permit) => deliver(job, api, now(), "manual", permit),
  });

  // Spending is irreversible. Recheck the exact reservation after the CLI has refreshed the offer.
  async function canSpend(api: ResumerApi, agentId: string, pin: Required<Pin>) {
    const job = (await store.list()).find((entry) => entry.agentId === agentId);
    if (!job?.enabled || pinned(job, pin) !== "pending" || job.kind || !job.identity || !job.model || fallback.busy(job)) return false;
    const agent = await loadAgent(api, agentId);
    if (!agent || isSubagent(agent) || agentGate(job, agent, "manual")) return false;
    const settings = await readSettings();
    if (!settings || !isProviderOn(job.provider, settings) || !isUpstreamOn(job.upstream, settings)) return false;
    if (!settings.resumeBackground && (job.background || await isBackground(api, agent))) return false;
    if (cliFor((await api.config.get()).config, job.provider) !== "omp") return false;
    if (job.stoppedAt && promptRecordedAfter(await timelineTail(api, agentId), job.stoppedAt)) return false;
    const check = await inspect(api, agent, now(), launchOf(agentId, job.provider, job));
    if (check.identity !== job.identity || check.status !== "limited" || !isUpstreamOn(check.upstream, settings)) return false;
    const latest = await loadAgent(api, agentId);
    if (!latest || isSubagent(latest) || agentGate(job, latest, "manual")) return false;
    const current = await readSettings();
    if (!current || !isProviderOn(job.provider, current) || !isUpstreamOn(job.upstream ?? check.upstream ?? ompRoute(job.model), current)) return false;
    if (!current.resumeBackground && (job.background || await isBackground(api, latest))) return false;
    return (await store.list()).some((entry) => entry.enabled && entry.agentId === agentId && isSameJob(entry, job)) && !fallback.busy(job);
  }

  /** Sends the continue now if the agent and its usage allow it, for the reservation and time the screen showed. */
  async function resumeNow(api: ResumerApi, agentId: string, pin: Required<Pin>): Promise<ResumeNowResult> {
    const job = (await store.list()).find((entry) => entry.agentId === agentId) ?? null;
    const state = pinned(job, pin);
    if (!job || state !== "pending") return { result: state === "pending" ? "changed" : state };
    log(`resume now requested for ${agentId}`);
    return deliver(job, api, now(), "manual");
  }

  /**
   * Turning a provider off also retires the reservations it already has: it concerns the agent,
   * so whatever pending reservation is stored when the write happens goes, moved or not. That
   * pass reads no agent, so a disconnect or refresh failure cannot keep a disabled provider's
   * rows alive. The background switch retires a row only after the live agent confirms it is not
   * a subagent, and re-reads the switch before the write: a live subagent, an agent that cannot
   * be read, or an unattached API is left for delivery to cancel with the right reason.
   */
  async function reconcileProviders(): Promise<void> {
    const settings = await readSettings();
    if (!settings) return;
    const jobs = await store.list();
    // Pass 1: disabled providers, with no agent lookups, so nothing about an agent can block it.
    for (const job of jobs) {
      if (job.state !== "pending" || isProviderOn(job.provider, settings)) continue;
      // The row stored when the write happens decides, so a reservation turned on again meanwhile stays.
      await retire(job.agentId, (current) => current.state === "pending" && !isProviderOn(current.provider, settings),
        providerOff(job.provider));
    }
    // Existing jobs keep their underlying time so clearing a pause does not strand them.
    const time = now().getTime();
    for (const job of jobs) {
      if (job.state !== "pending" || !isProviderOn(job.provider, settings)) continue;
      if (job.upstream && !isUpstreamOn(job.upstream, settings)) {
        await retire(job.agentId, (current) => isSameJob(current, job), providerOff(job.upstream));
        continue;
      }
      if (!settings.policy && !job.unpausedDueAt) continue;
      if (applyTiming(job, settings.policy, time) !== job) {
        await store.update(job.agentId, (current) =>
          current && isSameJob(current, job) ? applyTiming(current, settings.policy, time) : undefined);
      }
    }
    // Pass 2: the background switch, only once an agent can be read and it is off.
    if (settings.resumeBackground || !paseo) return;
    for (const job of jobs) {
      if (job.state !== "pending" || !isProviderOn(job.provider, settings) || job.background !== true) continue;
      let agent: PaseoAgent | null;
      try {
        agent = await loadAgent(paseo, job.agentId);
      } catch (error) {
        // The rest of this pass can read nothing either; leaving the row is safer than guessing.
        if (isConnectionClosed(error)) return log("provider reconciliation stopped: the daemon connection closed");
        continue;
      }
      // A live subagent is delivery's to cancel, and an unreadable one says nothing about it.
      if (agent && isSubagent(agent)) continue;
      // The switch may have been turned back on while the agent was read, and a row may have been
      // replaced meanwhile: only the reservation checked above is retired.
      const latest = await readSettings();
      if (!latest || latest.resumeBackground) return;
      await retire(job.agentId, (current) => current.state === "pending" && current.id === job.id
        && !latest.resumeBackground && current.background === true, backgroundOff());
    }
  }

  /** Labs off retires pending capacity retries; enabling never restores them, and unreadable settings keep them. */
  async function reconcileOverload(): Promise<void> {
    if ((await overloadRetry()) !== false) return;
    for (const job of await store.list()) {
      if (job.kind !== "overload" || job.state !== "pending") continue;
      await retire(job.agentId, (current) => current.state === "pending" && current.kind === "overload",
        canceled("overload_off", "overload retry turned off"));
    }
  }

  async function tick(): Promise<void> {
    const api = paseo;
    if (!api || ticking) return;
    ticking = true;
    try {
      const at = now();
      for (const job of await store.list()) {
        if (job.state !== "pending" || Date.parse(job.dueAt) > at.getTime()) continue;
        try {
          await deliver(job, api, at, "auto");
        } catch (error) {
          // The rest of this tick can read nothing either; the reservation stays as it was and
          // the next tick after a reconnect tries again.
          if (isConnectionClosed(error)) return log("due checks stopped: the daemon connection closed");
          console.error(`[usage-auto-resume] resume check failed for ${job.agentId}`, String(error));
        }
      }
    } finally {
      ticking = false;
    }
  }

  /** Called from every hook; the first one after a start scans for missed stops and runs due jobs. */
  function attach(api: ResumerApi): Promise<void> {
    const first = paseo === null;
    paseo = api;
    if (!first) return Promise.resolve();
    return reconcileProviders().then(reconcileOverload).then(() => scan(api))
      .catch((error) => {
        // The daemon stopping mid-scan is expected; only a real failure is an error.
        if (isConnectionClosed(error)) log("startup scan stopped: the daemon connection closed");
        else console.error("[usage-auto-resume] startup scan failed", String(error));
      })
      .then(tick);
  }

  /**
   * A setting that widens what is scanned (the background switch) looks for missed stops at once,
   * when the API is attached; otherwise the next attach's scan covers it.
   */
  function scanIfAttached(): Promise<void> {
    const api = paseo;
    if (!api) return Promise.resolve();
    return scan(api).catch((error) => {
      if (isConnectionClosed(error)) return log("rescan stopped: the daemon connection closed");
      console.error("[usage-auto-resume] scan after enabling background agents failed", String(error));
    });
  }

  /** Timer-driven recovery is best effort. Never overlap slow timeline or account reads. */
  async function periodicScan(): Promise<void> {
    if (!paseo || activeScans) return;
    try {
      await scan(paseo);
    } catch (error) {
      if (isConnectionClosed(error)) return log("periodic scan stopped: the daemon connection closed");
      console.error("[usage-auto-resume] periodic scan failed", String(error));
    }
  }

  /** A job left mid-send by a crash may already have been delivered, so it is dropped. */
  async function recover(): Promise<void> {
    for (const job of await store.list()) {
      if (job.state !== "sending") continue;
      await retire(job.agentId, (current) => current.state === "sending", { outcome: "interrupted" });
    }
  }

  /** Jobs still ahead, with the agent's title and project for display. */
  async function listScheduled(api: ResumerApi): Promise<ScheduledJob[]> {
    const jobs = (await store.list()).filter((job) => job.state === "pending" || job.state === "sending");
    const policy = jobs.length ? (await readSettings())?.policy : undefined;
    const timing = policy && { graceMinutes: policy.graceMinutes, snoozeUntil: policy.snoozeUntil, quietHours: policy.quietHours };
    const labels = providerLabels(api);
    const [rows] = await Promise.all([
      Promise.all(
        jobs.map(async (job): Promise<ScheduledJob> => {
          // A disappeared agent only loses its title and project; a closed connection would make
          // every row look gone, so the RPC fails instead.
          const loaded = await api.agents
            .ref(job.agentId)
            .refresh()
            .catch((error) => {
              throwIfConnectionClosed(error);
              return null;
            });
          const label = (await labels).get(job.provider);
          const model = loaded ? subscriptionModel(loaded.agent) : undefined;
          return {
            ...(job.kind ? { kind: job.kind } : {}),
            id: job.id,
            agentId: job.agentId,
            provider: job.provider,
            ...(label ? { providerLabel: label } : {}),
            ...(model ? { model } : {}),
            ...(job.upstream ? { upstream: job.upstream } : {}),
            workspaceId: loaded?.agent.workspaceId ?? null,
            title: loaded ? titleOf(loaded.agent) : null,
            projectName: loaded?.project?.projectName ?? null,
            workspaceName: loaded?.project?.workspaceName ?? null,
            resetAt: job.resetAt,
            dueAt: job.dueAt,
            ...(timing ? { timing } : {}),
            enabled: job.enabled,
            sending: job.state === "sending",
            waiting: job.waiting,
            note: job.note,
            // The stored flag is authoritative; a row written before it existed reads the agent.
            background: job.background ?? (loaded ? await isBackground(api, loaded.agent) : false),
          };
        }),
      ),
      // Joined even when no row above needs a name, so a closed connection fails this request
      // instead of rejecting with nobody listening.
      labels,
    ]);
    return rows.sort((left, right) => left.dueAt.localeCompare(right.dueAt));
  }

  /** Recent results, newest first, named and placed by the live agent when it still exists. */
  async function listHistory(api: ResumerApi): Promise<HistoryRow[]> {
    const entries = await history.list();
    const labels = providerLabels(api);
    const ids = [...new Set(entries.map((entry) => entry.agentId))];
    const [pairs, labelOf] = await Promise.all([
      Promise.all(ids.map(async (id) => {
        const loaded = await api.agents.ref(id).refresh().catch((error) => {
          throwIfConnectionClosed(error);
          return null;
        });
        return [id, loaded ? { agent: loaded.agent, background: await isBackground(api, loaded.agent) } : null] as const;
      })),
      // Joined beside the agent reads, so either failure reaches the caller as this request's.
      labels,
    ]);
    const agents = new Map(pairs);
    return entries.map((entry) => {
      const live = agents.get(entry.agentId);
      const agent = live?.agent;
      const label = labelOf.get(entry.provider);
      return {
        ...entry,
        ...(label ? { providerLabel: label } : {}),
        title: (agent && titleOf(agent)) || entry.title,
        workspaceId: agent?.workspaceId ?? null,
        archived: !!agent?.archivedAt,
        background: live?.background ?? false,
      };
    });
  }

  /** Turns one pending job on or off, for the reservation and time the screen showed. */
  async function setEnabled(agentId: string, pin: Required<Pin>, enabled: boolean): Promise<boolean> {
    let changed = false;
    await store.update(agentId, (current) => {
      if (pinned(current, pin) !== "pending") return undefined;
      changed = true;
      log(`${enabled ? "turned on" : "turned off"} ${agentId}`);
      return switched(current!, enabled);
    });
    return changed;
  }

  /**
   * Turns the jobs the screen showed on or off and counts the ones that flipped. Jobs scheduled
   * after the screen loaded are not in `jobs`, and one being sent is no longer pending.
   */
  async function setAllEnabled(enabled: boolean, jobs: ReadonlyArray<{ agentId: string } & Required<Pin>>): Promise<number> {
    let changed = 0;
    for (const { agentId, ...pin } of jobs) {
      await store.update(agentId, (current) => {
        if (pinned(current, pin) !== "pending" || current!.enabled === enabled) return undefined;
        changed += 1;
        log(`${enabled ? "turned on" : "turned off"} ${agentId}`);
        return switched(current!, enabled);
      });
    }
    return changed;
  }

  /**
   * Saves or, when blank, removes the note sent with one pending job's continue. Its time and
   * switch stay as they are. The note is for the reservation, not its time, so the pin is the
   * reservation alone: one moved since the screen showed it still takes it. The log never has the text.
   */
  async function setNote(agentId: string, pin: { id: string }, note: string): Promise<SetNoteResult> {
    const text = note.trim();
    let result: SetNoteResult = { changed: false, reason: "changed" };
    await store.update(agentId, (current) => {
      const state = pinned(current, { id: pin.id });
      if (state !== "pending") {
        result = { changed: false, reason: state };
        return undefined;
      }
      result = { changed: true };
      log(`note ${text ? "updated" : "removed"} for ${agentId}`);
      return noted(current!, text);
    });
    return result;
  }

  /**
   * Moves one pending job to `newDueAt` and turns it on, like changing an alarm's time, for the
   * reservation and time the screen showed.
   */
  async function reschedule(agentId: string, pin: Required<Pin>, newDueAt: string): Promise<RescheduleResult> {
    let result: RescheduleResult = { changed: false, reason: "changed" };
    const at = now();
    const target = new Date(newDueAt);
    const settings = await readSettings();
    if (!settings) return result;
    await store.update(agentId, (current) => {
      const state = pinned(current, pin);
      if (state !== "pending") {
        result = { changed: false, reason: state };
        return undefined;
      }
      if (!current) return undefined;
      const { earliest, earliestMinute, latest } = rescheduleWindow(current.resetAt, at.getTime(), settings.policy);
      const allowed = allowedAt(target.getTime(), settings.policy);
      if (target.getTime() < earliest || allowed > target.getTime()) {
        const next = allowedAt(wholeMinuteAtOrAfter(Math.max(earliestMinute, allowed)), settings.policy);
        result = { changed: false, reason: "too-early", earliest: new Date(next).toISOString() };
        return undefined;
      }
      if (target.getTime() > latest) {
        result = { changed: false, reason: "too-late" };
        return undefined;
      }
      const next = target.toISOString();
      result = { changed: true, dueAt: next };
      log(`rescheduled ${agentId} for ${next} (was ${current.dueAt}${current.enabled ? "" : "; turned on"})`);
      return rescheduled(current, next);
    });
    return result;
  }

  /** Reservations still waiting to be sent, for the automatic saved-reset pass. */
  const pendingJobs = async () => (await store.list()).filter((job) => job.state === "pending");

  return {
    rememberSession,
    attach,
    api: () => paseo,
    pendingJobs,
    onTurnEnded,
    onTurnStarted,
    forget,
    tick,
    recover,
    scan,
    scanIfAttached,
    periodicScan,
    listScheduled,
    listHistory,
    setEnabled,
    setAllEnabled,
    reschedule,
    setNote,
    resumeNow,
    canSpend,
    fallback: fallback.handle,
    reconcileProviders,
    reconcileOverload,
  };
}
