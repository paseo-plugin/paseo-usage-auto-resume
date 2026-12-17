import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { ResumeNowResultSchema } from "./rpc";

const windows = z.array(z.object({ id: z.string(), usedPct: z.number(), resetAt: z.string().nullable() }));
const status = z.enum(["ready", "limited", "unknown"]);

export const diagnoseRpc = defineRpc({
  name: "auto-resume.diagnose",
  input: z.object({}),
  output: z.object({ rows: z.array(z.object({
    provider: z.string(), model: z.string().optional(), bound: z.boolean(),
    auth: z.enum(["subscription", "api", "unknown"]), status, windows,
  })) }),
});

const QuotaRowSchema = z.object({
  provider: z.string(), account: z.string(), bound: z.boolean(),
  status, windows,
  saved: z.number().optional(), usable: z.number().optional(), credit: z.string().optional(),
  resetUnavailable: z.boolean().optional(),
  /** The signed-in account's email as OMP reports it, shown to the user instead of the opaque `account` key. */
  email: z.string().optional(),
});
export type QuotaRow = z.infer<typeof QuotaRowSchema>;

export const listQuotaRpc = defineRpc({
  name: "auto-resume.quota",
  input: z.object({ agentId: z.string().optional(), refresh: z.boolean().optional() }),
  output: z.object({ rows: z.array(QuotaRowSchema), error: z.string().optional(), model: z.string().optional() }),
});

export const spendCreditRpc = defineRpc({
  name: "auto-resume.spend-credit",
  input: z.object({ agentId: z.string(), id: z.string(), dueAt: z.string(), credit: z.string().min(1), confirmed: z.literal(true) }),
  output: z.object({ spent: z.boolean(), delivery: ResumeNowResultSchema }),
});
