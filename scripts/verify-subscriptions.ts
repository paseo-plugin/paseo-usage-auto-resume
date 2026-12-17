/**
 * Opt-in, read-only check of this host's Oh My Pi providers: runs `omp usage --json` for each
 * provider that runs Oh My Pi and prints the verdict the plugin would reach. Never sends a model prompt.
 *
 *   npx tsx scripts/verify-subscriptions.ts --live [--provider=omp] [--model=openai-codex/gpt-6.2-sol]
 */
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { cliFor } from "../server/providers";
import type { PaseoAgent, PaseoApi } from "../server/paseo-types";
import { createSubscriptionReader } from "../server/subscription";

async function main() {
  if (!process.argv.includes("--live")) {
    throw new Error("Pass --live to run `omp usage --json` and report the usage the plugin would see.");
  }
  const configFile = join(process.env.PASEO_HOME || join(homedir(), ".paseo"), "config.json");
  const saved = JSON.parse(await readFile(configFile, "utf8"));
  const providers = saved.agents?.providers ?? saved.providers ?? {};
  const api = { config: { get: async () => ({ config: { providers } }) } } as unknown as Pick<PaseoApi, "config">;
  const option = (name: string) => process.argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
  const selected = option("provider");
  const model = option("model");
  const read = createSubscriptionReader();
  const results: unknown[] = [];
  for (const provider of [...new Set(["omp", ...Object.keys(providers)])]) {
    if (selected && provider !== selected) continue;
    if (!cliFor((await api.config.get()).config, provider)) continue;
    const agent = { id: "read-only-verification", provider, cwd: process.cwd(), model: model ?? null, runtimeInfo: null } as unknown as PaseoAgent;
    const check = await read(api, agent, new Date());
    results.push({ provider, model: model ?? null, auth: check.auth, status: check.status, bound: !!check.identity, windows: check.windows ?? [] });
  }
  console.log(JSON.stringify(results, null, 2));
  if (results.some((entry) => (entry as { auth: string }).auth === "unknown")) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
