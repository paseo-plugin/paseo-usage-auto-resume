import assert from "node:assert/strict";
import { test } from "node:test";
import type { QuotaRow } from "../shared/insights";
import { DEFAULT_PROVIDER_SETTINGS, type ProviderSettings } from "../shared/settings";
import { createAutoReset } from "./auto-reset";
import type { ResumeJob } from "./store";

const NOW = Date.parse("2026-12-01T10:00:00Z");
const MINUTE = 60_000;
const api = { name: "api" };

function setup(over: { job?: Partial<ResumeJob>; settings?: Partial<ProviderSettings>; row?: Partial<QuotaRow> } = {}) {
  const state = {
    now: NOW,
    settings: { ...DEFAULT_PROVIDER_SETTINGS, autoUseReset: true, ...over.settings } as ProviderSettings | null,
    job: {
      id: "job-1", agentId: "agent-1", provider: "omp", resetAt: null, dueAt: new Date(NOW + 60 * MINUTE).toISOString(),
      baseline: null, attempts: 0, state: "pending", enabled: true, retries: 0, identity: "ident", model: "openai-codex/gpt-6.2-sol",
      upstream: "openai-codex", ...over.job,
    } as ResumeJob,
    row: { provider: "openai-codex", account: "a", bound: true, status: "limited", windows: [], credit: "tok", ...over.row } as QuotaRow,
    canSpend: true,
    spendError: undefined as Error | undefined,
    onList: () => {},
    onRead: () => {},
    gate: undefined as Promise<void> | undefined,
    calls: [] as string[],
    seen: (call: string): boolean => state.calls.includes(call),
    notices: [] as string[],
  };
  const reset = createAutoReset({
    now: () => state.now,
    api: () => api,
    readSettings: async () => {
      state.onRead();
      return state.settings;
    },
    pending: async () => {
      await state.gate;
      return [state.job];
    },
    list: async () => {
      state.calls.push("list");
      state.onList();
      return { rows: [state.row] };
    },
    canSpend: async () => {
      state.calls.push("canSpend");
      return state.canSpend;
    },
    spend: async (_api, _agent, credit, beforeSpend) => {
      state.calls.push("spend");
      assert.equal(credit, "tok");
      if (beforeSpend && !await beforeSpend()) throw new Error("changed");
      if (state.spendError) throw state.spendError;
    },
    resumeNow: async () => {
      state.calls.push("resumeNow");
      return { result: "sent" } as never;
    },
    notify: (_agent, _key, body) => void state.notices.push(body),
  });
  return { state, tick: reset.tick };
}

// A failed spend is logged by the pass; keep the test output clean.
const quiet = async <T>(run: () => Promise<T>) => {
  const original = console.error;
  console.error = () => {};
  try { return await run(); } finally { console.error = original; }
};

test("the option is off by default, so nothing is read or spent", async () => {
  const { state, tick } = setup({ settings: { autoUseReset: DEFAULT_PROVIDER_SETTINGS.autoUseReset } });
  assert.equal(DEFAULT_PROVIDER_SETTINGS.autoUseReset, false);
  await tick();
  assert.deepEqual(state.calls, []);
  assert.deepEqual(state.notices, []);
});

test("an opted-in limited reservation spends once and continues, then is not tried again", async () => {
  const { state, tick } = setup();
  await tick();
  assert.deepEqual(state.calls, ["list", "canSpend", "spend", "canSpend", "resumeNow"]);
  assert.deepEqual(state.notices, ["Used a saved reset for openai-codex"]);
  state.calls.length = 0;
  await tick();
  assert.deepEqual(state.calls, []);
});

test("a failed spend is announced and never retried for the same reservation time", async () => {
  const { state, tick } = setup();
  state.spendError = new Error("Reset not confirmed");
  await quiet(tick);
  assert.deepEqual(state.notices, ["Could not use a saved reset; resume will wait for the normal reset"]);
  state.calls.length = 0;
  await quiet(tick);
  assert.deepEqual(state.calls, []);
  assert.equal(state.notices.length, 1);
  // A reservation moved to a new time is a new reservation time and may try once more.
  state.job = { ...state.job, dueAt: new Date(NOW + 120 * MINUTE).toISOString() };
  state.spendError = undefined;
  await tick();
  assert.ok(state.seen("resumeNow"));
});

test("snooze and quiet hours block the pass", async () => {
  const snoozed = setup({ settings: { policy: { snoozeUntil: new Date(NOW + 30 * MINUTE).toISOString() } } });
  await snoozed.tick();
  assert.deepEqual(snoozed.state.calls, []);
  const quiet = setup({ settings: { policy: { quietHours: { start: "09:00", end: "11:00" } } } });
  await quiet.tick();
  assert.deepEqual(quiet.state.calls, []);
});

test("a reservation due in under five minutes keeps its normal reset", async () => {
  const { state, tick } = setup({ job: { dueAt: new Date(NOW + 4 * MINUTE).toISOString() } });
  await tick();
  assert.deepEqual(state.calls, []);
});

test("overload, disabled, unbound and off-provider reservations are skipped", async () => {
  for (const job of [{ kind: "overload" as const }, { enabled: false }, { identity: undefined }, { model: undefined }, { state: "sending" as const }]) {
    const { state, tick } = setup({ job });
    await tick();
    assert.deepEqual(state.calls, [], JSON.stringify(job));
  }
  const off = setup({ settings: { policy: { disabledOmpUpstreams: ["openai-codex"] } } });
  await off.tick();
  assert.deepEqual(off.state.calls, []);
});

test("a row that is not limited or has no offered reset is left alone", async () => {
  for (const row of [{ status: "ready" as const }, { credit: undefined }, { bound: false }]) {
    const { state, tick } = setup({ row });
    await tick();
    assert.deepEqual(state.calls, ["list"], JSON.stringify(row));
  }
});

test("turning the option off after the quota read aborts before any spend", async () => {
  const { state, tick } = setup();
  state.onList = () => { state.settings = { ...state.settings!, autoUseReset: false }; };
  await tick();
  assert.deepEqual(state.calls, ["list"]);
  assert.deepEqual(state.notices, []);
});

test("turning the option off during the spend check aborts without announcing a failure", async () => {
  const { state, tick } = setup();
  let reads = 0;
  // Reads: start, after the quota read, the first guard, then the guard right before the command.
  state.onRead = () => { if (++reads === 4) state.settings = { ...state.settings!, autoUseReset: false }; };
  await quiet(tick);
  assert.deepEqual(state.calls, ["list", "canSpend", "spend"]);
  assert.deepEqual(state.notices, []);
});

test("a changed identity or reservation aborts through the guard and does not spend", async () => {
  const { state, tick } = setup();
  state.canSpend = false;
  await tick();
  assert.deepEqual(state.calls, ["list", "canSpend"]);
  assert.deepEqual(state.notices, []);
  // Nothing was spent, so the next pass may look again.
  state.canSpend = true;
  await tick();
  assert.ok(state.seen("resumeNow"));
});

test("passes never overlap", async () => {
  const { state, tick } = setup();
  let resolve = () => {};
  state.gate = new Promise<void>((done) => { resolve = done; });
  const first = tick();
  await tick();
  assert.deepEqual(state.calls, []);
  resolve();
  await first;
  assert.deepEqual(state.calls, ["list", "canSpend", "spend", "canSpend", "resumeNow"]);
});
