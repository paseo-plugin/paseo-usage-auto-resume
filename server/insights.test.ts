import assert from "node:assert/strict";
import { test } from "node:test";
import { createInsights } from "./insights";
import type { PaseoApi } from "./paseo-types";

const start = Date.parse("2026-12-01T10:00:00Z");
const agentId = "agent-one";
const codex = "openai-codex";
const secret = "private@example.org";
/** A listing as text without the one place an email may appear, its row's `email`. */
const withoutEmail = (result: { rows: { email?: string }[] }) =>
  JSON.stringify({ ...result, rows: result.rows.map(({ email: _email, ...row }) => row) });

function fixture(provider = codex) {
  const model = provider === codex ? "gpt-6.2-sol" : "claude-opus-4-8";
  const agent = { id: agentId, provider: "work", cwd: "/work", model: "ignored", runtimeInfo: { model: `${provider}/${model}` } };
  const config = { providers: {
    omp: { command: ["/bin/omp"], env: { OMP_HOME: "/default", TOKEN: secret } },
    work: { extends: "omp", command: ["/work/omp"], env: { OMP_HOME: "/custom" } },
  } };
  const api = {
    config: { get: async () => ({ config }) },
    agents: { ref: (id: string) => ({ refresh: async () => ({ agent: { ...agent, id } }) }) },
  } as unknown as PaseoApi;
  const limit = {
    id: provider === codex ? "openai-codex:primary" : "anthropic:5h",
    window: { resetsAt: start + 3_600_000 }, amount: { usedFraction: 1 },
  };
  const metadata = { credentialId: 7, email: secret, accountId: "sensitive-account", orgId: "private-org" };
  const report = { provider, metadata, fetchedAt: start, limits: [limit] };
  const credit = { id: "private-grant", status: "available", expiresAt: new Date(start + 300_000).toISOString() };
  const account = {
    provider, ...metadata, availableCount: 1, redeemableCount: 1,
    credits: [provider === codex ? credit : { ...credit, usable: true, clears: [limit.id] }],
    nextCreditId: provider === "anthropic" ? credit.id : undefined,
  };
  const state = {
    time: start, fail: "", afterUsage: () => {}, confirmation: `Reset applied for ${secret} (Codex) — your rate-limit window has been refreshed.`,
    reports: [report] as unknown[], accounts: [account] as unknown[], missing: [] as unknown[], models: [{ id: model, provider }],
  };
  const calls: { binary: string; args: string[]; cwd: string; home?: string; token?: string }[] = [];
  const insights = createInsights({
    now: () => state.time,
    run: async (binary, args, { cwd, env }) => {
      calls.push({ binary, args, cwd, home: env.OMP_HOME, token: env.TOKEN });
      const action = args.join(" ");
      if (state.fail === action) throw new Error(secret);
      if (action === "usage --json") {
        state.afterUsage();
        return JSON.stringify({ reports: state.reports, accountsWithoutUsage: state.missing });
      }
      if (action === "models --json") return JSON.stringify({ models: state.models });
      if (action === "usage reset --json") return JSON.stringify({ accounts: state.accounts });
      if (action === `usage reset ${provider}/7`) return state.confirmation;
      throw new Error(`unexpected command ${action}`);
    },
  });
  async function offer(id = agentId) {
    const { rows } = await insights.list(api, { agentId: id });
    const token = rows.find(row => row.bound)?.credit;
    assert.ok(token);
    return token;
  }
  return { api, agent, config, calls, state, report, metadata, limit, credit, account, offer, ...insights };
}

test("the default dashboard shows all providers and unknown accounts without exposing identities or spend targets", async () => {
  const f = fixture();
  f.state.reports.push({ provider: "opencode-go", limits: [{ id: "opencode-go:weekly", amount: { used: 2, limit: 5 }, scope: { modelId: "deepseek" } }] });
  f.state.missing.push({ provider: "anthropic", email: secret });
  const result = await f.list(f.api, {});
  assert.deepEqual(result.rows.map(row => [row.provider, row.status, row.windows[0]?.usedPct, row.saved]), [
    [codex, "limited", 100, 1], ["opencode-go", "ready", 40, undefined], ["anthropic", "unknown", undefined, undefined],
  ]);
  assert.equal(result.rows[0]!.windows[0]!.resetAt, "2026-12-01T11:00:00.000Z");
  assert.ok(result.rows.every(row => !row.bound && !row.credit));
  // The email is the only identity a row carries, and only in its own field.
  assert.deepEqual(result.rows.map(row => row.email), [secret, undefined, secret]);
  assert.ok(!("email" in result.rows[1]!));
  assert.equal(JSON.stringify(result).split(secret).length - 1, 2);
  assert.doesNotMatch(withoutEmail(result), /private|sensitive|credentialId/);
  assert.ok(f.calls.every(call => call.binary === "/bin/omp" && call.home === "/default"));
  assert.equal((await f.list(f.api, { agentId })).rows[0]!.account, result.rows[0]!.account);
});

test("an email is trimmed, and a blank one is omitted", async () => {
  const f = fixture();
  f.state.missing.push({ provider: "anthropic", email: ` ${secret} ` }, { provider: "anthropic", email: "  " });
  const { rows } = await f.list(f.api, {});
  assert.deepEqual(rows.map(row => row.email), [secret, secret, undefined]);
});

test("agent reads inherit launch settings, coalesce concurrent probes, honor refresh and expire", async () => {
  const f = fixture();
  const [a, b] = await Promise.all([f.list(f.api, { agentId }), f.list(f.api, { agentId })]);
  assert.equal(a.model, f.agent.runtimeInfo.model);
  assert.equal(a.rows[0]!.account, b.rows[0]!.account);
  assert.doesNotMatch(withoutEmail(a), /private|sensitive|credentialId/);
  assert.deepEqual(f.calls.map(c => c.args), [["usage", "--json"], ["usage", "reset", "--json"]]);
  assert.ok(f.calls.every(c => c.binary === "/work/omp" && c.cwd === "/work" && c.home === "/custom" && c.token === secret));
  f.limit.amount.usedFraction = 0.25;
  assert.equal((await f.list(f.api, { agentId })).rows[0]!.status, "limited");
  assert.equal((await f.list(f.api, { agentId, refresh: true })).rows[0]!.status, "ready");
  f.state.time += 60_000;
  f.limit.amount.usedFraction = 0.5;
  assert.equal((await f.list(f.api, { agentId })).rows[0]!.windows[0]!.usedPct, 50);
});

test("bare models use the catalog, and ambiguous or unsupported routes do not guess", async () => {
  const f = fixture();
  f.agent.runtimeInfo.model = "gpt-6.2-sol";
  assert.equal((await f.list(f.api, { agentId })).model, `${codex}/gpt-6.2-sol`);
  f.state.models.push({ id: "gpt-6.2-sol", provider: "opencode-go" });
  f.state.reports.push({ provider: "opencode-go", limits: [] });
  const ambiguous = await f.list(f.api, { agentId, refresh: true });
  assert.match(ambiguous.error!, /unique/);
  assert.ok(ambiguous.rows.every(row => !row.bound && !row.credit));
  f.config.providers.work.command.push("--other");
  assert.match((await f.list(f.api, { agentId })).error!, /executable/);
  f.agent.provider = "codex";
  assert.match((await f.list(f.api, { agentId })).error!, /does not run OMP/);
});

test("a spend re-probes the exact login and checks the reservation immediately before the single targeted command", async () => {
  for (const provider of [codex, "anthropic"]) {
    const f = fixture(provider);
    const token = await f.offer();
    assert.doesNotMatch(token, /private|sensitive|anthropic|codex/);
    const sibling = await f.offer("another-agent");
    const order: string[] = [];
    f.state.afterUsage = () => { order.push("usage"); };
    await f.spend(f.api, agentId, token, async () => {
      order.push(f.calls.at(-1)!.args.join(" "));
      return true;
    });
    assert.deepEqual(order, ["usage", "usage reset --json"]);
    assert.deepEqual(f.calls.at(-1)!.args, ["usage", "reset", `${provider}/7`]);
    await assert.rejects(f.spend(f.api, agentId, token));
    await assert.rejects(f.spend(f.api, "another-agent", sibling));
    assert.equal(f.calls.filter(c => c.args[2] === `${provider}/7`).length, 1);
  }
});

test("denies wrong agent, stale identity, route, quota, offer or job without a mutation", async () => {
  const f = fixture();
  for (const change of ["model", "env", "provider", "identity", "login", "quota", "balance", "grant", "expiry"]) {
    const scenario = fixture();
    const token = await scenario.offer();
    const { agent, config, metadata, account, limit, credit, state } = scenario;
    switch (change) {
      case "model": agent.runtimeInfo.model = `${codex}/other`; break;
      case "env": config.providers.work.env.OMP_HOME = "/changed"; break;
      case "provider": state.afterUsage = () => { agent.provider = "omp"; }; break;
      case "identity": metadata.email = account.email = "other@example.org"; break;
      case "login": account.credentialId++; break;
      case "quota": limit.amount.usedFraction = 0.99; break;
      case "balance": account.redeemableCount = 0; break;
      case "grant": credit.id = "another-grant"; break;
      case "expiry": state.time += 180_000; break;
    }
    await assert.rejects(scenario.spend(scenario.api, agentId, token), change);
    assert.ok(scenario.calls.every(c => c.args.at(-1) === "--json"), change);
  }
  await assert.rejects(f.spend(f.api, "another-agent", await f.offer()));
  await assert.rejects(f.spend(f.api, agentId, await f.offer(), async () => false));
  assert.ok(f.calls.every(c => c.args.at(-1) === "--json"));
});

test("a concurrent spend cannot race even with a second token for a different agent", async () => {
  const f = fixture();
  const first = await f.offer(), second = await f.offer("another-agent");
  const results = await Promise.allSettled([f.spend(f.api, agentId, first), f.spend(f.api, "another-agent", second)]);
  assert.deepEqual(results.map(r => r.status), ["fulfilled", "rejected"]);
  assert.equal(f.calls.filter(c => c.args[2] === `${codex}/7`).length, 1);
});

test("only a fresh exhausted pool with an unambiguous supported credit is offered", async () => {
  const f = fixture();
  f.state.reports.push({ ...f.report, metadata: { credentialId: 8 }, limits: [{ ...f.limit, amount: { usedFraction: 0.5 } }] });
  assert.ok((await f.list(f.api, { agentId })).rows.every(row => !row.credit));
  f.state.reports.pop();
  f.state.accounts.push({ ...f.account });
  assert.equal((await f.list(f.api, { agentId, refresh: true })).rows[0]!.credit, undefined);
  f.state.accounts.pop();
  f.report.fetchedAt -= 3_600_000;
  assert.equal((await f.list(f.api, { agentId, refresh: true })).rows[0]!.credit, undefined);
  const claude = fixture("anthropic");
  claude.report.limits.push({ ...claude.limit, id: "anthropic:7d" });
  assert.equal((await claude.list(claude.api, { agentId })).rows[0]!.credit, undefined, "a 5h grant does not clear a weekly wall");
});

test("a failed Claude reset listing does not hide a verified ChatGPT offer or expose the CLI error", async () => {
  const f = fixture();
  const claude = fixture("anthropic");
  f.state.reports.push(claude.report);
  f.state.accounts.push({ ...claude.account, error: secret });
  const result = await f.list(f.api, { agentId });
  assert.equal(result.error, undefined);
  assert.ok(result.rows[0]?.credit);
  assert.equal(result.rows[1]?.resetUnavailable, true);
  assert.equal(result.rows[1]?.credit, undefined);
  assert.doesNotMatch(withoutEmail(result), /private/);
  assert.equal(result.error, undefined);
});

test("CLI errors stay private, failed reset discovery preserves usage, and an ambiguous spend is not replayed", async () => {
  const f = fixture();
  f.state.fail = "usage --json";
  const unavailable = await f.list(f.api, { agentId });
  assert.equal(unavailable.rows.length, 0);
  assert.doesNotMatch(unavailable.error!, /private/);
  f.state.fail = "usage reset --json";
  const partial = await f.list(f.api, { agentId });
  assert.equal(partial.rows[0]!.status, "limited");
  assert.equal(partial.rows[0]!.credit, undefined);
  assert.doesNotMatch(partial.error!, /private/);
  f.state.fail = `usage reset ${codex}/7`;
  const token = (await f.list(f.api, { agentId, refresh: true })).rows[0]!.credit!;
  await assert.rejects(f.spend(f.api, agentId, token), { message: "Reset not confirmed. Check OMP usage before trying again." });
  await assert.rejects(f.spend(f.api, agentId, token));
  assert.equal(f.calls.filter(c => c.args[2] === `${codex}/7`).length, 1);
  f.state.fail = "";
  f.state.confirmation = "Saved rate-limit resets:";
  await assert.rejects(f.spend(f.api, agentId, await f.offer()), /Reset not confirmed/);
});
