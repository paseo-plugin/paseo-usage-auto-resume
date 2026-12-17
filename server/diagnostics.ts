import { cliFor } from "./providers";
import type { ResumerApi } from "./resumer";
import { createSubscriptionReader, subscriptionModel } from "./subscription";
import { isSubagent } from "./subagent";

/** Probe one real session per configured route; never invent a model. */
export async function diagnose(api: ResumerApi, read = createSubscriptionReader()) {
  const [{ config }, { entries }] = await Promise.all([
    api.config.get(), api.agents.list({ sort: [{ key: "updated_at", direction: "desc" }], page: { limit: 200 } }),
  ]);
  const seen = new Set<string>();
  const rows = [];
  for (const { agent } of entries) {
    if (agent.archivedAt || isSubagent(agent)) continue;
    if (cliFor(config, agent.provider) !== "omp") continue;
    const model = subscriptionModel(agent);
    const key = JSON.stringify([agent.provider, model?.split("/")[0]]);
    if (seen.has(key)) continue;
    seen.add(key);
    const check = await read(api, agent, new Date());
    rows.push({ provider: agent.provider, model, auth: check.auth, bound: !!check.identity,
      status: check.status, windows: check.windows ?? [] });
  }
  return { rows };
}
