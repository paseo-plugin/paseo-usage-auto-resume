import assert from "node:assert/strict";
import { test } from "node:test";
import { createOmpUsageReader, ompCatalogProvider, ompRoute, ompUsage } from "./omp-usage";

const model = "anthropic/claude-opus-4-8";
const resetMs = 1792160062000;
const resetIso = "2026-10-16T14:14:22.000Z";
const window = (usedFraction: number, status = "ok") => ({
  window: { id: "5h", label: "5 Hour", resetsAt: resetMs },
  amount: { used: usedFraction * 100, limit: 100, usedFraction, remainingFraction: 1 - usedFraction, unit: "percent" },
  status,
});
const report = (provider: string, limits: unknown[], metadata: Record<string, unknown> = {}) => ({
  provider,
  fetchedAt: resetMs,
  limits,
  metadata: { accountId: `acct-${provider}`, ...metadata },
});
const body = (...reports: unknown[]) => ({ generatedAt: resetMs, reports });

test("the route is the selector's provider prefix, and a bare model has none", () => {
  assert.equal(ompRoute(model), "anthropic");
  assert.equal(ompRoute("opencode-go/deepseek-v4-flash"), "opencode-go");
  assert.equal(ompRoute("claude-opus-4-8"), null);
  assert.equal(ompRoute("/claude-opus-4-8"), null);
  assert.equal(ompRoute("anthropic/"), null);
  assert.equal(ompRoute(undefined), null);
});

test("a ready upstream report is ready, with its windows and a bound identity", () => {
  const check = ompUsage(body(report("anthropic", [{ id: "anthropic:5h", label: "Claude 5 Hour", ...window(0.06) }])), model);
  assert.equal(check.auth, "subscription");
  assert.equal(check.status, "ready");
  assert.ok(check.identity);
  assert.deepEqual(check.windows, [{ id: "anthropic:anthropic:5h", usedPct: 6, resetAt: resetIso }]);
});

test("an exhausted upstream window is limited until its stated reset", () => {
  const byStatus = ompUsage(body(report("anthropic", [{ id: "anthropic:5h", ...window(1, "exhausted") }])), model);
  assert.equal(byStatus.status, "limited");
  assert.deepEqual(byStatus.windows, [{ id: "anthropic:anthropic:5h", usedPct: 100, resetAt: resetIso }]);
  const byFraction = ompUsage(body(report("openai-codex", [{ id: "openai-codex:primary", ...window(1.2) }])), "openai-codex/gpt-5.6-luna");
  assert.equal(byFraction.status, "limited", "a fraction past full use is spent even without the status");
});

test("the used fraction resolves from used/limit, a percent amount, then the remainder", () => {
  const fromRatio = ompUsage(body(report("anthropic", [{
    id: "anthropic:5h", window: { resetsAt: resetMs }, amount: { used: 50, limit: 200, unit: "requests" }, status: "ok",
  }])), model);
  assert.equal(fromRatio.windows?.[0]?.usedPct, 25);
  const fromPercent = ompUsage(body(report("anthropic", [{
    id: "anthropic:5h", window: { resetsAt: resetMs }, amount: { used: 25, unit: "percent" }, status: "ok",
  }])), model);
  assert.equal(fromPercent.windows?.[0]?.usedPct, 25);
  const fromRemaining = ompUsage(body(report("anthropic", [{
    id: "anthropic:5h", window: { resetsAt: resetMs }, amount: { remainingFraction: 0.25, unit: "percent" }, status: "ok",
  }])), model);
  assert.equal(fromRemaining.windows?.[0]?.usedPct, 75);
});

test("a limit scoped to another model does not gate this one, and a report naming the limit reached is spent", () => {
  const scoped = ompUsage(body(report("anthropic", [
    { id: "anthropic:haiku", scope: { provider: "anthropic", modelId: "claude-haiku-4-5" }, ...window(1, "exhausted") },
    { id: "anthropic:5h", scope: { provider: "anthropic", shared: true }, ...window(0.1) },
  ])), model);
  assert.equal(scoped.status, "ready");
  assert.equal(scoped.windows?.length, 1);
  const reached = ompUsage(body(report("openai-codex", [
    { id: "openai-codex:primary", ...window(0.4) },
  ], { limitReached: true, allowed: false })), "openai-codex/gpt-5.6-luna");
  assert.equal(reached.status, "limited");
});

test("one ready account in the pool keeps the route ready; every account spent limits it", () => {
  const spent = report("anthropic", [{ id: "anthropic:5h", ...window(1, "exhausted") }], { accountId: "acct-a" });
  const ready = report("anthropic", [{ id: "anthropic:5h", ...window(0) }], { accountId: "acct-b" });
  assert.equal(ompUsage(body(spent, ready), model).status, "ready");
  const alsoSpent = report("anthropic", [{ id: "anthropic:5h", ...window(1, "exhausted") }], { accountId: "acct-b" });
  assert.equal(ompUsage(body(spent, alsoSpent), model).status, "limited");
});

test("a provider with no usage report, or a bare model, follows the notice without an identity", () => {
  const noReport = ompUsage(body(report("anthropic", [{ id: "anthropic:5h", ...window(1, "exhausted") }])), "openai/gpt-5.6-luna");
  assert.deepEqual(noReport, { auth: "subscription", status: "ready" });
  const bare = ompUsage(body(report("anthropic", [{ id: "anthropic:5h", ...window(1, "exhausted") }])), "claude-opus-4-8");
  assert.deepEqual(bare, { auth: "subscription", status: "ready" });
});

test("identity mode binds the account without deciding readiness, and malformed bodies wait", () => {
  const bound = ompUsage(body(report("anthropic", [{ id: "anthropic:5h", ...window(1, "exhausted") }])), model, "identity");
  assert.equal(bound.auth, "subscription");
  assert.equal(bound.status, "unknown", "identity alone is not usage readiness");
  assert.ok(bound.identity);
  assert.deepEqual(ompUsage({ reports: "nope" }, model), { auth: "unknown", status: "unknown" });
  assert.deepEqual(ompUsage(body(report("anthropic", [{ id: "anthropic:5h", amount: { unit: "percent" } }])), model).status, "unknown");
});

test("the reader runs omp usage once for a routed model", async () => {
  const calls: Array<[string, string[]]> = [];
  const read = createOmpUsageReader({
    run: async (command, args) => {
      calls.push([command, args]);
      return JSON.stringify(body(report("anthropic", [{ id: "anthropic:5h", ...window(1, "exhausted") }])));
    },
    log: () => {},
  });
  const limited = await read("omp", { cwd: "/tmp", env: {} }, model, "usage");
  assert.equal(limited.status, "limited");
  assert.deepEqual(calls, [["omp", ["usage", "--json"]]]);
});

test("a bare model id resolves to its catalog provider and is judged by that provider's windows", async () => {
  const calls: Array<string[]> = [];
  const read = createOmpUsageReader({
    run: async (_command, args) => {
      calls.push(args);
      return args[0] === "models"
        ? JSON.stringify({ models: [{ provider: "openai-codex", id: "gpt-6.2-sol" }, { provider: "anthropic", id: "claude-opus-4-8" }] })
        : JSON.stringify(body(report("openai-codex", [{ id: "openai-codex:primary", ...window(1, "exhausted") }])));
    },
    log: () => {},
  });
  const bare = await read("omp", { cwd: "/tmp", env: {} }, "gpt-6.2-sol", "usage");
  assert.equal(bare.status, "limited", "ChatGPT SOL's five-hour window gates the bare model");
  assert.ok(bare.identity);
  assert.deepEqual(calls, [["usage", "--json"], ["models", "--json"]]);
});

test("an ambiguous bare model id, and a catalog failure, follow the notice", async () => {
  const catalog = { models: [{ provider: "openai-codex", id: "gpt-5.6-luna" }, { provider: "opencode-go", id: "gpt-5.6-luna" }] };
  assert.equal(ompCatalogProvider(catalog, "gpt-5.6-luna", new Set(["openai-codex", "opencode-go"])), null, "both routes reported: guessing would wait on the wrong quota");
  assert.equal(ompCatalogProvider(catalog, "gpt-5.6-luna", new Set(["opencode-go"])), "opencode-go");
  assert.equal(ompCatalogProvider(catalog, "unknown-model", new Set()), null);
  const read = createOmpUsageReader({
    run: async (_command, args) => {
      if (args[0] === "models") throw new Error("catalog unavailable");
      return JSON.stringify(body(report("anthropic", [{ id: "anthropic:5h", ...window(1, "exhausted") }])));
    },
    log: () => {},
  });
  assert.deepEqual(await read("omp", { cwd: "/tmp", env: {} }, "claude-opus-4-8", "usage"), { auth: "subscription", status: "ready" });
});

test("a failed omp usage run waits for a routed model and follows the notice for a bare one", async () => {
  const read = createOmpUsageReader({ run: async () => { throw new Error("omp exited"); }, log: () => {} });
  assert.deepEqual(await read("omp", { cwd: "/tmp", env: {} }, model, "usage"), { auth: "unknown", status: "unknown" });
  assert.deepEqual(await read("omp", { cwd: "/tmp", env: {} }, "claude-opus-4-8", "usage"), { auth: "subscription", status: "ready" });
});
