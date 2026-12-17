import { allowedAt } from "../shared/policy";
import type { QuotaRow } from "../shared/insights";
import type { ResumeNowResult } from "../shared/rpc";
import { isProviderOn, isUpstreamOn, type ProviderSettings } from "../shared/settings";
import type { ResumeJob } from "./store";

/** A saved reset is not worth spending when the normal reset is this close. */
export const MIN_WAIT_MS = 5 * 60_000;

type Pin = { id: string; dueAt: string };

interface Spender<Api> {
  canSpend(api: Api, agentId: string, pin: Pin): Promise<boolean>;
  spend(api: Api, agentId: string, credit: string, beforeSpend?: () => Promise<boolean>): Promise<void>;
  resumeNow(api: Api, agentId: string, pin: Pin): Promise<ResumeNowResult>;
}

/**
 * The one guarded sequence that spends a saved reset, shared by the manual RPC and the automatic
 * pass: the reservation is checked before and again right before the CLI command, and the
 * continue goes only after a confirmed spend. `guard` adds a caller's own check to both.
 */
export async function spendSavedReset<Api>(
  deps: Spender<Api>, api: Api, agentId: string, credit: string, pin: Pin,
  hooks: { guard?: () => Promise<boolean>; onAttempt?: () => void; onSpent?: () => void } = {},
): Promise<{ spent: boolean; delivery: ResumeNowResult }> {
  const allowed = async () => (!hooks.guard || await hooks.guard()) && deps.canSpend(api, agentId, pin);
  if (!await allowed()) return { spent: false, delivery: { result: "changed" } };
  hooks.onAttempt?.();
  await deps.spend(api, agentId, credit, allowed);
  hooks.onSpent?.();
  return { spent: true, delivery: await deps.resumeNow(api, agentId, pin) };
}

export interface AutoResetDeps<Api> extends Spender<Api> {
  /** The attached Paseo API; null until a hook or screen has handed one over. */
  api(): Api | null;
  /** Null while settings are unreadable: nothing is spent then. */
  readSettings(): Promise<ProviderSettings | null>;
  pending(): Promise<ResumeJob[]>;
  list(api: Api, input: { agentId: string; refresh: boolean }): Promise<{ rows: QuotaRow[] }>;
  notify(agentId: string, key: string, body: string): void;
  now?: () => number;
}

/**
 * Spends a saved reset on its own for a waiting reservation, only when the user turned that on.
 * Each reservation time gets one attempt: a failed or unconfirmed spend is never retried, and the
 * normal scheduled continue stays as it was.
 */
export function createAutoReset<Api>(deps: AutoResetDeps<Api>) {
  const now = deps.now ?? Date.now;
  const attempted = new Set<string>();
  let running = false;

  /** Whether the option is on and the moment is outside snooze and quiet hours. */
  const permitted = async (job: ResumeJob) => {
    const settings = await deps.readSettings();
    if (!settings?.autoUseReset || !isProviderOn(job.provider, settings) || !isUpstreamOn(job.upstream, settings)) return false;
    const at = now();
    return allowedAt(at, settings.policy) === at;
  };

  const eligible = (job: ResumeJob) =>
    job.state === "pending" && job.enabled && !job.kind && !!job.identity && !!job.model
    && Date.parse(job.dueAt) - now() >= MIN_WAIT_MS;

  async function attempt(api: Api, job: ResumeJob): Promise<void> {
    const key = `${job.id}|${job.dueAt}`;
    if (attempted.has(key) || !eligible(job) || !await permitted(job)) return;
    const { rows } = await deps.list(api, { agentId: job.agentId, refresh: true });
    const row = rows.find((entry) => entry.bound && entry.status === "limited" && entry.credit);
    if (!row?.credit) return;
    // The option can be switched off, or the reservation can move, while the quota was read.
    if (!await permitted(job) || !eligible(job)) return;
    const upstream = job.upstream ?? row.provider;
    const notifyKey = `${job.id}:saved-reset`;
    let turnedOff = false;
    let spent = false;
    try {
      await spendSavedReset(deps, api, job.agentId, row.credit, { id: job.id, dueAt: job.dueAt }, {
        guard: async () => {
          const allowed = await permitted(job);
          turnedOff ||= !allowed;
          return allowed;
        },
        onAttempt: () => attempted.add(key),
        onSpent: () => {
          spent = true;
          deps.notify(job.agentId, notifyKey, `Used a saved reset for ${upstream}`);
        },
      });
    } catch (error) {
      // Switching the option off mid-way is the user's choice, not a failure to announce.
      if (!spent && !turnedOff && attempted.has(key)) {
        deps.notify(job.agentId, notifyKey, "Could not use a saved reset; resume will wait for the normal reset");
      }
      throw error;
    }
  }

  async function tick(): Promise<void> {
    const api = deps.api();
    if (!api || running) return;
    running = true;
    try {
      const jobs = await deps.pending();
      const live = new Set(jobs.map((job) => `${job.id}|${job.dueAt}`));
      for (const key of attempted) if (!live.has(key)) attempted.delete(key);
      for (const job of jobs) {
        try {
          await attempt(api, job);
        } catch (error) {
          // One reservation's failure never stops the others; the caller reports it.
          console.error(`[usage-auto-resume] saved reset failed for ${job.agentId}`, String(error));
        }
      }
    } finally {
      running = false;
    }
  }

  return { tick };
}
