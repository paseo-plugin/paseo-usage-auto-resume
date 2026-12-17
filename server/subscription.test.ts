import assert from "node:assert/strict";
import { test } from "node:test";
import type { PaseoAgent, PaseoApi } from "./paseo-types";
import { captureLaunch, createSubscriptionReader } from "./subscription";

const at = new Date("2026-10-16T10:24:00Z");
const agent = (provider: string, model: string) => ({ id: "a", provider, cwd: "/tmp", model }) as PaseoAgent;
const api = (providers: Record<string, unknown> = {}) => ({ config: { get: async () => ({ config: { providers } }) } }) as unknown as Pick<PaseoApi, "config">;

const ompBody = (usedFraction: number, status: string) => JSON.stringify({
  reports: [{
    provider: "anthropic",
    fetchedAt: 1792160062000,
    limits: [{
      id: "anthropic:5h", label: "Claude 5 Hour",
      scope: { provider: "anthropic", windowId: "5h", shared: true },
      window: { id: "5h", label: "5 Hour", resetsAt: 1792160062000 },
      amount: { used: usedFraction * 100, limit: 100, usedFraction, unit: "percent" },
      status,
    }],
    metadata: { accountId: "acct-omp", email: "omp@example.com", credentialId: 2 },
  }],
});

test("persisted launch context contains only paths and presence flags, never keys or tokens", () => {
  const context = captureLaunch({ env: { XDG_DATA_HOME: "/tmp/sub", OPENAI_API_KEY: "private-api-key", ANTHROPIC_AUTH_TOKEN: "private-token", OTHER_SECRET: "private-secret" } });
  assert.deepEqual(context.env, { XDG_DATA_HOME: "/tmp/sub" });
  assert.deepEqual(context.authEnv, { OPENAI_API_KEY: true, ANTHROPIC_AUTH_TOKEN: true });
  assert.doesNotMatch(JSON.stringify(context), /private/);
});

test("Oh My Pi usage comes from omp usage for the model's provider, bound to its account", async () => {
  const calls: Array<{ command: string; args: string[] }> = [];
  let spent = false;
  const read = createSubscriptionReader({
    run: async (command, args) => { calls.push({ command, args }); return ompBody(spent ? 1 : 0.06, spent ? "exhausted" : "ok"); },
  });
  const ompAgent = agent("omp", "anthropic/claude-opus-4-8");
  const ready = await read(api(), ompAgent, at);
  assert.equal(ready.status, "ready");
  assert.ok(ready.identity);
  assert.deepEqual(calls, [{ command: "omp", args: ["usage", "--json"] }]);
  spent = true;
  const limited = await read(api(), ompAgent, at);
  assert.equal(limited.status, "limited");
  assert.equal(limited.identity, ready.identity, "the same account binds both checks");
  assert.deepEqual(limited.windows, [{ id: "anthropic:anthropic:5h", usedPct: 100, resetAt: "2026-10-16T14:14:22.000Z" }]);
  const bound = await read(api(), ompAgent, at, undefined, "identity");
  assert.equal(bound.status, "unknown", "identity alone is not usage readiness");
  assert.equal(bound.identity, ready.identity);
});

test("Oh My Pi bare models resolve through the catalog, and a launcher with arguments is never probed", async () => {
  const calls: string[][] = [];
  const read = createSubscriptionReader({
    run: async (_command, args) => {
      calls.push(args);
      return args[0] === "models"
        ? JSON.stringify({ models: [{ provider: "anthropic", id: "claude-opus-4-8" }] })
        : ompBody(1, "exhausted");
    },
  });
  // A bare model id carries no provider prefix; the catalog resolves it to Anthropic here.
  const bare = await read(api(), agent("omp", "claude-opus-4-8"), at);
  assert.equal(bare.status, "limited");
  assert.ok(bare.identity);
  assert.deepEqual(calls, [["usage", "--json"], ["models", "--json"]]);
  // A configured command with its own arguments is ambiguous.
  let probes = 0;
  const wrappedRead = createSubscriptionReader({ run: async () => { probes++; throw new Error("must not execute"); } });
  const wrapped = await wrappedRead(api({ omp: { command: ["wrapper", "omp"] } }), agent("omp", "anthropic/claude-opus-4-8"), at);
  assert.deepEqual(wrapped, { auth: "unknown", status: "unknown" });
  assert.equal(probes, 0);
});

test("a profile that extends omp reads the same usage through its own launcher command and environment", async () => {
  const seen: Array<{ command: string; token: string | undefined }> = [];
  const read = createSubscriptionReader({
    run: async (command, _args, options) => { seen.push({ command, token: options.env.OMP_PROFILE }); return ompBody(0.1, "ok"); },
  });
  const providers = { "omp-reserve": { extends: "omp", command: ["omp-reserve"], env: { OMP_PROFILE: "reserve" } } };
  const check = await read(api(providers), agent("omp-reserve", "anthropic/claude-opus-4-8"), at);
  assert.equal(check.status, "ready");
  assert.deepEqual(seen, [{ command: "omp-reserve", token: "reserve" }]);
});
