import type { PluginTurnOutcome } from "@getpaseo/plugin/server";
import type { AgentTimelineItem } from "./paseo-types";
import { closingAssistantText } from "./timeline";

/** ChatGPT's capacity failure, as Oh My Pi passes the upstream message through. */
const CHATGPT_CAPACITY = "Selected model is at capacity. Please try a different model.";
/**
 * Anthropic's overload classes as a final `API Error: <detail>`: a 529 status, its give-up after
 * repeated 529s, and an `overloaded_error` body that came without one. A model-specific
 * high-load notice is a request to switch models and is not included.
 */
const ANTHROPIC_OVERLOAD = /^API Error: (?:529\b|Repeated 529 Overloaded errors\b|.*"type":"overloaded_error")/s;
const EXCLUDED = /context[ _-](?:length|window)|(?:prompt|input) is too long|maximum context|too many (?:input )?tokens|insufficient[_ ]quota|credit[_ ]balance|billing|payment|prepaid|prepay|insufficient (?:funds|credits)|authentication|unauthorized|invalid[_ ]api[_ ]key|permission[_ ]denied/i;

/** Only final upstream capacity failures an Oh My Pi turn reports: its error, or the closing notice it leaves. */
export function detectOverloadStop(outcome: PluginTurnOutcome, timeline: readonly AgentTimelineItem[]): boolean {
  if (outcome.kind === "canceled") return false;
  const failed = outcome.kind === "failed";
  const code = failed ? outcome.error.code ?? "" : "";
  const text = failed ? outcome.error.message.trim() : closingAssistantText(timeline).trim();
  if ((!text && !code) || EXCLUDED.test(`${code} ${text}`)) return false;
  if (failed && (code === "overloaded_error" || text === CHATGPT_CAPACITY)) return true;
  return text.length <= 300 && ANTHROPIC_OVERLOAD.test(text);
}
