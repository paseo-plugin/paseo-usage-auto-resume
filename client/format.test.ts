import assert from "node:assert/strict";
import { test } from "node:test";
import { HistoryReasonSchema, type DiscoveredProvider, type HistoryOutcome, type HistoryReason, type ResumeNowResult, type ScheduledJob } from "../shared/rpc";
import { DEFAULT_CONTINUE_PROMPT } from "../shared/prompt";
import {
  bulkAction,
  charactersLeft,
  composerLabel,
  dayChoices,
  dayLabel,
  dayOffset,
  formatClock,
  historyOutcome,
  accountName,
  accountTag,
  resetClause,
  shortenEmail,
  usageWindowLabel,
  usageWindowShort,
  usesTwelveHour,
  resumeSummary,
  timePlaceholder,
  delayChoices,
  groupByDay,
  historyLabel,
  historySummary,
  historyDateLabel,
  modelShortLabel,
  routeLabel,
  resetLabel,
  noteRefusal,
  notePreview,
  placeLabel,
  promptToSave,
  providerHint,
  providerLabel,
  refusalLabel,
  relativeLabel,
  relativeSpoken,
  rescheduleProblem,
  resumeNowToast,
  sortProviders,
  summaryLabels,
  timeEdit,
  timeEditorStart,
  timeOnDay,
  upstreamLabel,
} from "./format";

const job = (overrides: Partial<ScheduledJob>): ScheduledJob => ({
  id: "a-1",
  agentId: "a",
  provider: "codex",
  title: "Task",
  projectName: null,
  workspaceName: null,
  resetAt: null,
  dueAt: new Date(2026, 9, 6, 18, 53).toISOString(),
  enabled: true,
  sending: false,
  background: false,
  ...overrides,
});
const now = new Date(2026, 9, 6, 17, 1).getTime();
const MIN = 60_000;
const HOUR = 60 * MIN;
/** `ms` after `now`, as a due time. */
const after = (ms: number) => new Date(now + ms).toISOString();

test("the editor uses the host's custom grace and rejects future quiet intervals", () => {
  const midnight = Date.parse("2026-10-06T00:00:00Z");
  const timed = job({ resetAt: "2026-10-06T03:00:00Z", timing: { graceMinutes: 8, quietHours: { start: "05:00", end: "07:00" } } });
  assert.ok(rescheduleProblem(timed, "2026-10-06T03:07:00Z", midnight, "24h"));
  assert.equal(rescheduleProblem(timed, "2026-10-06T03:08:00Z", midnight, "24h"), null);
  assert.match(rescheduleProblem(timed, "2026-10-06T05:00:00Z", midnight, "24h")!, /paused/);
  assert.equal(rescheduleProblem(timed, "2026-10-06T07:00:00Z", midnight, "24h"), null);
});

test("composer labels distinguish off, sending, verification and later calendar days", () => {
  assert.equal(composerLabel(job({}), now, "24h"), "Resume 18:53");
  assert.equal(composerLabel(job({ enabled: false }), now, "24h"), "Resume off");
  assert.equal(composerLabel(job({ sending: true, enabled: false }), now, "24h"), "Resuming…");
  const tomorrow = new Date(2026, 9, 7, 8, 30).toISOString();
  assert.equal(composerLabel(job({ dueAt: tomorrow, waiting: "auth" }), now, "24h"), "Check 08:30");
  const weekly = new Date(2026, 9, 11, 8, 30).toISOString();
  assert.equal(composerLabel(job({ dueAt: weekly }), now, "24h"), "Sun 08:30");
});

test("countdowns round up to the minute", () => {
  assert.equal(relativeLabel(new Date(2026, 9, 6, 18, 53).toISOString(), now), "in 1h 52m");
  assert.equal(relativeLabel(new Date(2026, 9, 6, 17, 30, 30).toISOString(), now), "in 30m");
  assert.equal(relativeLabel(new Date(2026, 9, 6, 19, 1).toISOString(), now), "in 2h");
  assert.equal(relativeLabel(new Date(2026, 9, 6, 16, 0).toISOString(), now), "now");
});

test("countdowns of a day or more switch to days and hours, rounded up to the hour", () => {
  assert.equal(relativeLabel(after(0), now), "now");
  assert.equal(relativeLabel(after(-5 * MIN), now), "now");
  assert.equal(relativeLabel(after(1 * MIN), now), "in 1m");
  assert.equal(relativeLabel(after(59 * MIN), now), "in 59m");
  assert.equal(relativeLabel(after(60 * MIN), now), "in 1h");
  assert.equal(relativeLabel(after(23 * HOUR + 59 * MIN), now), "in 23h 59m");
  assert.equal(relativeLabel(after(24 * HOUR), now), "in 1d");
  assert.equal(relativeLabel(after(24 * HOUR + 1 * MIN), now), "in 1d 1h");
  assert.equal(relativeLabel(after(26 * HOUR + 2 * MIN), now), "in 1d 3h");
  assert.equal(relativeLabel(after(47 * HOUR + 30 * MIN), now), "in 2d");
  assert.equal(relativeLabel(after(72 * HOUR), now), "in 3d");
  assert.equal(relativeLabel(after(167 * HOUR + 59 * MIN), now), "in 7d");
  assert.equal(relativeLabel(after(168 * HOUR), now), "in 7d");
  assert.equal(relativeLabel(after(168 * HOUR + 1 * MIN), now), "in 7d 1h");
  assert.equal(relativeLabel(after(168 * HOUR + 59 * MIN), now), "in 7d 1h");
  assert.equal(relativeLabel(after(169 * HOUR), now), "in 7d 1h");
  // Seconds round the minute up first, which carries 23h 59m 30s over the day boundary.
  assert.equal(relativeLabel(after(23 * HOUR + 59 * MIN + 30_000), now), "in 1d");
});

test("spoken countdowns use whole words for the same days, hours and minutes", () => {
  assert.equal(relativeSpoken(after(0), now), "now");
  assert.equal(relativeSpoken(after(1 * MIN), now), "in 1 minute");
  assert.equal(relativeSpoken(after(25 * MIN), now), "in 25 minutes");
  assert.equal(relativeSpoken(after(60 * MIN), now), "in 1 hour");
  assert.equal(relativeSpoken(after(2 * HOUR + 2 * MIN), now), "in 2 hours 2 minutes");
  assert.equal(relativeSpoken(after(24 * HOUR), now), "in 1 day");
  assert.equal(relativeSpoken(after(26 * HOUR + 2 * MIN), now), "in 1 day 3 hours");
  assert.equal(relativeSpoken(after(168 * HOUR), now), "in 7 days");
  assert.equal(relativeSpoken(after(168 * HOUR + 59 * MIN), now), "in 7 days 1 hour");
});

test("days are named relative to today", () => {
  assert.equal(dayLabel(new Date(2026, 9, 6, 23, 59).toISOString(), now), "Today");
  assert.equal(dayLabel(new Date(2026, 9, 7, 0, 1).toISOString(), now), "Tomorrow");
  assert.equal(dayLabel(new Date(2026, 9, 9, 4, 13).toISOString(), now), "Fri, Oct 9");
});

test("jobs are grouped by consecutive day", () => {
  const groups = groupByDay(
    [job({ agentId: "a" }), job({ agentId: "b" }), job({ agentId: "c", dueAt: new Date(2026, 9, 7, 9).toISOString() })],
    now,
  );
  assert.deepEqual(groups.map((group) => [group.label, group.jobs.length]), [["Today", 2], ["Tomorrow", 1]]);
});

test("summary counts agents that will continue and names the next time", () => {
  const later = job({ dueAt: new Date(2026, 9, 6, 20, 0).toISOString() });
  assert.deepEqual(summaryLabels([job({}), later], "24h"), { title: "2 agents will continue", detail: "Next at 18:53" });
  assert.deepEqual(summaryLabels([job({ enabled: false }), later], "24h"), {
    title: "1 agent will continue",
    detail: "Next at 20:00 · 1 skipped",
  });
  assert.deepEqual(summaryLabels([job({ enabled: false })], "24h"), { title: "All turned off", detail: null });
});

test("verification checks are displayed separately from promised continues", () => {
  assert.deepEqual(summaryLabels([job({ waiting: "usage" })], "24h"), {
    title: "1 agent waiting for verification", detail: "Next check at 18:53",
  });
  assert.deepEqual(summaryLabels([job({ waiting: "auth" }), job({ dueAt: new Date(2026, 9, 6, 20, 0).toISOString() })], "24h"), {
    title: "1 agent will continue", detail: "Next check 18:53 · Next at 20:00",
  });
});

test("the header names both the next check and the next continue in time order", () => {
  const at = (hours: number, minutes: number, seconds = 0) => new Date(2026, 9, 6, hours, minutes, seconds).toISOString();
  assert.deepEqual(summaryLabels([job({ waiting: "usage", dueAt: at(19, 58) }), job({ dueAt: at(21, 45) })], "24h"), {
    title: "1 agent will continue", detail: "Next check 19:58 · Next at 21:45",
  });
  assert.deepEqual(summaryLabels([job({ dueAt: at(20, 0) }), job({ waiting: "auth", dueAt: at(21, 0) })], "24h"), {
    title: "1 agent will continue", detail: "Next at 20:00 · Next check 21:00",
  });
  assert.deepEqual(summaryLabels([job({ waiting: "usage", dueAt: at(21, 45, 0) }), job({ dueAt: at(21, 45, 30) })], "24h"), {
    title: "1 agent will continue", detail: "Next check and resume at 21:45",
  });
  assert.deepEqual(summaryLabels([job({ waiting: "usage", dueAt: new Date(2026, 9, 6, 21, 45).toISOString() }), job({ dueAt: new Date(2026, 9, 8, 21, 45).toISOString() })], "24h"), {
    title: "1 agent will continue", detail: "Next check 21:45 · Next at 21:45",
  });
  assert.deepEqual(summaryLabels([job({ enabled: false, dueAt: at(18, 53) }), job({ waiting: "usage", dueAt: at(19, 58) }), job({ dueAt: at(21, 45) })], "24h"), {
    title: "1 agent will continue", detail: "Next check 19:58 · Next at 21:45 · 1 skipped",
  });
});

test("a turned-off check or a continue being sent does not add a misleading check time", () => {
  const at = (hours: number, minutes: number) => new Date(2026, 9, 6, hours, minutes).toISOString();
  assert.deepEqual(summaryLabels([job({ enabled: false, waiting: "usage", dueAt: at(18, 53) }), job({ dueAt: at(20, 0) })], "24h"), {
    title: "1 agent will continue", detail: "Next at 20:00 · 1 skipped",
  });
  assert.deepEqual(summaryLabels([job({ sending: true, dueAt: at(18, 53) }), job({ waiting: "usage", dueAt: at(20, 0) })], "24h"), {
    title: "1 agent will continue", detail: "Next at 18:53 · Next check 20:00",
  });
});

test("the header names the earliest check and continue whatever order the list arrives in", () => {
  // A surface that moved one reservation can hand over a list that is no longer sorted by time.
  const at = (hours: number, minutes: number) => new Date(2026, 9, 6, hours, minutes).toISOString();
  assert.deepEqual(summaryLabels([job({ dueAt: at(21, 0) }), job({ dueAt: at(20, 0) })], "24h"), {
    title: "2 agents will continue", detail: "Next at 20:00",
  });
  assert.deepEqual(summaryLabels([job({ waiting: "usage", dueAt: at(22, 0) }), job({ waiting: "auth", dueAt: at(19, 30) })], "24h"), {
    title: "2 agents waiting for verification", detail: "Next check at 19:30",
  });
  assert.deepEqual(summaryLabels([job({ dueAt: at(21, 45) }), job({ waiting: "usage", dueAt: at(20, 30) }), job({ dueAt: at(20, 0) }), job({ waiting: "usage", dueAt: at(19, 58) })], "24h"), {
    title: "2 agents will continue", detail: "Next check 19:58 · Next at 20:00",
  });
});

test("labels for place", () => {
  assert.equal(placeLabel(job({ projectName: "DoneFolio", workspaceName: "DoneFolio" })), "DoneFolio");
  assert.equal(placeLabel(job({ projectName: "DoneFolio", workspaceName: "issue-233" })), "DoneFolio · issue-233");
  assert.equal(placeLabel(job({})), null);
});

test("provider chips use Paseo's current name, then the built-in name, then the ID", () => {
  assert.equal(providerLabel({ provider: "omp" }), "Oh My Pi");
  assert.equal(providerLabel({ provider: "omp-reserve", providerLabel: "OMP Reserve" }), "OMP Reserve");
  assert.equal(providerLabel({ provider: "omp-sub", providerLabel: "  OMP Sub  " }), "OMP Sub");
  assert.equal(providerLabel({ provider: "omp-reserve" }), "omp-reserve");
  assert.equal(providerLabel({ provider: "omp", providerLabel: "   " }), "Oh My Pi");
  assert.equal(providerLabel({ provider: "omp-sub", providerLabel: "" }), "omp-sub");
  assert.equal(providerLabel({ provider: "constructor" }), "constructor");
});

test("an Oh My Pi row names the upstream provider its model routes through, each with its own quota", () => {
  assert.equal(upstreamLabel({ provider: "omp", model: "openai-codex/gpt-6.2-sol" }), "ChatGPT");
  assert.equal(upstreamLabel({ provider: "omp", model: "anthropic/claude-opus-4-8" }), "Claude");
  assert.equal(upstreamLabel({ provider: "omp", model: "opencode-go/deepseek-v4-flash" }), "OpenCode Go");
  assert.equal(upstreamLabel({ provider: "omp-reserve", providerLabel: "OMP Reserve", model: "anthropic/claude-haiku-4-5" }), "Claude",
    "a profile extending omp resolves by its selector too");
  assert.equal(upstreamLabel({ provider: "omp", model: "gpt-6.2-sol" }), null, "a bare id names no upstream");
  assert.equal(upstreamLabel({ provider: "omp", model: "unknown-provider/some-model" }), null);
  assert.equal(upstreamLabel({ provider: "other", model: "anthropic/claude-opus-4-8" }), null,
    "a non-Oh-My-Pi provider's selector is not an Oh My Pi route");
  assert.equal(upstreamLabel({ provider: "omp" }), null);
  assert.equal(modelShortLabel("openai-codex/gpt-6.2-sol"), "gpt-6.2-sol");
  assert.equal(modelShortLabel("opengateway/amazon/ergo-1.0-ultrafast"), "amazon/ergo-1.0-ultrafast");
  assert.equal(modelShortLabel("claude-opus-4-8"), "claude-opus-4-8");
  assert.equal(routeLabel("openai-codex/gpt-6.2-sol"), "ChatGPT · gpt-6.2-sol");
  assert.equal(routeLabel("anthropic/claude-opus-4-8"), "Claude · claude-opus-4-8");
  assert.equal(routeLabel("mystery/model-1"), "mystery/model-1");
  assert.equal(routeLabel("bare"), "bare");
  assert.equal(modelShortLabel(undefined), null);
  assert.equal(modelShortLabel("  "), null);
});

const provider = (overrides: Partial<DiscoveredProvider>): DiscoveredProvider => ({
  id: "omp",
  label: "Oh My Pi",
  paseoEnabled: true,
  ...overrides,
});

test("a profile's switch names what waits on it and whether Paseo turned it off", () => {
  assert.equal(providerHint(provider({}), 2), "2 pending resumes");
  assert.equal(providerHint(provider({ id: "omp-sub" }), 1), "1 pending resume");
  assert.equal(providerHint(provider({ paseoEnabled: false }), 0), "Off in Paseo");
  assert.equal(providerHint(provider({}), 0), undefined);
});

test("the base omp provider comes first, then its profiles by name", () => {
  const sorted = sortProviders([
    provider({ id: "omp-sub", label: "OMP Sub" }),
    provider({ id: "omp-reserve", label: "OMP Reserve" }),
    provider({}),
  ]);
  assert.deepEqual(sorted.map((entry) => entry.id), ["omp", "omp-reserve", "omp-sub"]);
});

test("a typed time lands on the chosen day in local time", () => {
  assert.equal(timeOnDay("07:30", 1, now), new Date(2026, 9, 7, 7, 30).toISOString());
  assert.equal(timeOnDay("7:05", 0, now), new Date(2026, 9, 6, 7, 5).toISOString());
  assert.equal(timeOnDay("2215", 0, now), new Date(2026, 9, 6, 22, 15).toISOString());
  assert.equal(timeOnDay(" 23:59 ", 3, now), new Date(2026, 9, 9, 23, 59).toISOString());
  for (const bad of ["", "24:00", "12:60", "noon", "1:2", "12:345"]) assert.equal(timeOnDay(bad, 0, now), null, bad);
});

test("day choices are today and tomorrow, plus the job's own day when it is later", () => {
  assert.deepEqual(dayChoices(new Date(2026, 9, 6, 18, 53).toISOString(), now), [
    { offset: 0, label: "Today" },
    { offset: 1, label: "Tomorrow" },
  ]);
  assert.deepEqual(dayChoices(new Date(2026, 9, 9, 4, 13).toISOString(), now), [
    { offset: 0, label: "Today" },
    { offset: 1, label: "Tomorrow" },
    { offset: 3, label: "Fri, Oct 9" },
  ]);
  assert.equal(dayOffset(new Date(2026, 9, 9, 4, 13).toISOString(), now), 3);
});

test("a new time before the reset or over a week out is explained before it is sent", () => {
  const limited = job({ resetAt: new Date(2026, 9, 6, 18, 51).toISOString() });
  assert.equal(
    rescheduleProblem(limited, new Date(2026, 9, 6, 18, 0).toISOString(), now, "24h"),
    "Too early — the limit resets at 18:51. Earliest is 18:53.",
  );
  assert.equal(rescheduleProblem(limited, new Date(2026, 9, 6, 18, 53).toISOString(), now, "24h"), null);
  assert.equal(
    rescheduleProblem(job({}), new Date(2026, 9, 6, 17, 1, 30).toISOString(), now, "24h"),
    "Too early — earliest is 17:02.",
  );
  assert.equal(rescheduleProblem(job({}), new Date(2026, 9, 13, 18, 2).toISOString(), now, "24h"), "Pick a time within 7 days.");
  assert.equal(rescheduleProblem(job({}), new Date(2026, 9, 13, 18, 1).toISOString(), now, "24h"), null);
});

test("the time editor opens on the reservation's own minute and day", () => {
  assert.deepEqual(timeEditorStart(job({ dueAt: new Date(2026, 9, 6, 18, 53, 27).toISOString() }), now, "24h"), { text: "18:53", day: 0, openedAt: now, format: "24h" });
  assert.deepEqual(timeEditorStart(job({ dueAt: new Date(2026, 9, 9, 4, 13, 9).toISOString() }), now, "24h"), { text: "04:13", day: 3, openedAt: now, format: "24h" });
});

// The editor as opened at `now`, then typed into; `at` is when its state is read.
const edit = (row: ScheduledJob, text: string, day: number, at = now) => timeEdit(row, timeEditorStart(row, now, "24h"), { text, day }, at);

test("a reservation's own time is never too early, even when its seconds put it before the first whole minute", () => {
  // Planned from a reset with seconds, as an older or current plan saves it: reset 18:51:27, due 18:53:27.
  const limited = job({ resetAt: new Date(2026, 9, 6, 18, 51, 27).toISOString(), dueAt: new Date(2026, 9, 6, 18, 53, 27).toISOString() });
  assert.equal(
    rescheduleProblem(limited, new Date(2026, 9, 6, 18, 53).toISOString(), now, "24h"),
    "Too early — the limit resets at 18:51. Earliest is 18:54.",
    "18:53:00 alone is before the window",
  );
  assert.deepEqual(edit(limited, "18:53", 0), { dueAt: limited.dueAt, unchanged: true, problem: null });
  assert.deepEqual(edit(limited, "1853", 0), { dueAt: limited.dueAt, unchanged: true, problem: null }, "another spelling of the same minute");
  // A changed minute is checked: the shown earliest saves, the minute before it is refused.
  assert.deepEqual(edit(limited, "18:54", 0), { dueAt: new Date(2026, 9, 6, 18, 54).toISOString(), unchanged: false, problem: null });
  assert.deepEqual(edit(limited, "18:52", 0), {
    dueAt: new Date(2026, 9, 6, 18, 52).toISOString(),
    unchanged: false,
    problem: "Too early — the limit resets at 18:51. Earliest is 18:54.",
  });
  // Only the day changed: the same text on another day is a new time and is checked as one.
  assert.deepEqual(edit(limited, "18:53", 1), { dueAt: new Date(2026, 9, 7, 18, 53).toISOString(), unchanged: false, problem: null });
  assert.deepEqual(edit(limited, "7.30", 0), { dueAt: null, unchanged: false, problem: "Enter a time like 19:30." });
});

test("an overload retry's jittered time and a verification check within the minute open as valid", () => {
  const retry = job({ kind: "overload", dueAt: new Date(2026, 9, 6, 17, 1, 41, 512).toISOString() });
  assert.deepEqual(edit(retry, "17:01", 0), { dueAt: retry.dueAt, unchanged: true, problem: null }, "the jitter is kept, not resampled or rounded");
  const check = job({ waiting: "usage", dueAt: new Date(2026, 9, 6, 17, 1, 30).toISOString() });
  assert.deepEqual(edit(check, "17:01", 0), { dueAt: check.dueAt, unchanged: true, problem: null });
  assert.equal(edit(check, "17:00", 0).problem, "Too early — earliest is 17:02.");
});

test("without a time given, the window is checked against the clock when the editor is read, not a surface's last tick", (t) => {
  // A surface's clock ticks every 10–15 s; here it last ticked at 17:00:55 and the real time is 17:01:05.
  const surfaceTick = new Date(2026, 9, 6, 17, 0, 55).getTime();
  const real = new Date(2026, 9, 6, 17, 1, 5).getTime();
  t.mock.method(Date, "now", () => real);
  const check = job({ waiting: "usage", dueAt: new Date(2026, 9, 6, 17, 30).toISOString() });
  const start = timeEditorStart(check, surfaceTick, "24h");
  // The server would refuse 17:02 now (earliest 17:03), so the editor must too, and name 17:03.
  assert.deepEqual(timeEdit(check, start, { text: "17:02", day: 0 }), {
    dueAt: new Date(2026, 9, 6, 17, 2).toISOString(),
    unchanged: false,
    problem: "Too early — earliest is 17:03.",
  });
  assert.equal(timeEdit(check, start, { text: "17:03", day: 0 }).problem, null, "the earliest it names saves");
  assert.deepEqual(timeEdit(check, start, start), { dueAt: check.dueAt, unchanged: true, problem: null }, "the opening time still saves as is");
});

test("an editor open across midnight keeps the days it offered when it opened", () => {
  // Opened at 23:59:55 for 00:30:27 tomorrow; read again five seconds after midnight.
  const opened = new Date(2026, 9, 6, 23, 59, 55).getTime();
  const afterMidnight = new Date(2026, 9, 7, 0, 0, 5).getTime();
  const late = job({ dueAt: new Date(2026, 9, 7, 0, 30, 27).toISOString() });
  const start = timeEditorStart(late, opened, "24h");
  assert.deepEqual(start, { text: "00:30", day: 1, openedAt: opened, format: "24h" });
  assert.deepEqual(timeEdit(late, start, start, afterMidnight), { dueAt: late.dueAt, unchanged: true, problem: null });
  // Tomorrow as offered at 23:59 is still October 7, not the day after it.
  assert.deepEqual(timeEdit(late, start, { text: "00:45", day: 1 }, afterMidnight), {
    dueAt: new Date(2026, 9, 7, 0, 45).toISOString(),
    unchanged: false,
    problem: null,
  });
  // Today as offered at 23:59 is October 6, now past, and is checked against the current time.
  assert.deepEqual(timeEdit(late, start, { text: "23:59", day: 0 }, afterMidnight), {
    dueAt: new Date(2026, 9, 6, 23, 59).toISOString(),
    unchanged: false,
    problem: "Too early — earliest is 00:02.",
  });
});

test("a reservation already past, even from yesterday, opens unchanged and saves as is", () => {
  const overdue = job({ dueAt: new Date(2026, 9, 5, 18, 53, 27).toISOString() });
  assert.deepEqual(timeEditorStart(overdue, now, "24h"), { text: "18:53", day: 0, openedAt: now, format: "24h" });
  assert.deepEqual(edit(overdue, "18:53", 0), { dueAt: overdue.dueAt, unchanged: true, problem: null });
  assert.deepEqual(edit(overdue, "18:53", 0, new Date(2026, 9, 6, 19, 0).getTime()), { dueAt: overdue.dueAt, unchanged: true, problem: null }, "after today's 18:53 too");
  // Typed into, it is a new time today, checked as one.
  assert.deepEqual(edit(overdue, "18:54", 0), { dueAt: new Date(2026, 9, 6, 18, 54).toISOString(), unchanged: false, problem: null });
});

test("the server's refusals read the same way", () => {
  const limited = job({ resetAt: new Date(2026, 9, 6, 18, 51).toISOString() });
  const earliest = new Date(2026, 9, 6, 18, 53).toISOString();
  assert.equal(refusalLabel(limited, { changed: false, reason: "too-early", earliest }, "24h"), "Too early — the limit resets at 18:51. Earliest is 18:53.");
  assert.equal(refusalLabel(limited, { changed: false, reason: "too-late" }, "24h"), "Pick a time within 7 days.");
  assert.equal(refusalLabel(limited, { changed: false, reason: "sending" }, "24h"), "This agent is continuing now.");
  assert.equal(refusalLabel(limited, { changed: false, reason: "changed" }, "24h"), "This schedule already ran or changed.");
});

test("delay presets add to the reservation's time and are offered only within the allowed window", () => {
  const at = (day: number, hours: number, minutes: number) => new Date(2026, 9, day, hours, minutes).toISOString();
  assert.deepEqual(delayChoices(job({}), now, "24h"), [
    { label: "+10m", spoken: "Delay 10 minutes", dueAt: at(6, 19, 3), problem: null },
    { label: "+30m", spoken: "Delay 30 minutes", dueAt: at(6, 19, 23), problem: null },
    { label: "+1h", spoken: "Delay 1 hour", dueAt: at(6, 19, 53), problem: null },
  ]);
  const nearLimit = delayChoices(job({ dueAt: at(13, 17, 30) }), now, "24h");
  assert.deepEqual(nearLimit.map((choice) => choice.problem !== null), [false, false, true]);
});

test("each Resume now result reads as one toast, colored by what it means", () => {
  const toast = (result: ResumeNowResult) => { const { tone, message } = resumeNowToast(result, now, "24h"); return `${tone}: ${message}`; };
  assert.equal(toast({ result: "sent" }), "success: Continue sent");
  assert.equal(toast({ result: "used_up", until: new Date(2026, 9, 6, 18, 53).toISOString() }), "warning: Usage is still used up until 18:53");
  assert.equal(toast({ result: "used_up", until: new Date(2026, 9, 7, 9, 0).toISOString() }), "warning: Usage is still used up until Tmr 09:00");
  assert.equal(toast({ result: "used_up", until: new Date(2026, 9, 9, 9, 0).toISOString() }), "warning: Usage is still used up until Fri 09:00");
  assert.equal(toast({ result: "used_up", until: null }), "warning: Usage is still used up");
  assert.equal(toast({ result: "unverified", waiting: "auth" }), "warning: Couldn’t verify the account. Check the OMP login.");
  assert.equal(toast({ result: "unverified", waiting: "usage" }), "warning: Couldn’t verify usage. Try again shortly.");
  assert.equal(toast({ result: "canceled", reason: "new_message" }), "warning: Canceled · a newer message");
  assert.equal(toast({ result: "canceled", reason: "subagent" }), "warning: Canceled · subagent managed by parent");
  assert.equal(toast({ result: "send_failed" }), "error: Couldn’t send the continue");
  assert.equal(toast({ result: "busy" }), "info: The agent is still working. Try again when it stops.");
  assert.equal(toast({ result: "sending" }), "info: This agent is continuing now.");
  assert.equal(toast({ result: "changed" }), "info: This schedule already ran or changed.");
  assert.equal(toast({ result: "unavailable" }), "error: Auto Resume settings couldn’t be read.");
});

test("one bulk button turns everything off while anything is on", () => {
  assert.deepEqual(bulkAction([job({}), job({ enabled: false })]), { enabled: false, label: "Turn all off", shortLabel: "All off" });
  assert.deepEqual(bulkAction([job({ enabled: false }), job({ sending: true })]), { enabled: true, label: "Turn all on", shortLabel: "All on" });
});

test("every recorded result reads as one line", () => {
  const cases: Array<[HistoryOutcome, HistoryReason | undefined, string]> = [
    ["continued", undefined, "Continued"],
    ["send_failed", undefined, "Couldn’t send the continue"],
    ["skipped", undefined, "Skipped · turned off"],
    ["interrupted", undefined, "Dropped · interrupted by a restart"],
    ["gave_up", "attempts", "Gave up · automatic continue limit reached"],
    ["gave_up", "retries", "Gave up · usage retries exhausted"],
    ["gave_up", "overload_retries", "Gave up · overload retries exhausted"],
    ["canceled", "overload_off", "Canceled · overload retry turned off"],
    ["gave_up", undefined, "Gave up"],
    ["canceled", "turn_started", "Canceled · turn started"],
    ["canceled", "new_message", "Canceled · a newer message"],
    ["canceled", "turn_finished", "Canceled · turn finished"],
    ["canceled", "agent_missing", "Canceled · agent not found"],
    ["canceled", "archived", "Canceled · agent archived"],
    ["canceled", "provider_changed", "Canceled · provider changed"],
    ["canceled", "model_changed", "Canceled · model changed"],
    ["canceled", "agent_busy", "Canceled · agent was busy"],
    ["canceled", "permission", "Canceled · waiting for permission"],
    ["canceled", "account_changed", "Canceled · account changed"],
    ["canceled", "api_route", "Canceled · API billing route"],
    ["canceled", "provider_off", "Canceled · provider turned off"],
    ["canceled", "background_off", "Canceled · background agents turned off"],
    ["canceled", "subagent", "Canceled · subagent managed by parent"],
    ["canceled", "unsupported_cli", "Canceled · provider not supported"],
    ["canceled", undefined, "Canceled"],
  ];
  for (const [outcome, reason, label] of cases) assert.equal(historyLabel({ outcome, reason }), label, `${outcome}/${reason}`);
  const canceledReasons = new Set(cases.filter(([outcome, reason]) => outcome === "canceled" && reason).map(([, reason]) => reason));
  const gaveUpReasons = new Set(["attempts", "retries", "overload_retries"]);
  for (const reason of HistoryReasonSchema.options) {
    assert.ok(canceledReasons.has(reason) || gaveUpReasons.has(reason), `${reason} has a label`);
  }
});

test("a result Resume now started says so", () => {
  assert.equal(historyLabel({ outcome: "continued", trigger: "manual" }), "Continued · Resume now");
  assert.equal(historyLabel({ outcome: "canceled", reason: "new_message", trigger: "manual" }), "Canceled · a newer message · Resume now");
  assert.equal(historyLabel({ outcome: "canceled", reason: "subagent", trigger: "manual" }), "Canceled · subagent managed by parent · Resume now");
  assert.equal(historyLabel({ outcome: "send_failed", trigger: "manual" }), "Couldn’t send the continue · Resume now");
});

test("the collapsed header counts results by kind", () => {
  const outcomes: HistoryOutcome[] = ["continued", "canceled", "continued", "send_failed", "interrupted", "gave_up", "skipped"];
  assert.equal(historySummary(outcomes.map((outcome) => ({ outcome }))), "2 continued · 1 canceled · 1 skipped · 1 gave up · 1 failed · 1 dropped");
  assert.equal(historySummary([{ outcome: "canceled" }]), "1 canceled");
});

test("every history row is dated in local time", () => {
  assert.equal(historyDateLabel(new Date(2026, 9, 6, 0, 5).toISOString()), "Oct 6");
  assert.equal(historyDateLabel(new Date(2026, 9, 5, 23, 10).toISOString()), "Oct 5");
});

test("an empty prompt or the built-in one is saved as the default", () => {
  for (const text of ["", "  \n ", DEFAULT_CONTINUE_PROMPT, `\n${DEFAULT_CONTINUE_PROMPT}  `]) {
    assert.equal(promptToSave(text), null, JSON.stringify(text.slice(0, 20)));
  }
  assert.equal(promptToSave("  Keep going.\n"), "Keep going.");
  assert.equal(promptToSave(`${DEFAULT_CONTINUE_PROMPT} Run the tests.`), `${DEFAULT_CONTINUE_PROMPT} Run the tests.`);
});

test("the characters left show only near the limit", () => {
  assert.equal(charactersLeft(0, 2000), null);
  assert.equal(charactersLeft(1800, 2000), null);
  assert.equal(charactersLeft(1801, 2000), "199 characters left");
  assert.equal(charactersLeft(1999, 2000), "1 character left");
  assert.equal(charactersLeft(2000, 2000), "0 characters left");
  assert.equal(charactersLeft(3601, 4000), "399 characters left");
});

test("a note preview is one line, cut with an ellipsis", () => {
  assert.equal(notePreview("Run the tests.", 40), "Run the tests.");
  assert.equal(notePreview("  Run the tests.\n\n  Then push.  ", 40), "Run the tests. Then push.");
  assert.equal(notePreview("Run the migration tests first", 12), "Run the mig…");
  assert.equal(notePreview("Run the tests first", 9), "Run the…", "no space before the ellipsis");
  assert.equal(notePreview("x".repeat(2000), 80).length, 80);
});

test("a refused note says why", () => {
  assert.equal(noteRefusal("changed"), "This reservation already ran, was canceled or was replaced, so these extra instructions can’t be saved.");
  assert.match(noteRefusal("sending"), /being sent/);
});

test("overload labels identify retries while sending, disabled, and verification states still win", () => {
  const dueAt = new Date(2026, 9, 6, 14, 3).toISOString();
  const row = job({ kind: "overload", dueAt });
  assert.equal(composerLabel(row, Date.parse(dueAt), "24h"), "Retry 14:03");
  assert.equal(composerLabel({ ...row, waiting: "usage" }, Date.parse(dueAt), "24h"), "Check 14:03");
  assert.equal(composerLabel({ ...row, enabled: false }, Date.parse(dueAt), "24h"), "Resume off");
  assert.equal(composerLabel({ ...row, sending: true }, Date.parse(dueAt), "24h"), "Resuming…");
  assert.equal(historyLabel({ kind: "overload", outcome: "continued", trigger: "manual" }), "Continued · after overload · Resume now");
});

const clock = (hours: number, minutes: number) => new Date(2026, 9, 6, hours, minutes).toISOString();

test("clock times read in the style the user chose, with midnight and noon spelled correctly", () => {
  assert.equal(formatClock(clock(0, 5), "24h"), "00:05");
  assert.equal(formatClock(clock(12, 0), "24h"), "12:00");
  assert.equal(formatClock(clock(23, 59), "24h"), "23:59");
  assert.equal(formatClock(clock(0, 5), "12h"), "12:05 AM");
  assert.equal(formatClock(clock(11, 59), "12h"), "11:59 AM");
  assert.equal(formatClock(clock(12, 0), "12h"), "12:00 PM");
  assert.equal(formatClock(clock(13, 7), "12h"), "1:07 PM");
  assert.equal(formatClock(clock(23, 59), "12h"), "11:59 PM");
  assert.equal(formatClock("not a time", "12h"), "--:--");
});

test("auto follows the device locale, in either clock style", () => {
  assert.equal(formatClock(clock(19, 58), "auto", "en-US"), "7:58 PM");
  assert.equal(formatClock(clock(19, 58), "auto", "en-GB"), "19:58");
  assert.equal(formatClock(clock(0, 5), "auto", "de-DE"), "00:05");
  assert.equal(usesTwelveHour("auto", "en-US"), true);
  assert.equal(usesTwelveHour("auto", "en-GB"), false);
  assert.equal(usesTwelveHour("12h", "en-GB"), true, "an explicit choice wins over the locale");
  assert.equal(usesTwelveHour("24h", "en-US"), false);
  assert.equal(timePlaceholder("24h"), "19:30");
  assert.equal(timePlaceholder("12h"), "7:30 PM");
});

test("every clock the plugin writes honors the chosen style", () => {
  const due = clock(19, 58);
  assert.equal(composerLabel(job({ dueAt: due }), now, "12h"), "Resume 7:58 PM");
  assert.equal(composerLabel(job({ dueAt: due, waiting: "usage" }), now, "12h"), "Check 7:58 PM");
  assert.equal(summaryLabels([job({ dueAt: due })], "12h").detail, "Next at 7:58 PM");
  assert.equal(summaryLabels([job({ dueAt: due })], "24h").detail, "Next at 19:58");
  assert.equal(
    resumeNowToast({ result: "used_up", until: new Date(2026, 9, 7, 0, 30).toISOString() }, now, "12h").message,
    "Usage is still used up until Tmr 12:30 AM",
  );
  assert.equal(timeEditorStart(job({ dueAt: due }), now, "12h").text, "7:58 PM");
  const limited = job({ resetAt: new Date(2026, 9, 6, 18, 51).toISOString() });
  assert.equal(
    refusalLabel(limited, { changed: false, reason: "too-early", earliest: new Date(2026, 9, 6, 18, 53).toISOString() }, "12h"),
    "Too early — the limit resets at 6:51 PM. Earliest is 6:53 PM.",
  );
});

test("the time field accepts 24-hour and AM/PM spellings", () => {
  const at = (text: string) => timeOnDay(text, 0, now);
  const local = (hours: number, minutes: number) => new Date(2026, 9, 6, hours, minutes).toISOString();
  assert.equal(at("7:05pm"), local(19, 5));
  assert.equal(at("7:05 PM"), local(19, 5));
  assert.equal(at("7:05 p.m."), local(19, 5));
  assert.equal(at("7pm"), local(19, 0));
  assert.equal(at("705 am"), local(7, 5));
  assert.equal(at("12:30am"), local(0, 30), "12 AM is just after midnight");
  assert.equal(at("12:30 PM"), local(12, 30), "12 PM is just after noon");
  assert.equal(at("12am"), local(0, 0));
  assert.equal(at("12pm"), local(12, 0));
  assert.equal(at("19:05"), local(19, 5));
  assert.equal(at("0:30"), local(0, 30));
  for (const text of ["13pm", "0pm", "7:60pm", "25:00", "7", "19", "pm", "7:5pm", "7:05 xm", ""]) assert.equal(at(text), null, text);
});

test("the editor reads and explains a 12-hour entry the same as its 24-hour twin", () => {
  const row = job({ dueAt: clock(18, 53) });
  const start = timeEditorStart(row, now, "12h");
  assert.equal(start.text, "6:53 PM");
  assert.deepEqual(timeEdit(row, start, { text: "18:53", day: 0 }, now), { dueAt: row.dueAt, unchanged: true, problem: null });
  assert.deepEqual(timeEdit(row, start, start, now), { dueAt: row.dueAt, unchanged: true, problem: null });
  assert.equal(timeEdit(row, start, { text: "7:30pm", day: 0 }, now).dueAt, clock(19, 30));
  assert.equal(timeEdit(row, start, { text: "soon", day: 0 }, now).problem, "Enter a time like 7:30 PM.");
});

test("usage windows get a friendly name, never the raw id", () => {
  assert.equal(usageWindowLabel("openai-codex:primary"), "5-hour");
  assert.equal(usageWindowLabel("openai-codex:secondary"), "Weekly");
  assert.equal(usageWindowLabel("anthropic:5h"), "5-hour");
  assert.equal(usageWindowLabel("anthropic:7d"), "Weekly");
  assert.equal(usageWindowLabel("anthropic:7d_opus"), "Weekly · Opus");
  assert.equal(usageWindowLabel("opencode-go:rolling-5h"), "Rolling 5-hour");
  assert.equal(usageWindowLabel("opencode-go:rolling"), "Rolling 5-hour");
  assert.equal(usageWindowLabel("opencode-go:weekly"), "Weekly");
  assert.equal(usageWindowLabel("opencode-go:monthly"), "Monthly");
  assert.equal(usageWindowLabel("x:30d"), "Monthly");
  assert.equal(usageWindowLabel("x:1d"), "Daily");
  assert.equal(usageWindowLabel("x:3d"), "3-day");
  assert.equal(usageWindowLabel("x:12h"), "12-hour");
  assert.equal(usageWindowLabel("monthly"), "Monthly");
  assert.equal(usageWindowLabel("openai-codex:"), "Usage limit");
  assert.equal(usageWindowShort("openai-codex:primary"), "5h");
  assert.equal(usageWindowShort("anthropic:7d"), "Weekly");
  assert.equal(usageWindowShort("opencode-go:rolling-5h"), "5h");
});

test("an account is a short quiet tag", () => {
  assert.equal(accountTag("f6c853ae"), "f6c8");
  assert.equal(accountTag("F6-C8_53"), "f6c8");
});

test("an account reads as its email, shortened in the middle only when it is long", () => {
  assert.deepEqual(accountName({ account: "f6c853ae", email: " you@mail.com " }), { text: "you@mail.com", label: "Account you@mail.com" });
  assert.deepEqual(accountName({ account: "f6c853ae" }), { text: "f6c8", label: "Account f6c8" });
  assert.deepEqual(accountName({ account: "f6c853ae", email: "  " }), { text: "f6c8", label: "Account f6c8" });
  const long = "first.middle.last.name.with.suffix@example.com";
  const shown = accountName({ account: "x", email: long }, 30);
  assert.equal(shown.label, `Account ${long}`);
  assert.equal(shown.text.length, 30);
  assert.match(shown.text, /^first\.mid.*….*@example\.com$/);
  assert.equal(shortenEmail("a@b.co", 12), "a@b.co");
});

test("an email whose domain alone is too long is shortened as a whole", () => {
  const email = "me@an-extremely-long-company-domain-name.example.org";
  const text = shortenEmail(email, 24);
  assert.equal(text.length, 24);
  assert.ok(text.startsWith("me@") && text.includes("…") && text.endsWith("e.example.org".slice(-3)));
});

test("a reset clause names the clock within a day and the date beyond, with the wait in brackets", () => {
  assert.equal(resetClause(after(2 * HOUR + 57 * MIN), now, "12h"), "resets 7:58 PM (in 2h 57m)");
  assert.equal(resetClause(after(2 * HOUR + 57 * MIN), now, "24h"), "resets 19:58 (in 2h 57m)");
  assert.equal(resetClause(after(3 * 24 * HOUR), now, "12h"), "resets Oct 9 (in 3d)");
  assert.equal(resetClause(after(-MIN), now, "24h"), "resets now");
  assert.equal(resetClause(null, now, "24h"), null);
  assert.equal(resetClause("garbage", now, "24h"), null);
});

test("the status strip names the next row, its kind, and the counts", () => {
  const summary = resumeSummary([
    job({ id: "late", agentId: "late", dueAt: clock(21, 45) }),
    job({ id: "check", agentId: "check", waiting: "usage", dueAt: clock(19, 58) }),
    job({ id: "off", agentId: "off", enabled: false, dueAt: clock(18, 0) }),
  ], now, "12h");
  assert.deepEqual(summary.next, { time: "7:58 PM", relative: "in 2h 57m", spoken: "in 2 hours 57 minutes", check: true });
  assert.deepEqual(summary.counts, { resumes: 1, checks: 1, skipped: 1 });
  assert.equal(resumeSummary([job({ enabled: false })], now, "24h").next, null);
});

test("a result splits into a headline, its tone, and why", () => {
  assert.deepEqual(historyOutcome({ outcome: "continued" }), { title: "Continued", detail: null, tone: "success" });
  assert.deepEqual(historyOutcome({ outcome: "canceled", reason: "new_message", trigger: "manual" }), { title: "Canceled", detail: "a newer message · Resume now", tone: "neutral" });
  assert.equal(historyOutcome({ outcome: "gave_up", reason: "attempts" }).tone, "danger");
  assert.equal(historyOutcome({ outcome: "interrupted" }).tone, "warning");
});

test("a usage reset reads as time left plus the clock, in the chosen style", () => {
  assert.deepEqual(resetLabel(after(2 * HOUR + 57 * MIN), now, "24h"), { text: "Resets in 2h 57m · 19:58", spoken: "Resets in 2 hours 57 minutes, at 19:58" });
  assert.equal(resetLabel(after(2 * HOUR + 57 * MIN), now, "12h")!.text, "Resets in 2h 57m · 7:58 PM");
  assert.match(resetLabel(after(3 * 24 * HOUR), now, "12h")!.text, /^Resets in 3d · Oct 9$/);
  assert.equal(resetLabel(after(-MIN), now, "24h")!.text, "Resets now");
  assert.equal(resetLabel(null, now, "24h"), null);
  assert.equal(resetLabel("garbage", now, "24h"), null);
});
