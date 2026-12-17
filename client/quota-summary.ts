import type { QuotaRow } from "../shared/insights";
import { accountTag, resetClause, shortenEmail, upstreamName, usageWindowLabel, usageWindowShort, type TimeFormat } from "./format";
import { usageTone } from "./tokens";

type Window = QuotaRow["windows"][number];
type Summary = Pick<QuotaRow, "provider" | "account" | "email" | "status" | "windows">;

export type PillTone = "success" | "warning" | "danger";

/** The tooltip names this many accounts, then counts the rest. */
export const TOOLTIP_ACCOUNTS = 2;
const TOOLTIP_EMAIL_MAX = 40;

const percentOf = (window: Window) => Math.floor(Math.max(0, Math.min(100, window.usedPct)));

/** The upstream a group of accounts shares, or "Usage" when they span several. */
function groupName(rows: readonly Summary[]): string {
  const names = new Set(rows.map((row) => upstreamName(row.provider)));
  return names.size === 1 ? [...names][0]! : "Usage";
}

/**
 * The pill: `Claude · 5h 38%`, `Claude · Limit reached`, or `Claude · 1/2 ready` for several accounts,
 * with the tone its icon takes. Null while there is nothing to report.
 */
export function quotaPill(accounts: readonly Summary[]): { label: string; tone: PillTone } | null {
  const first = accounts[0];
  if (!first) return null;
  const name = groupName(accounts);
  if (accounts.length > 1) {
    const ready = accounts.filter((row) => row.status === "ready").length;
    return {
      label: `${name} · ${ready}/${accounts.length} ready`,
      tone: ready === 0 ? "danger" : ready < accounts.length ? "warning" : "success",
    };
  }
  if (first.status === "limited") return { label: `${name} · Limit reached`, tone: "danger" };
  const peak = first.windows.reduce<Window | undefined>((top, window) => (!top || top.usedPct < window.usedPct ? window : top), undefined);
  if (!peak) return null;
  const tone = usageTone(peak.usedPct);
  return { label: `${name} · ${usageWindowShort(peak.id)} ${percentOf(peak)}%`, tone: tone === "accent" ? "success" : tone };
}

function block(row: Summary, labelled: boolean, now: number, format: TimeFormat): string {
  const email = row.email?.trim();
  const who = email ? shortenEmail(email, TOOLTIP_EMAIL_MAX) : labelled ? accountTag(row.account) : null;
  const lines = [who ? `${upstreamName(row.provider)} · ${who}` : upstreamName(row.provider)];
  if (row.status === "limited") lines.push("Limit reached");
  for (const window of row.windows) {
    const reset = resetClause(window.resetAt, now, format);
    lines.push(`${usageWindowLabel(window.id)} ${percentOf(window)}% used${reset ? ` · ${reset}` : ""}`);
  }
  if (!row.windows.length && row.status !== "limited") lines.push("Usage unknown");
  return lines.join("\n");
}

/**
 * The pill's tooltip and spoken label, one short line per fact:
 * `Claude · you@mail.com`, then `5-hour 38% used · resets 4:40 PM (in 1h 28m)`.
 * Each line stands alone, so it still reads if a host folds the line breaks.
 * Accounts without an email are told apart by their tag only when there are several.
 */
export function quotaTooltip(accounts: readonly Summary[], now: number, format: TimeFormat): string {
  const blocks = accounts.slice(0, TOOLTIP_ACCOUNTS).map((row) => block(row, accounts.length > 1, now, format));
  const more = accounts.length - TOOLTIP_ACCOUNTS;
  if (more > 0) blocks.push(`+${more} more account${more === 1 ? "" : "s"}`);
  return blocks.join("\n\n");
}
