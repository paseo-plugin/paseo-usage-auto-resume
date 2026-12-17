import assert from "node:assert/strict";
import { test } from "node:test";
import type { QuotaRow } from "../shared/insights";
import { quotaPill, quotaTooltip } from "./quota-summary";

const now = new Date(2026, 11, 16, 15, 12).getTime();
const MIN = 60_000;
const HOUR = 60 * MIN;
const after = (ms: number) => new Date(now + ms).toISOString();

const claude = (extra: Partial<QuotaRow> = {}): QuotaRow => ({
  provider: "anthropic", account: "f6c853ae", bound: true, status: "ready",
  windows: [
    { id: "anthropic:5h", usedPct: 38.7, resetAt: after(HOUR + 28 * MIN) },
    { id: "anthropic:7d", usedPct: 5, resetAt: after(6 * 24 * HOUR + 6 * HOUR) },
  ],
  ...extra,
});

test("a tooltip is one short line per fact, with the account's email and no trailing prompt", () => {
  assert.equal(
    quotaTooltip([claude({ email: "you@mail.com" })], now, "12h"),
    "Claude · you@mail.com\n5-hour 38% used · resets 4:40 PM (in 1h 28m)\nWeekly 5% used · resets Dec 22 (in 6d 6h)",
  );
});

test("a single account without an email carries no tag; several are told apart by it", () => {
  assert.ok(quotaTooltip([claude()], now, "24h").startsWith("Claude\n5-hour 38% used · resets 16:40"));
  const text = quotaTooltip([claude(), claude({ account: "9ab01234" })], now, "24h");
  assert.match(text, /^Claude · f6c8\n/);
  assert.match(text, /\n\nClaude · 9ab0\n/);
});

test("a limited account says so, and a window with no reset omits it", () => {
  const text = quotaTooltip([claude({ status: "limited", email: "a@b.co", windows: [{ id: "anthropic:5h", usedPct: 100, resetAt: null }] })], now, "24h");
  assert.equal(text, "Claude · a@b.co\nLimit reached\n5-hour 100% used");
  assert.equal(quotaTooltip([claude({ status: "unknown", windows: [] })], now, "24h"), "Claude\nUsage unknown");
});

test("a tooltip names two accounts and counts the rest", () => {
  const rows = ["a", "b", "c", "d"].map((name) => claude({ email: `${name}@mail.com` }));
  const text = quotaTooltip(rows, now, "24h");
  assert.match(text, /a@mail\.com/);
  assert.match(text, /b@mail\.com/);
  assert.doesNotMatch(text, /c@mail\.com/);
  assert.ok(text.endsWith("\n\n+2 more accounts"));
  assert.ok(quotaTooltip(rows.slice(0, 3), now, "24h").endsWith("+1 more account"));
});

test("the pill label is the fullest window, a limit, or the ready count", () => {
  assert.deepEqual(quotaPill([claude()]), { label: "Claude · 5h 38%", tone: "success" });
  assert.deepEqual(quotaPill([claude({ windows: [{ id: "anthropic:7d", usedPct: 92, resetAt: null }] })]), { label: "Claude · Weekly 92%", tone: "danger" });
  assert.deepEqual(quotaPill([claude({ windows: [{ id: "anthropic:7d", usedPct: 80, resetAt: null }] })])?.tone, "warning");
  assert.deepEqual(quotaPill([claude({ status: "limited" })]), { label: "Claude · Limit reached", tone: "danger" });
  assert.deepEqual(quotaPill([claude(), claude({ status: "limited" })]), { label: "Claude · 1/2 ready", tone: "warning" });
  assert.deepEqual(quotaPill([claude({ status: "limited" }), claude({ status: "limited" })]), { label: "Claude · 0/2 ready", tone: "danger" });
  assert.equal(quotaPill([claude({ windows: [] })]), null);
  assert.equal(quotaPill([]), null);
});

test("accounts on different upstreams do not borrow the first one's name", () => {
  assert.equal(quotaPill([claude(), claude({ provider: "openai-codex" })])?.label, "Usage · 2/2 ready");
});
