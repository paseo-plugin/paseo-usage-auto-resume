import type { PaseoApi } from "./paseo-types";

export type DaemonConfig = Awaited<ReturnType<PaseoApi["config"]["get"]>>["config"];

function providerEnv(config: DaemonConfig, provider: string): Record<string, unknown> {
  let env: Record<string, unknown> = {};
  const visited = new Set<string>();
  let id: string | undefined = provider;
  while (id) {
    if (visited.has(id)) throw new Error("Cyclic provider inheritance");
    visited.add(id);
    const entry = config.providers[id] as { extends?: string; env?: Record<string, unknown> } | undefined;
    // A provider overrides its ancestors, just as its CLI launch does.
    env = { ...entry?.env, ...env };
    id = entry?.extends;
  }
  return env;
}

/** Follow the same provider inheritance as the daemon; command is replaced, env is merged. */
export function providerLaunch(config: DaemonConfig, provider: string): { env: Record<string, string>; command?: string[] } {
  const env = Object.fromEntries(Object.entries(providerEnv(config, provider)).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
  const visited = new Set<string>();
  let id: string | undefined = provider;
  while (id) {
    if (visited.has(id)) throw new Error("Cyclic provider inheritance");
    visited.add(id);
    const entry = config.providers[id] as { extends?: string; command?: string[] } | undefined;
    if (entry?.command) return { env, command: entry.command };
    id = entry?.extends;
  }
  return { env };
}
