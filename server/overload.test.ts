import assert from "node:assert/strict";
import { test } from "node:test";
import type { AgentTimelineItem } from "./paseo-types";
import { detectLimitStop } from "./limit";
import { detectOverloadStop } from "./overload";

const completed = { kind: "completed" } as const;
const failed = (message: string, code?: string) => ({ kind: "failed", error: { message, ...(code ? { code } : {}) } }) as const;
const assistant = (text: string, messageId?: string): AgentTimelineItem => ({ type: "assistant_message", text, messageId });
const closing = (text: string) => detectOverloadStop(completed, [assistant(text)]);

test("an upstream capacity failure Oh My Pi reports is an overload, and never a usage limit", () => {
  const capacity = failed("Selected model is at capacity. Please try a different model.");
  const overloaded = failed('529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}', "overloaded_error");
  for (const outcome of [capacity, overloaded]) {
    // Limit detection runs first, so it must leave every overload alone.
    assert.equal(detectLimitStop(outcome, [], new Date()), null);
    assert.equal(detectOverloadStop(outcome, []), true);
    assert.equal(detectOverloadStop(outcome, [assistant("Partial work finished")]), true);
  }
  assert.equal(detectOverloadStop({ kind: "canceled", reason: "user" }, []), false);
  for (const suffix of [" billing_error", " context_length_exceeded", " authentication failed"]) {
    assert.equal(detectOverloadStop(failed(capacity.error.message + suffix), []), false, suffix);
  }
});

test("ordinary output, generic unavailable errors and other capacity products never match", () => {
  for (const text of ["The server was overloaded", "503 UNAVAILABLE", "500 overloaded_error", "502 Bad Gateway", "504 timeout", "stream was interrupted", "Policy-restricted capacity is unavailable. Please try again later.", "Flex capacity unavailable."]) {
    assert.equal(detectOverloadStop(failed(text), []), false, text);
    assert.equal(closing(text), false, text);
  }
});

test("a closing notice matches Anthropic's overload classes and nothing that only mentions them", () => {
  for (const text of [
    "API Error: 529 Overloaded. This is a server-side issue, usually temporary — try again in a moment.",
    'API Error: 529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}',
    "API Error: Repeated 529 Overloaded errors. The API is at capacity — this is usually temporary. Try again in a moment.",
    'API Error: {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}',
  ]) assert.equal(closing(text), true, text);
  for (const text of [
    "API Error: 5290 Overloaded.",
    "API Error: 500 Internal server error. This is a server-side issue, usually temporary — try again in a moment.",
    "Opus is experiencing high load, please use /model to switch to Sonnet",
    "The run hit API Error: 529 Overloaded earlier, and I retried.",
  ]) assert.equal(closing(text), false, text);
});

test("only the short final notice counts, and only chunks from one message join", () => {
  const notice = "API Error: 529 Overloaded.";
  for (const text of [`Earlier: ${notice}`, notice + "x".repeat(300), notice + " billing"]) assert.equal(closing(text), false);
  assert.equal(detectOverloadStop(completed, [assistant(notice), { type: "user_message", text: "Next task" }]), false);
  assert.equal(detectOverloadStop(completed, [assistant(notice), assistant("Done")]), false);
  assert.equal(detectOverloadStop(completed, [assistant("API Error: 529 ", "m"), assistant("Overloaded.", "m")]), true);
  assert.equal(detectOverloadStop(completed, [assistant("API Error: 529 ", "a"), assistant("Overloaded.", "b")]), false);
});

test("rows another plugin appends do not hide the closing overload notice", () => {
  const notice = 'API Error: 529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}';
  const row: AgentTimelineItem = { type: "plugin", id: "r1", pluginId: "stats", kind: "turn-stats", version: 1, data: { ms: 42_000 } };
  assert.equal(detectOverloadStop(completed, [assistant(notice), row]), true);
  assert.equal(detectOverloadStop(completed, [assistant(notice, "m"), row, row]), true);
  assert.equal(detectOverloadStop(completed, [assistant("API Error: 529 ", "m"), row, assistant("Overloaded.", "m"), row]), true);
  assert.equal(detectOverloadStop(completed, [assistant("API Error: 529 ", "a"), row, assistant("Overloaded.", "b")]), false);
  assert.equal(detectOverloadStop(completed, [assistant(notice), row, { type: "user_message", text: "Next task" }, row]), false);
  assert.equal(detectOverloadStop(completed, [assistant(notice), row, assistant("Done")]), false);
  assert.equal(detectOverloadStop(completed, [row]), false);
  assert.equal(detectOverloadStop({ kind: "canceled", reason: "user" }, [assistant(notice), row]), false);
});
