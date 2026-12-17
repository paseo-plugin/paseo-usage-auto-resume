import { z } from "zod";

export const OMP_UPSTREAMS = ["openai-codex", "anthropic", "opencode-go"] as const;
const clock = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);

/** UTC on both client and host: a connected phone need not share the daemon's time zone. */
export const TimingSchema = z.object({
  graceMinutes: z.number().int().min(0).max(60).optional(),
  snoozeUntil: z.iso.datetime().optional(),
  quietHours: z.object({ start: clock, end: clock }).refine(({ start, end }) => start !== end).optional(),
});
export type Timing = z.infer<typeof TimingSchema>;

export const SchedulePolicySchema = TimingSchema.extend({
  disabledOmpUpstreams: z.array(z.enum(OMP_UPSTREAMS)).optional(),
  maxAttempts: z.number().int().min(1).max(24).optional(),
  retryMinutes: z.array(z.number().int().min(1).max(1440)).min(1).max(24).optional(),
});
export type SchedulePolicy = z.infer<typeof SchedulePolicySchema>;

const minutes = (clock: string) => Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3));

/** First allowed instant, inclusive at quiet start and exclusive at quiet end. */
export function allowedAt(time: number, policy?: Timing): number {
  const at = policy?.snoozeUntil ? Math.max(time, Date.parse(policy.snoozeUntil)) : time;
  if (!policy?.quietHours) return at;
  const start = minutes(policy.quietHours.start);
  const end = minutes(policy.quietHours.end);
  const today = Math.floor(at / 86_400_000) * 86_400_000;
  const minute = (at - today) / 60_000;
  const quiet = start < end ? minute >= start && minute < end : minute >= start || minute < end;
  return quiet ? today + (end + (minute >= end ? 1440 : 0)) * 60_000 : at;
}
