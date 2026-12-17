import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { OMP_UPSTREAMS } from "./policy";
import { ResumeNowResultSchema } from "./rpc";

// Only explicit OMP subscription routes, never a bare model, alias or a prompt fragment.
const model = z.string().max(256).regex(/^[a-z0-9-]+\/[a-zA-Z0-9][a-zA-Z0-9._:+-]*$/)
  .refine(value => OMP_UPSTREAMS.some(provider => value.startsWith(`${provider}/`)));
export const fallbackModel = (value: string | undefined) => !!value && model.safeParse(value).success;
const agent = z.object({ agentId: z.string().min(1) });
const pin = agent.extend({ id: z.string(), dueAt: z.string(), model });
const ticket = agent.extend({ token: z.string().uuid() });
const route = z.object({ id: z.string(), provider: z.string(), original: model, target: model });
const input = z.discriminatedUnion("action", [
  pin.extend({ action: z.literal("models") }),
  pin.extend({ action: z.literal("prepare"), target: model }),
  ticket.extend({ action: z.literal("resume") }),
  ticket.extend({ action: z.literal("abort") }),
  agent.extend({ action: z.literal("status") }),
  agent.extend({ action: z.literal("back"), route }),
  agent.extend({ action: z.literal("restored"), route }),
]);
const output = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("models"), models: z.array(model) }),
  z.object({ kind: z.literal("prepared"), token: z.string().uuid() }),
  z.object({ kind: z.literal("delivery"), delivery: ResumeNowResultSchema }),
  z.object({ kind: z.literal("status"), route: route.nullable() }),
  z.object({ kind: z.literal("ok") }),
  z.object({ kind: z.literal("refused"), reason: z.enum(["changed", "busy", "source", "target"]) }),
]);

export type FallbackRoute = z.infer<typeof route>;
export type FallbackInput = z.infer<typeof input>;
export type FallbackOutput = z.infer<typeof output>;
export const fallbackRpc = defineRpc({ name: "auto-resume.fallback", input, output });
