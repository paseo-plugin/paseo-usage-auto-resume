import type { PluginSessionOpenRequest } from "@getpaseo/plugin/server";
import type { PaseoAgent, PaseoApi } from "./paseo-types";
import { providerLaunch } from "./usage";
import { runCli } from "./cli-launch";
import { createOmpUsageReader } from "./omp-usage";
import type { QuotaWindow } from "./quota";
import { throwIfConnectionClosed } from "./connection";

/** Upstream credentials: the probe sees only that one is present, never its value. */
const AUTH_ENV = [
  "OPENAI_API_KEY", "OPENAI_BASE_URL",
  "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL",
  "GEMINI_API_KEY", "OPENROUTER_API_KEY",
] as const;
const SAFE_ENV = ["HOME", "USERPROFILE", "USER", "PATH", "XDG_CONFIG_HOME", "XDG_DATA_HOME"];
/** Stands in for a credential whose value is unavailable; it cannot authenticate. */
const PLACEHOLDER = "<present>";

/** Non-secret launch paths and credential-presence flags survive a restart; never a credential value. */
export interface LaunchContext {
  env: Record<string, string>;
  authEnv: Record<string, boolean>;
}
export interface SubscriptionCheck {
  /** Upstream resolved from a bare OMP selector, when known. */
  upstream?: string;
  auth: "subscription" | "api" | "unknown";
  status: "ready" | "limited" | "unknown";
  /** Account and model scope, hashed; independent of rotating access tokens. */
  identity?: string;
  windows?: QuotaWindow[];
}
export type SubscriptionReader = (
  api: Pick<PaseoApi, "config">, agent: PaseoAgent, at: Date, launch?: LaunchContext, mode?: "identity" | "usage",
) => Promise<SubscriptionCheck>;

const string = (value: unknown): string | undefined => typeof value === "string" && value ? value : undefined;

export const subscriptionModel = (agent: PaseoAgent): string | undefined =>
  string(agent.runtimeInfo?.model) ?? string(agent.model);

export const unknownCheck = (): SubscriptionCheck => ({ auth: "unknown", status: "unknown" });

export function captureLaunch(request: Pick<PluginSessionOpenRequest, "env">): LaunchContext {
  return {
    env: Object.fromEntries(SAFE_ENV.flatMap((key) => request.env[key] === undefined ? [] : [[key, request.env[key]!]])),
    authEnv: Object.fromEntries(AUTH_ENV.flatMap((key) => request.env[key] === undefined ? [] : [[key, !!request.env[key]]])),
  };
}

/** Credential flags become placeholders that cannot authenticate; launch paths restore the session's own environment. */
function applyLaunch(base: NodeJS.ProcessEnv, launch: LaunchContext | undefined): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...base, ...launch?.env };
  for (const [key, present] of Object.entries(launch?.authEnv ?? {})) env[key] = present ? PLACEHOLDER : "";
  return env;
}

/**
 * Reads an agent's upstream usage with Oh My Pi's own `omp usage --json`, which uses the
 * credentials Oh My Pi already holds; no model turn is requested and no credential value is read.
 */
export function createSubscriptionReader(deps: { run?: typeof runCli } = {}): SubscriptionReader {
  const readOmpUsage = createOmpUsageReader({ run: deps.run ?? runCli });
  return async (api, agent, _at, launch, mode = "usage") => {
    try {
      const { config } = await api.config.get();
      const runtime = providerLaunch(config, agent.provider);
      // A missed session-open hook (a session opened before this plugin loaded) leaves the daemon
      // and provider environment; only values other session-open hooks add are unseen.
      const env = applyLaunch({ ...process.env, ...runtime.env }, launch);
      for (const key of Object.keys(env)) if (key.startsWith("RUNTIME_PROXY_")) delete env[key];
      // A configured launcher with its own arguments is never probed.
      const command = runtime.command ?? ["omp"];
      if (command.length !== 1) return unknownCheck();
      return await readOmpUsage(command[0]!, { cwd: agent.cwd, env }, subscriptionModel(agent), mode);
    } catch (error) {
      // A closed daemon connection is not an unreadable account: the caller stops instead.
      throwIfConnectionClosed(error);
      return unknownCheck();
    }
  };
}
