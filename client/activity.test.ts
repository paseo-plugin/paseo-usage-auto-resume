import assert from "node:assert/strict";
import { test } from "node:test";
import type { HistoryRow, ScheduledJob } from "../shared/rpc";
import { activityStats, filterChoices, filteredRows, waitLabel, windowUsage } from "./activity";
import { upstreamLabel, upstreamName } from "./format";

const at = "2026-10-10T12:00:00Z";
const job = (overrides: Partial<ScheduledJob>): ScheduledJob => ({
  id: "j", agentId: "a", title: null, provider: "omp", model: "anthropic/test", workspaceId: "w",
  workspaceName: "Shared", projectName: null, resetAt: null, dueAt: at, sending: false,
  enabled: true, background: false, ...overrides,
});
const result = (overrides: Partial<HistoryRow>): HistoryRow => ({
  id: "r", agentId: "a", title: null, provider: "omp", upstream: "anthropic", model: "test", workspaceId: "w",
  at, outcome: "continued", archived: false, background: false, ...overrides,
});

test("combined filters match a legacy routing prefix and resolved bare model, never hidden jobs", () => {
  const filters = { upstream: "anthropic", workspace: "w", model: "test" };
  const jobs = [job({}), job({ workspaceId: "two" }), job({ model: "anthropic/other" }), job({ model: "openai-codex/test" })];
  const history = [result({}), result({ upstream: "openai-codex" }), result({ workspaceId: null }), result({ model: undefined })];
  assert.deepEqual(filteredRows(jobs, filters), [jobs[0]]);
  assert.deepEqual(filteredRows(history, filters), [history[0]]);
  assert.deepEqual(filteredRows(history, {}), history);
  assert.equal(upstreamLabel(result({ upstream: "opencode-go" })), "OpenCode Go");
  assert.equal(upstreamName("constructor"), "constructor");
});

test("choices distinguish same-named workspaces and keep history-only locations and models", () => {
  const choices = filterChoices([job({}), job({ workspaceId: "two" })], [result({}), result({ workspaceId: "past", model: "earlier" })]);
  assert.notEqual(choices.workspace.get("w"), choices.workspace.get("two"));
  assert.match(choices.workspace.get("w")!, /Shared/);
  assert.equal(choices.workspace.get("past"), "past");
  assert.deepEqual([...choices.model.keys()], ["test", "earlier"]);
});

test("cancellations and skips don't lower success rate; only timed successful resumes contribute to wait", () => {
  const stats = activityStats([
    result({ scheduledAt: "2026-10-10T11:00:00Z" }), result({ scheduledAt: "2026-10-10T11:30:00Z" }),
    result({ scheduledAt: "2026-10-10T13:00:00Z" }), result({}),
    result({ outcome: "skipped" }), result({ outcome: "canceled" }),
    result({ outcome: "send_failed", scheduledAt: "2026-10-10T08:00:00Z" }),
  ]);
  assert.equal(stats.successRate, 80);
  assert.equal(stats.averageWaitMs, 45 * 60_000);
  assert.equal(waitLabel(stats.averageWaitMs), "45 minutes");
  assert.equal(waitLabel(3_599_999), "1 hour");
});

test("a provider overload isn't a quota exhaustion and ties don't pick an arbitrary winner", () => {
  const entries = [result({ kind: "overload", outcome: "skipped" }), result({ kind: "overload", outcome: "canceled" })];
  const stats = activityStats(entries);
  assert.equal(stats.successRate, null);
  assert.equal(stats.averageWaitMs, null);
  assert.deepEqual(stats.mostExhausted, []);
  const tied = activityStats([...entries, result({}), result({ upstream: "openai-codex" })]);
  assert.deepEqual(tied.mostExhausted, ["ChatGPT", "Claude"]);
  assert.equal(tied.count, 1);
});

test("usage bars stay in bounds and distinguish approaching a limit from hitting it", () => {
  assert.deepEqual(windowUsage(89.999), { percent: 89.9, warning: null });
  assert.equal(windowUsage(90).warning, "Near limit");
  assert.equal(windowUsage(99.999).warning, "Near limit");
  assert.deepEqual(windowUsage(101), { percent: 100, warning: "Window full" });
  assert.equal(windowUsage(-2).percent, 0);
});
