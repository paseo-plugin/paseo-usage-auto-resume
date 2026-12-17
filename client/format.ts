import type { DiscoveredProvider, HistoryEntry, HistoryOutcome, HistoryReason, RescheduleResult, ResumeNowResult, ScheduledJob, SetNoteResult, Waiting } from "../shared/rpc";
import { DEFAULT_CONTINUE_PROMPT } from "../shared/prompt";
import { rescheduleWindow, wholeMinuteAtOrAfter } from "../shared/schedule";
import { allowedAt } from "../shared/policy";
import type { ProviderSettings } from "../shared/settings";

/** How clock times read on every surface: "auto" follows the device's locale. */
export type TimeFormat = ProviderSettings["timeFormat"];

/** A row's provider chip: Paseo's current name, else the built-in one, else the ID, so older servers and removed providers still read. */
export function providerLabel(row: { provider: string; providerLabel?: string }): string {
  const named = row.providerLabel?.trim();
  if (named) return named;
  return row.provider === "omp" ? "Oh My Pi" : row.provider;
}

/**
 * Upstream providers Oh My Pi routes a session to, by the prefix of its `provider/model` selector.
 * Each carries its own quota, so the row names it (ChatGPT, Claude, OpenCode Go) instead of only
 * Oh My Pi.
 */
const OMP_UPSTREAM_LABELS: Record<string, string> = {
  "openai-codex": "ChatGPT",
  anthropic: "Claude",
  "opencode-go": "OpenCode Go",
  openai: "OpenAI",
  "github-copilot": "Copilot",
  cursor: "Cursor",
  "xai-oauth": "xAI",
  xai: "xAI",
  google: "Gemini",
  gemini: "Gemini",
  zai: "Z.AI",
  "kimi-code": "Kimi",
  "kimi-code-global": "Kimi",
  "minimax-code": "MiniMax",
  "ollama-cloud": "Ollama Cloud",
  kiro: "Kiro",
  devin: "Devin",
  "cline-pass": "Cline",
  "alibaba-token-plan": "Alibaba",
  "muse-code": "Muse Code",
};

/** Quota reports name the upstream directly, even for routes new to this client. */
export function upstreamName(id: string): string {
  return Object.hasOwn(OMP_UPSTREAM_LABELS, id) ? OMP_UPSTREAM_LABELS[id]! : id;
}

type RoutedRow = { provider: string; providerLabel?: string; model?: string; upstream?: string };

/** Prefer the resolved route. Older servers only sent a model selector, sometimes just a bare id. */
export function upstreamId(row: RoutedRow): string | null {
  const resolved = row.upstream?.trim();
  if (resolved) return resolved;
  const model = row.model?.trim();
  if (!model) return null;
  const slash = model.indexOf("/");
  if (slash <= 0) return null;
  const route = model.slice(0, slash);
  if (!Object.hasOwn(OMP_UPSTREAM_LABELS, route)) return null;
  const named = providerLabel(row);
  const isOmpLike = /^omp($|-)/.test(row.provider) || /oh my pi|\bomp\b/i.test(named);
  return isOmpLike ? route : null;
}

export function upstreamLabel(row: RoutedRow): string | null {
  const id = upstreamId(row);
  return id ? upstreamName(id) : null;
}

/** A `provider/model` selector as people read it: "ChatGPT · gpt-6.2-sol"; the selector itself when its route is unknown. */
export function routeLabel(selector: string): string {
  const slash = selector.indexOf("/");
  const route = slash > 0 ? selector.slice(0, slash) : "";
  return Object.hasOwn(OMP_UPSTREAM_LABELS, route) ? `${OMP_UPSTREAM_LABELS[route]} · ${selector.slice(slash + 1)}` : selector;
}

/** A model row line: the bare id behind a `provider/model` selector, or the id itself. */
export function modelShortLabel(model: string | undefined): string | null {
  const trimmed = model?.trim();
  if (!trimmed) return null;
  const slash = trimmed.indexOf("/");
  const bare = slash > 0 ? trimmed.slice(slash + 1) : trimmed;
  return bare || null;
}

/** The base `omp` provider first, then the profiles built on it by name. */
export function sortProviders(providers: readonly DiscoveredProvider[]): DiscoveredProvider[] {
  const rank = (provider: DiscoveredProvider) => (provider.id === "omp" ? 0 : 1);
  return [...providers].sort((left, right) => rank(left) - rank(right) || left.label.localeCompare(right.label));
}

/** What is waiting on a provider profile, for its switch. */
export function providerHint(provider: DiscoveredProvider, pending: number): string | undefined {
  return [
    pending ? `${pending} pending resume${pending === 1 ? "" : "s"}` : null,
    provider.paseoEnabled ? null : "Off in Paseo",
  ]
    .filter(Boolean)
    .join(" · ") || undefined;
}

const pad = (value: number) => String(value).padStart(2, "0");

/** Whether `format` shows an AM/PM clock; "auto" asks the device's locale. */
export function usesTwelveHour(format: TimeFormat, locale?: string): boolean {
  if (format !== "auto") return format === "12h";
  return new Intl.DateTimeFormat(locale, { hour: "numeric" }).resolvedOptions().hour12 === true;
}

/** The wall clock in the device's time zone: "19:58" (24h), "7:58 PM" (12h), or the locale's own style (auto). */
export function formatClock(iso: string, format: TimeFormat, locale?: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "--:--";
  const hours = date.getHours();
  if (format === "24h") return `${pad(hours)}:${pad(date.getMinutes())}`;
  if (format === "12h") return `${hours % 12 || 12}:${pad(date.getMinutes())} ${hours < 12 ? "AM" : "PM"}`;
  const hour = usesTwelveHour("auto", locale) ? "numeric" : "2-digit";
  return new Intl.DateTimeFormat(locale, { hour, minute: "2-digit" }).format(date).replace(/[\u202f\u00a0]/g, " ");
}

/** What the time field asks for: an example in the style the user reads times in. */
export function timePlaceholder(format: TimeFormat, locale?: string): string {
  return usesTwelveHour(format, locale) ? "7:30 PM" : "19:30";
}

/** A friendly name for a usage window id such as `openai-codex:primary` or `anthropic:7d`; never the raw id. */
export function usageWindowLabel(id: string): string {
  const key = id.includes(":") ? id.slice(id.indexOf(":") + 1) : id;
  const parts = key.toLowerCase().split(/[^a-z0-9.]+/).filter(Boolean);
  if (!parts.length) return "Usage limit";
  const word = (part: string): string => {
    const hours = /^(\d+)h$/.exec(part);
    if (hours) return `${hours[1]}-hour`;
    const days = /^(\d+)d$/.exec(part);
    if (days) return days[1] === "1" ? "Daily" : days[1] === "7" ? "Weekly" : days[1] === "30" ? "Monthly" : `${days[1]}-day`;
    switch (part) {
      case "primary": return "5-hour";
      case "secondary": return "Weekly";
      default: return part[0]!.toUpperCase() + part.slice(1);
    }
  };
  const words = parts.map(word);
  if (parts[0] === "rolling") return `Rolling ${/^\d+h$/.test(parts[1] ?? "") ? words[1] : "5-hour"}${words.length > 2 ? ` · ${words.slice(2).join(" ")}` : ""}`;
  return [words[0], ...words.slice(1)].join(" · ");
}

/** The same window in a few characters for a pill: "5h", "Weekly". */
export function usageWindowShort(id: string): string {
  return usageWindowLabel(id).replace(/^Rolling /, "").replace(/(\d+)-hour/g, "$1h").replace(/(\d+)-day/g, "$1d");
}

/** The first characters of an account reference: a short tag that tells two accounts apart. */
export function accountTag(account: string): string {
  const clean = account.replace(/[^a-z0-9]/gi, "");
  return clean.slice(0, 4).toLowerCase() || account.slice(0, 4);
}

/** An email that fits `max` characters: a long name loses its middle and keeps its domain, "very-lo…name@mail.com". */
export function shortenEmail(email: string, max = 30): string {
  const limit = Math.max(max, 12);
  if (email.length <= limit) return email;
  const at = email.lastIndexOf("@");
  const domain = at > 0 ? email.slice(at) : "";
  const local = domain ? email.slice(0, at) : email;
  // A domain that leaves the name under 6 characters is the long part: shorten the whole address instead.
  const keepDomain = limit - domain.length - 1 >= 6;
  const text = keepDomain ? local : email;
  const room = (keepDomain ? limit - domain.length : limit) - 1;
  const head = Math.ceil(room * 0.6);
  return `${text.slice(0, head)}…${text.slice(text.length - (room - head))}${keepDomain ? domain : ""}`;
}

/**
 * Who a usage report is for: the account's email when OMP reports one, else the short tag.
 * `text` is for the row, `label` the full value for a screen reader.
 */
export function accountName(row: { account: string; email?: string }, max = 30): { text: string; label: string } {
  const email = row.email?.trim();
  if (email) return { text: shortenEmail(email, max), label: `Account ${email}` };
  const tag = accountTag(row.account);
  return { text: tag, label: `Account ${tag}` };
}

/**
 * Days, hours and minutes left until `iso`, never less than the real wait; null once it is due.
 * Rounded up to the minute, and from a day on up to the hour, so a weekly reset reads "in 7d 1h", not "in 7d".
 */
function timeLeft(iso: string, now: number): { days: number; hours: number; minutes: number } | null {
  const total = Math.ceil((Date.parse(iso) - now) / 60_000);
  if (total <= 0) return null;
  if (total < 24 * 60) return { days: 0, hours: Math.floor(total / 60), minutes: total % 60 };
  const hours = Math.ceil(total / 60);
  return { days: Math.floor(hours / 24), hours: hours % 24, minutes: 0 };
}

/** Time left until `iso`: "in 25m", "in 2h 2m", then "in 1d 2h" from a day on. */
export function relativeLabel(iso: string, now: number): string {
  const left = timeLeft(iso, now);
  if (!left) return "now";
  return `in ${[left.days && `${left.days}d`, left.hours && `${left.hours}h`, left.minutes && `${left.minutes}m`].filter(Boolean).join(" ")}`;
}

const spokenUnit = (count: number, unit: string) => (count ? `${count} ${unit}${count === 1 ? "" : "s"}` : null);

/** `relativeLabel` in words, for screen readers: "in 25 minutes", "in 7 days 1 hour". */
export function relativeSpoken(iso: string, now: number): string {
  const left = timeLeft(iso, now);
  if (!left) return "now";
  return `in ${[spokenUnit(left.days, "day"), spokenUnit(left.hours, "hour"), spokenUnit(left.minutes, "minute")].filter(Boolean).join(" ")}`;
}

/** When a usage window resets: "Resets in 2h 43m · 7:58 PM" within a day, "Resets in 6d 23h · Oct 22" beyond; null while unknown. */
export function resetLabel(iso: string | null, now: number, format: TimeFormat): { text: string; spoken: string } | null {
  if (!iso || !Number.isFinite(Date.parse(iso))) return null;
  const left = timeLeft(iso, now);
  if (!left) return { text: "Resets now", spoken: "Resets now" };
  const within = left.days === 0;
  const when = within ? formatClock(iso, format) : historyDateLabel(iso);
  return {
    text: `Resets ${relativeLabel(iso, now)} · ${when}`,
    spoken: `Resets ${relativeSpoken(iso, now)}, ${within ? `at ${when}` : `on ${when}`}`,
  };
}

/** A reset as one short clause: "resets 4:40 PM (in 1h 28m)" within a day, "resets Dec 22 (in 6d 6h)" beyond; null while unknown. */
export function resetClause(iso: string | null, now: number, format: TimeFormat): string | null {
  if (!iso || !Number.isFinite(Date.parse(iso))) return null;
  const left = timeLeft(iso, now);
  if (!left) return "resets now";
  return `resets ${left.days === 0 ? formatClock(iso, format) : historyDateLabel(iso)} (${relativeLabel(iso, now)})`;
}

function startOfDay(time: number): number {
  const date = new Date(time);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

/** Calendar days from today to `iso`; 0 is today. */
export function dayOffset(iso: string, now: number): number {
  return Math.round((startOfDay(Date.parse(iso)) - startOfDay(now)) / 86_400_000);
}

export function dayLabel(iso: string, now: number): string {
  const days = dayOffset(iso, now);
  if (days <= 0) return "Today";
  if (days === 1) return "Tomorrow";
  return new Date(iso).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
}

export interface DayGroup {
  label: string;
  jobs: ScheduledJob[];
}

/** The list in due time order, earliest first. */
export const byDueAt = (jobs: ScheduledJob[]) => [...jobs].sort((left, right) => left.dueAt.localeCompare(right.dueAt));

/** Jobs are already sorted by due time; consecutive days become sections. */
export function groupByDay(jobs: readonly ScheduledJob[], now: number): DayGroup[] {
  const groups: DayGroup[] = [];
  for (const job of jobs) {
    const label = dayLabel(job.dueAt, now);
    const last = groups[groups.length - 1];
    if (last?.label === label) last.jobs.push(job);
    else groups.push({ label, jobs: [job] });
  }
  return groups;
}

/** Both times when a check and a continue exist; collapsed only when they fall in the same minute. */
function bothLabel(checkAt: string, resumeAt: string, format: TimeFormat): string {
  const checkTime = formatClock(checkAt, format);
  const resumeTime = formatClock(resumeAt, format);
  const sameMinute = Math.floor(Date.parse(checkAt) / 60_000) === Math.floor(Date.parse(resumeAt) / 60_000);
  if (sameMinute) return `Next check and resume at ${checkTime}`;
  if (Date.parse(checkAt) < Date.parse(resumeAt)) return `Next check ${checkTime} · Next at ${resumeTime}`;
  return `Next at ${resumeTime} · Next check ${checkTime}`;
}

/** Headline and detail for the list, e.g. "2 agents will continue" / "Next check 19:58 · Next at 21:45 · 1 skipped". */
export function summaryLabels(jobs: readonly ScheduledJob[], format: TimeFormat = "auto"): { title: string; detail: string | null } {
  const on = jobs.filter((job) => job.enabled);
  const skipped = jobs.length - on.length;
  const skippedLabel = skipped > 0 ? `${skipped} skipped` : null;
  if (on.length === 0) return { title: "All turned off", detail: null };
  const continues = on.filter((job) => !job.waiting);
  const checks = on.filter((job) => job.waiting);
  const title = continues.length ? (continues.length === 1 ? "1 agent will continue" : `${continues.length} agents will continue`)
    : `${checks.length} agent${checks.length === 1 ? "" : "s"} waiting for verification`;
  const check = byDueAt(checks)[0];
  const resume = byDueAt(continues)[0];
  const next = !check ? `Next at ${formatClock(resume!.dueAt, format)}`
    : !resume ? `Next check at ${formatClock(check.dueAt, format)}`
      : bothLabel(check.dueAt, resume.dueAt, format);
  return { title, detail: [next, skippedLabel].filter(Boolean).join(" · ") };
}

export interface ResumeSummary {
  title: string;
  /** The earliest turned-on row: when, how soon, and whether it is a status check or a continue. */
  next: { time: string; relative: string; spoken: string; check: boolean } | null;
  /** Rows that will continue, rows that wait on a status check, and rows turned off. */
  counts: { resumes: number; checks: number; skipped: number };
}

/** The status strip at the top of the screen. */
export function resumeSummary(jobs: readonly ScheduledJob[], now: number, format: TimeFormat): ResumeSummary {
  const on = byDueAt(jobs.filter((job) => job.enabled));
  const first = on[0];
  return {
    title: summaryLabels(jobs, format).title,
    next: first ? {
      time: formatClock(first.dueAt, format),
      relative: relativeLabel(first.dueAt, now),
      spoken: relativeSpoken(first.dueAt, now),
      check: !!first.waiting,
    } : null,
    counts: {
      resumes: on.filter((job) => !job.waiting).length,
      checks: on.filter((job) => job.waiting).length,
      skipped: jobs.length - on.length,
    },
  };
}

export function waitingLabel(job: ScheduledJob): string | null {
  switch (job.waiting) {
    case "auth": return "Waiting for account verification";
    case "usage": return "Waiting for usage verification";
    default: return null;
  }
}

/** "Tmr" or a short weekday for a later day, as the pill writes them; null for today. */
function shortDay(iso: string, now: number): string | null {
  const offset = dayOffset(iso, now);
  if (offset <= 0) return null;
  return offset === 1 ? "Tmr" : new Date(iso).toLocaleDateString("en-US", { weekday: "short" });
}

/** Fits Paseo's narrow pill; the popover shows the full day and time. */
export function composerLabel(job: ScheduledJob, now: number, format: TimeFormat): string {
  if (job.sending) return "Resuming…";
  if (!job.enabled) return "Resume off";
  const time = formatClock(job.dueAt, format);
  if (job.waiting) return `Check ${time}`;
  if (job.kind === "overload") return `Retry ${[shortDay(job.dueAt, now), time].filter(Boolean).join(" ")}`;
  return `${shortDay(job.dueAt, now) ?? "Resume"} ${time}`;
}

/** Where the agent lives: "Project · workspace", without repeating a name. */
export function placeLabel(job: ScheduledJob): string | null {
  const parts = [job.projectName, job.workspaceName].filter((part): part is string => !!part);
  return [...new Set(parts)].join(" · ") || null;
}

export interface DayChoice {
  offset: number;
  label: string;
}

/** Today and Tomorrow, plus the job's own day when a weekly reset put it further out. */
export function dayChoices(dueAt: string, now: number): DayChoice[] {
  const choices = [
    { offset: 0, label: "Today" },
    { offset: 1, label: "Tomorrow" },
  ];
  const own = dayOffset(dueAt, now);
  return own > 1 ? [...choices, { offset: own, label: dayLabel(dueAt, now) }] : choices;
}

/**
 * The hours and minutes a time text names, however it is spelled: 24-hour ("19:05", "1905", "7:05") or
 * with AM/PM ("7:05pm", "7:05 PM", "7 p.m."); null if unreadable. 12 AM is midnight, 12 PM noon.
 */
function parseTime(text: string): { hours: number; minutes: number } | null {
  const clock24 = /^\s*(\d{1,2}):?(\d{2})\s*$/.exec(text);
  if (clock24) {
    const hours = Number(clock24[1]);
    const minutes = Number(clock24[2]);
    return hours > 23 || minutes > 59 ? null : { hours, minutes };
  }
  const clock12 = /^\s*(\d{1,2})(?::?(\d{2}))?\s*([ap])\.?(?:m\.?)?\s*$/i.exec(text);
  if (!clock12) return null;
  const hour = Number(clock12[1]);
  const minutes = Number(clock12[2] ?? 0);
  if (hour < 1 || hour > 12 || minutes > 59) return null;
  return { hours: (hour % 12) + (clock12[3]!.toLowerCase() === "p" ? 12 : 0), minutes };
}

/** "07:30", "7:30", "0730" or "7:30pm" on the day `offset` days from today, local time; null if unreadable. */
export function timeOnDay(text: string, offset: number, now: number): string | null {
  const time = parseTime(text);
  if (!time) return null;
  const date = new Date(now);
  date.setDate(date.getDate() + offset);
  date.setHours(time.hours, time.minutes, 0, 0);
  return date.toISOString();
}

function tooEarlyLabel(job: ScheduledJob, earliest: number, format: TimeFormat): string {
  const at = formatClock(new Date(wholeMinuteAtOrAfter(earliest)).toISOString(), format);
  return job.resetAt ? `Too early — the limit resets at ${formatClock(job.resetAt, format)}. Earliest is ${at}.` : `Too early — earliest is ${at}.`;
}

const TOO_LATE = "Pick a time within 7 days.";

/** Why the server would refuse `dueAt`, checked before sending; null when it is allowed. */
export function rescheduleProblem(job: ScheduledJob, dueAt: string, now: number, format: TimeFormat): string | null {
  const { earliest, latest } = rescheduleWindow(job.resetAt, now, job.timing);
  const target = Date.parse(dueAt);
  const allowed = allowedAt(target, job.timing);
  if (allowed > target) {
    const next = new Date(wholeMinuteAtOrAfter(allowed)).toISOString();
    return `Automatic resumes are paused then. Try ${dayLabel(next, now)} at ${formatClock(next, format)} or later.`;
  }
  if (target < earliest) return tooEarlyLabel(job, earliest, format);
  if (target > latest) return TOO_LATE;
  return null;
}

/** A time editor's entry: the typed text and the chosen day, an offset from the reference day. */
export interface TimeEntry {
  text: string;
  day: number;
}

/**
 * What the time editor opens with: the reservation's own minute, on its day (today when it is already
 * past), plus the moment it was taken; `day` counts from the calendar day of `openedAt`.
 */
export interface TimeEditorStart extends TimeEntry {
  openedAt: number;
  /** How the editor shows and explains times, as chosen in Settings when it opened. */
  format: TimeFormat;
}

/** The opening entry; its `day` is fixed to the calendar day of `now`, the moment the editor opened. */
export function timeEditorStart(job: ScheduledJob, now: number, format: TimeFormat): TimeEditorStart {
  return { text: formatClock(job.dueAt, format), day: Math.max(0, dayOffset(job.dueAt, now)), openedAt: now, format };
}

export interface TimeEdit {
  /** The time the editor stands for: the reservation's own, seconds and all, while unchanged; null when unreadable. */
  dueAt: string | null;
  /** The entry is on the opening day and names the opening hour and minute, however it is spelled. */
  unchanged: boolean;
  problem: string | null;
}

/**
 * The typed time on the chosen day, counted from when the editor opened (`start.openedAt`), not from
 * `now`; the window check reads the current time when it is called, or `now` when one is passed.
 * Unchanged means the entry's day and its hour and minute match the opening entry's, whatever the
 * text's spelling; it keeps the reservation's own time, seconds and all. Any other minute is checked as
 * the server would.
 */
export function timeEdit(job: ScheduledJob, start: TimeEditorStart, entry: TimeEntry, now?: number): TimeEdit {
  const typed = parseTime(entry.text);
  if (!typed) return { dueAt: null, unchanged: false, problem: `Enter a time like ${timePlaceholder(start.format)}.` };
  const opened = parseTime(start.text);
  if (opened && entry.day === start.day && typed.hours === opened.hours && typed.minutes === opened.minutes) {
    return { dueAt: job.dueAt, unchanged: true, problem: null };
  }
  const dueAt = timeOnDay(entry.text, entry.day, start.openedAt)!;
  return { dueAt, unchanged: false, problem: rescheduleProblem(job, dueAt, now ?? Date.now(), start.format) };
}

const SENDING = "This agent is continuing now.";
/** A guarded change found the reservation already ran, was canceled, or moved since it was shown. */
export const SCHEDULE_CHANGED = "This schedule already ran or changed.";

export function refusalLabel(job: ScheduledJob, result: Extract<RescheduleResult, { changed: false }>, format: TimeFormat): string {
  switch (result.reason) {
    case "too-early":
      return tooEarlyLabel(job, result.earliest ? Date.parse(result.earliest) : Date.now(), format);
    case "too-late":
      return TOO_LATE;
    case "sending":
      return SENDING;
    case "changed":
      return SCHEDULE_CHANGED;
  }
}

/** Delays from the reservation's own time, not from now; the sidebar row offers only the first. */
const DELAY_PRESETS = [
  { label: "+10m", spoken: "Delay 10 minutes", ms: 10 * 60_000 },
  { label: "+30m", spoken: "Delay 30 minutes", ms: 30 * 60_000 },
  { label: "+1h", spoken: "Delay 1 hour", ms: 60 * 60_000 },
] as const;

export interface DelayChoice {
  label: string;
  spoken: string;
  dueAt: string;
  /** Why the server would refuse it, or null when it can be offered. */
  problem: string | null;
}

export function delayChoices(job: ScheduledJob, now: number, format: TimeFormat): DelayChoice[] {
  return DELAY_PRESETS.map(({ label, spoken, ms }) => {
    const dueAt = new Date(Date.parse(job.dueAt) + ms).toISOString();
    return { label, spoken, dueAt, problem: rescheduleProblem(job, dueAt, now, format) };
  });
}

const CANCEL_REASONS: Partial<Record<HistoryReason, string>> = {
  turn_started: "turn started",
  new_message: "a newer message",
  turn_finished: "turn finished",
  agent_missing: "agent not found",
  archived: "agent archived",
  provider_changed: "provider changed",
  model_changed: "model changed",
  agent_busy: "agent was busy",
  permission: "waiting for permission",
  account_changed: "account changed",
  api_route: "API billing route",
  provider_off: "provider turned off",
  background_off: "background agents turned off",
  unsupported_cli: "provider not supported",
  overload_off: "overload retry turned off",
  subagent: "subagent managed by parent",
};

/** One line for how a reservation ended, e.g. "Canceled · a newer message", naming Resume now when it started it. */
export function historyLabel(entry: Pick<HistoryEntry, "outcome" | "reason" | "trigger" | "kind">): string {
  const label = outcomeLabel(entry);
  return entry.trigger === "manual" ? `${label} · Resume now` : label;
}

export type OutcomeTone = "success" | "warning" | "danger" | "neutral";

/** A result split for display: a short headline with its tone, and the why, when there is one. */
export function historyOutcome(entry: Pick<HistoryEntry, "outcome" | "reason" | "trigger" | "kind">): { title: string; detail: string | null; tone: OutcomeTone } {
  const [title = "", ...rest] = outcomeLabel(entry).split(" · ");
  const detail = [...rest, entry.trigger === "manual" ? "Resume now" : null].filter(Boolean).join(" · ") || null;
  const tone: OutcomeTone = entry.outcome === "continued" ? "success"
    : entry.outcome === "send_failed" || entry.outcome === "gave_up" ? "danger"
      : entry.outcome === "interrupted" ? "warning" : "neutral";
  return { title, detail, tone };
}

function outcomeLabel(entry: Pick<HistoryEntry, "outcome" | "reason" | "kind">): string {
  switch (entry.outcome) {
    case "continued":
      return entry.kind === "overload" ? "Continued · after overload" : "Continued";
    case "send_failed":
      return "Couldn’t send the continue";
    case "skipped":
      return "Skipped · turned off";
    case "interrupted":
      return "Dropped · interrupted by a restart";
    case "gave_up":
      if (entry.reason === "overload_retries") return "Gave up · overload retries exhausted";
      // The bound counts limit and overload stops alike, so the label names neither.
      if (entry.reason === "attempts") return "Gave up · automatic continue limit reached";
      if (entry.reason === "retries") return "Gave up · usage retries exhausted";
      return "Gave up";
    case "canceled": {
      const why = entry.reason && CANCEL_REASONS[entry.reason];
      return why ? `Canceled · ${why}` : "Canceled";
    }
  }
}

/** When Resume now got no result at all: the daemon may still have finished, and sent. */
export const RESUME_NOW_UNFINISHED = "Resume now didn’t finish. Refresh to see whether the continue was sent.";

export interface ResumeNowToast {
  message: string;
  /**
   * A block or a removed reservation warns, a result the user already has or a stale screen
   * informs, and only a send that failed or settings that could not be read are errors.
   */
  tone: "success" | "info" | "warning" | "error";
}

const UNVERIFIED: Record<Waiting, string> = {
  auth: "Couldn’t verify the account. Check the OMP login.",
  usage: "Couldn’t verify usage. Try again shortly.",
};

/** The toast after Resume now. */
export function resumeNowToast(result: ResumeNowResult, now: number, format: TimeFormat): ResumeNowToast {
  switch (result.result) {
    case "sent":
      return { tone: "success", message: "Continue sent" };
    case "used_up": {
      const until = result.until && [shortDay(result.until, now), formatClock(result.until, format)].filter(Boolean).join(" ");
      return { tone: "warning", message: until ? `Usage is still used up until ${until}` : "Usage is still used up" };
    }
    case "unverified":
      return { tone: "warning", message: UNVERIFIED[result.waiting] };
    case "canceled":
      return { tone: "warning", message: outcomeLabel({ outcome: "canceled", reason: result.reason }) };
    case "send_failed":
      return { tone: "error", message: outcomeLabel({ outcome: "send_failed" }) };
    case "busy":
      return { tone: "info", message: "The agent is still working. Try again when it stops." };
    case "sending":
      return { tone: "info", message: SENDING };
    case "changed":
      return { tone: "info", message: SCHEDULE_CHANGED };
    case "unavailable":
      return { tone: "error", message: "Auto Resume settings couldn’t be read." };
  }
}

const SUMMARY_WORDS: Array<[HistoryOutcome, string]> = [
  ["continued", "continued"],
  ["canceled", "canceled"],
  ["skipped", "skipped"],
  ["gave_up", "gave up"],
  ["send_failed", "failed"],
  ["interrupted", "dropped"],
];

/** Counts for the collapsed header, e.g. "2 continued · 1 canceled". */
export function historySummary(entries: ReadonlyArray<Pick<HistoryEntry, "outcome">>): string {
  return SUMMARY_WORDS.map(([outcome, word]) => {
    const count = entries.filter((entry) => entry.outcome === outcome).length;
    return count ? `${count} ${word}` : null;
  })
    .filter(Boolean)
    .join(" · ");
}

/** The date under every result's time, e.g. "Oct 22", since the list spans two days. */
export function historyDateLabel(iso: string): string {
  return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

/** The one bulk button: turns everything off while anything not already sending is on. */
export function bulkAction(jobs: readonly ScheduledJob[]): { enabled: boolean; label: string; shortLabel: string } {
  const anyOn = jobs.some((job) => job.enabled && !job.sending);
  return anyOn
    ? { enabled: false, label: "Turn all off", shortLabel: "All off" }
    : { enabled: true, label: "Turn all on", shortLabel: "All on" };
}

/** What Settings stores for the typed prompt: null, the built-in one, when it is empty or the same text. */
export function promptToSave(text: string): string | null {
  const trimmed = text.trim();
  return trimmed && trimmed !== DEFAULT_CONTINUE_PROMPT ? trimmed : null;
}

/** "120 characters left" once a text is within a tenth of its limit; null before that. */
export function charactersLeft(length: number, max: number): string | null {
  const left = max - length;
  if (left >= max / 10) return null;
  return `${left} ${left === 1 ? "character" : "characters"} left`;
}

/** A note on one line, cut to `maxChars` with an ellipsis, for the composer and the list. */
export function notePreview(note: string, maxChars: number): string {
  const line = note.replace(/\s+/g, " ").trim();
  return line.length > maxChars ? `${line.slice(0, maxChars - 1).trimEnd()}…` : line;
}

/**
 * Why a note was not saved; the editor stays open with the text until the list closes it. A note
 * follows its reservation wherever it moves, so a refusal is never solved by saving again.
 */
export function noteRefusal(reason: Extract<SetNoteResult, { changed: false }>["reason"]): string {
  return reason === "sending"
    ? "This reservation is being sent, so its extra instructions can’t change."
    : "This reservation already ran, was canceled or was replaced, so these extra instructions can’t be saved.";
}
