import { SchedulePolicySchema, type SchedulePolicy } from "../shared/policy";
import { GRACE_MS, MAX_ATTEMPTS, RETRY_DELAYS_MS } from "../shared/schedule";

export type PolicyFields = Record<"snooze" | "start" | "end" | "grace" | "attempts" | "delays", string>;

export function policyFields(policy?: SchedulePolicy): PolicyFields {
  return {
    snooze: policy?.snoozeUntil?.slice(0, 16).replace("T", " ") ?? "",
    start: policy?.quietHours?.start ?? "",
    end: policy?.quietHours?.end ?? "",
    grace: String(policy?.graceMinutes ?? GRACE_MS / 60_000),
    attempts: String(policy?.maxAttempts ?? MAX_ATTEMPTS),
    delays: (policy?.retryMinutes ?? RETRY_DELAYS_MS.map((delay) => delay / 60_000)).join(", "),
  };
}

const errors: Record<string, string> = {
  snoozeUntil: "Enter a valid UTC date and time, like 2027-01-15 17:30, or clear the field.",
  quietHours: "Set two different times in HH:mm format, or clear both times.",
  graceMinutes: "Use a whole number from 0 to 60 for the reset delay.",
  maxAttempts: "Set the continue limit between 1 and 24.",
  retryMinutes: "Enter 1 to 24 delays, each 1–1440 minutes, separated by commas.",
};

export function policyToSave(fields: PolicyFields, current?: SchedulePolicy): SchedulePolicy | string {
  const snooze = fields.snooze.trim();
  const start = fields.start.trim(), end = fields.end.trim();
  const integer = (text: string) => /^\d+$/.test(text.trim()) ? Number(text) : NaN;
  const result = SchedulePolicySchema.safeParse({
    ...current,
    snoozeUntil: snooze ? `${snooze.replace(" ", "T")}:00.000Z` : undefined,
    quietHours: start || end ? { start, end } : undefined,
    graceMinutes: integer(fields.grace),
    maxAttempts: integer(fields.attempts),
    retryMinutes: fields.delays.split(",").map(integer),
  });
  return result.success ? result.data : errors[String(result.error.issues[0]?.path[0])] ?? "Check the schedule settings.";
}
