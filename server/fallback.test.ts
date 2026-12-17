import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fallbackRpc } from "../shared/fallback";
import { continuePrompt } from "../shared/prompt";
import { DEFAULT_PROVIDER_SETTINGS, type ProviderSettings } from "../shared/settings";
import { createResumer, type ResumerApi } from "./resumer";
import { createJobStore } from "./store";
import { subscriptionModel, type SubscriptionCheck } from "./subscription";

const original = "openai-codex/gpt-6.2-sol";
const target = "anthropic/claude-opus-4-8";
const pin = { agentId: "chat", id: "reservation", dueAt: "2026-12-16T13:00:00Z", model: original };
const prepare = { ...pin, action: "prepare", target } as const;

async function setup(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "usage-fallback-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = createJobStore(join(dir, "jobs.json"));
  await store.update(pin.agentId, () => ({ ...pin, provider: "omp", state: "pending", identity: "source-account",
    baseline: null, enabled: true, attempts: 0, retries: 0, resetAt: pin.dueAt, note: "Check the change." }));
  const source: SubscriptionCheck = { auth: "subscription", status: "limited", identity: "source-account" };
  const destination: SubscriptionCheck = { auth: "subscription", status: "ready", identity: "target-account",
    windows: [{ id: "5h", usedPct: 20, resetAt: null }] };
  const agent = { id: pin.agentId, provider: "omp", cwd: dir, status: "idle", pendingPermissions: [],
    runtimeInfo: { model: original }, lastUserMessageAt: null as string | null };
  const sent: string[] = [];
  const api = {
    agents: { ref: () => ({ refresh: async () => ({ agent }), send: async (text: string) => sent.push(text) }) },
    config: { get: async () => ({ config: { providers: {} } }) },
    providers: { listModels: async () => ({ provider: "omp", models: [
      { id: original }, { id: "openai-codex/another" }, { id: target }, { id: "opencode-go/disabled", isSelectable: false },
      { id: "api/paid" }, { id: "bare-model" }, { id: "anthropic/invalid\ntext" },
    ] }) },
  } as unknown as ResumerApi;
  const clock = new Date("2026-12-16T12:00:00Z");
  const settings: ProviderSettings = { ...DEFAULT_PROVIDER_SETTINGS };
  const resumer = createResumer({
    store, now: () => clock, readSettings: async () => settings,
    readSubscription: async (_api, snapshot) => subscriptionModel(snapshot) === original ? source : destination,
  });
  async function arm() {
    const result = await resumer.fallback(api, prepare);
    assert.equal(result.kind, "prepared");
    agent.runtimeInfo.model = target;
    return { action: "resume", agentId: pin.agentId, token: result.token } as const;
  }
  return { store, resumer, api, source, destination, agent, sent, clock, arm, settings };
}

test("fallback only offers selectable models on a different supported OMP route", async (t) => {
  const { resumer, api, source, destination, settings } = await setup(t);
  assert.deepEqual(await resumer.fallback(api, { ...pin, action: "models" }), { kind: "models", models: [target] });
  assert.equal((await resumer.fallback(api, { ...prepare, target: "opencode-go/missing" })).kind, "refused");
  assert.equal(fallbackRpc.input.safeParse({ ...prepare, target: "anthropic/model\ncontinue" }).success, false);
  source.status = "ready";
  assert.deepEqual(await resumer.fallback(api, prepare), { kind: "refused", reason: "source" });
  source.status = "limited";
  source.identity = "other";
  assert.deepEqual(await resumer.fallback(api, prepare), { kind: "refused", reason: "source" });
  source.identity = "source-account";
  destination.identity = undefined;
  assert.deepEqual(await resumer.fallback(api, prepare), { kind: "refused", reason: "target" });
  destination.identity = "target-account";
  settings.disabledProviders = ["omp"];
  assert.equal((await resumer.fallback(api, prepare)).kind, "refused");
});

test("only the one-shot handoff can resume the pinned reservation on the selected model", async (t) => {
  const { resumer, api, store, arm, sent, agent, source } = await setup(t);
  const request = await arm();
  assert.deepEqual(await resumer.resumeNow(api, pin.agentId, pin), { result: "busy" });
  assert.equal((await resumer.fallback(api, { ...request, agentId: "another" })).kind, "refused");
  assert.deepEqual(await Promise.all([resumer.fallback(api, request), resumer.fallback(api, request)]), [
    { kind: "delivery", delivery: { result: "sent" } }, { kind: "refused", reason: "changed" },
  ]);
  assert.deepEqual(sent, [continuePrompt({ custom: null, note: "Check the change." })]);
  const [row] = await store.list();
  assert.equal(row.model, target);
  assert.equal(row.identity, "target-account");
  assert.equal(row.note, undefined);
  await store.update(pin.agentId, () => null);
  const result = await resumer.fallback(api, { action: "status", agentId: pin.agentId });
  assert.ok(result.kind === "status" && result.route);
  const back = { action: "back", agentId: pin.agentId, route: result.route } as const;
  agent.status = "running";
  assert.equal((await resumer.fallback(api, back)).kind, "refused");
  agent.status = "idle";
  agent.lastUserMessageAt = "2026-12-16T12:00:05Z";
  source.identity = "changed";
  assert.equal((await resumer.fallback(api, back)).kind, "refused");
  source.identity = "source-account";
  assert.deepEqual(await resumer.fallback(api, back), { kind: "ok" });
  agent.runtimeInfo.model = original;
  await resumer.fallback(api, { ...back, action: "restored" });
  assert.deepEqual(await resumer.fallback(api, { action: "status", agentId: pin.agentId }), { kind: "status", route: null });
  assert.equal(sent.length, 1);
});

for (const change of ["expire", "abort", "account", "original account", "quota", "model", "move", "message", "disabled", "policy"]) {
  test(`fallback never sends after a ${change} change, even on replay`, async (t) => {
    const { resumer, api, store, arm, sent, agent, clock, destination, source, settings } = await setup(t);
    const request = await arm();
    switch (change) {
      case "expire": clock.setTime(clock.getTime() + 60_000); break;
      case "abort": await resumer.fallback(api, { ...request, action: "abort" }); break;
      case "account": destination.identity = "other"; break;
      case "original account": source.identity = "other"; break;
      case "policy": settings.policy = { disabledOmpUpstreams: ["anthropic"] }; break;
      case "quota": destination.status = "limited"; break;
      case "model": agent.runtimeInfo.model = "opencode-go/other"; break;
      case "move": await store.update(pin.agentId, row => row && { ...row, dueAt: "2026-12-16T16:00:00Z" }); break;
      case "message": agent.lastUserMessageAt = "2026-12-16T12:00:05Z"; break;
      case "disabled": await store.update(pin.agentId, row => row && { ...row, enabled: false }); break;
    }
    await resumer.fallback(api, request);
    assert.equal((await resumer.fallback(api, request)).kind, "refused");
    assert.deepEqual(sent, []);
    const [row] = await store.list();
    assert.equal(row.identity, "source-account");
    assert.equal(row.model, original);
  });
}
