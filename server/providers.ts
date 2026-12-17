import type { PaseoApi } from "./paseo-types";
import type { DaemonConfig } from "./usage";
import type { DiscoveredProvider } from "../shared/rpc";
import { throwIfConnectionClosed } from "./connection";

type ProvidersApi = Pick<PaseoApi, "config" | "providers">;

/** `"omp"` when a provider runs Oh My Pi, following `extends` to the built-in it starts from; null for any other provider. */
export function cliFor(config: DaemonConfig, provider: string): "omp" | null {
  const visited = new Set<string>();
  let id = provider;
  for (;;) {
    if (visited.has(id)) return null;
    visited.add(id);
    const parent = (config.providers[id] as { extends?: string } | undefined)?.extends;
    if (!parent) return id === "omp" ? "omp" : null;
    id = parent;
  }
}

/** Each provider's current name in Paseo, from its provider snapshot alone: no account or usage probe. */
export async function providerLabels(api: Pick<PaseoApi, "providers">): Promise<Map<string, string>> {
  let entries: Array<{ provider: string; label?: string | null }>;
  try {
    ({ entries } = await api.providers.snapshot());
  } catch (error) {
    // A snapshot this daemon cannot give falls back to built-in names; a closed connection
    // would misname every row, so the caller's read stops.
    throwIfConnectionClosed(error);
    entries = [];
  }
  return new Map(entries.flatMap((entry) => {
    const label = entry.label?.trim();
    return label ? [[entry.provider, label] as const] : [];
  }));
}

/** Every provider the daemon knows that runs Oh My Pi. */
export async function discoverProviders(api: ProvidersApi): Promise<DiscoveredProvider[]> {
  const [{ entries }, { config }] = await Promise.all([api.providers.snapshot(), api.config.get()]);
  return entries.filter((entry) => cliFor(config, entry.provider)).map((entry) => ({
    id: entry.provider,
    label: entry.label ?? entry.provider,
    paseoEnabled: entry.enabled !== false,
  }));
}
