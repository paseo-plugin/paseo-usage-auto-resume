import assert from "node:assert/strict";
import { test } from "node:test";
import type { PaseoApi } from "./paseo-types";
import { cliFor } from "./providers";
import { DEFAULT_PROVIDER_SETTINGS, DEFAULT_RESUME_SETTINGS, isProviderOn, PROMPT_MAX_CHARS, providerSettings, ProviderSettingsSchema, ResumeSettingsSchema } from "../shared/settings";

type DaemonConfig = Awaited<ReturnType<PaseoApi["config"]["get"]>>["config"];

const migrate = (values: unknown, fromVersion: number) => providerSettings.migrate!(values, fromVersion);

test("every provider is on until it is turned off", () => {
  for (const id of ["omp", "omp-reserve", "omp-work"]) {
    assert.equal(isProviderOn(id, DEFAULT_PROVIDER_SETTINGS), true);
  }
  const settings = ProviderSettingsSchema.parse({ disabledProviders: ["omp-reserve"] });
  assert.equal(isProviderOn("omp-reserve", settings), false);
  assert.equal(isProviderOn("omp", settings), true);
});

test("background agents stay off by default, including in files saved before the switch", () => {
  assert.equal(DEFAULT_PROVIDER_SETTINGS.resumeBackground, false);
  // A version 2 file written before the switch lacks the key and reads with the default.
  assert.deepEqual(ProviderSettingsSchema.parse({ disabledProviders: ["omp"] }), { disabledProviders: ["omp"], resumeBackground: false, autoUseReset: false, timeFormat: "auto" });
  assert.equal(providerSettings.version, 2, "a stored version 2 file without the key needs no migration");
  assert.equal(ProviderSettingsSchema.safeParse({ disabledProviders: [], resumeBackground: "yes" }).success, false);
});

test("the time format is auto until chosen, and only a known one can be stored", () => {
  assert.equal(DEFAULT_PROVIDER_SETTINGS.timeFormat, "auto");
  for (const timeFormat of ["auto", "12h", "24h"]) assert.equal(ProviderSettingsSchema.parse({ timeFormat }).timeFormat, timeFormat);
  for (const timeFormat of ["", "12", "24H", 12, null]) assert.equal(ProviderSettingsSchema.safeParse({ timeFormat }).success, false);
});

test("a file saved with fields this version no longer reads still loads", () => {
  assert.deepEqual(
    ProviderSettingsSchema.parse({ disabledProviders: ["omp-reserve"], resumeBackground: true, legacyOnly: "x" }),
    { disabledProviders: ["omp-reserve"], resumeBackground: true, autoUseReset: false, timeFormat: "auto" },
  );
});

test("a damaged provider list cannot be stored", () => {
  for (const disabledProviders of [null, "omp", [""], [1], [null]]) {
    assert.equal(ProviderSettingsSchema.safeParse({ disabledProviders }).success, false);
  }
});

test("a host upgrading from one ID per CLI starts with every provider on", async () => {
  const selections = [
    {},
    { claudeProvider: "claude-main", codexProvider: "codex" },
    { claudeProvider: "claude-main", codexProvider: "codex-work", antigravityProvider: "antigravity-fast" },
  ];
  for (const values of selections) {
    assert.deepEqual(ProviderSettingsSchema.parse(await migrate(values, 1)), DEFAULT_PROVIDER_SETTINGS);
  }
});

test("a damaged version 1 file or an unknown version stays unreadable", async () => {
  for (const values of [null, "claude", { claudeProvider: "Claude" }, { claudeProvider: "codex" }, { codexProvider: 3 }]) {
    await assert.rejects(async () => migrate(values, 1));
  }
  await assert.rejects(async () => migrate({}, 0));
});

test("the continue prompt is the built-in one until the user saves their own", () => {
  assert.deepEqual(DEFAULT_RESUME_SETTINGS, { continuePrompt: null, overloadRetry: false });
  assert.deepEqual(ResumeSettingsSchema.parse({ continuePrompt: null, overloadRetry: false }), { continuePrompt: null, overloadRetry: false });
});

test("a saved prompt is trimmed, and a blank or overlong one cannot be stored", () => {
  assert.deepEqual(ResumeSettingsSchema.parse({ continuePrompt: "  Keep going.\n" }), { continuePrompt: "Keep going.", overloadRetry: false });
  assert.equal(ResumeSettingsSchema.parse({ continuePrompt: "x".repeat(PROMPT_MAX_CHARS) }).continuePrompt?.length, PROMPT_MAX_CHARS);
  for (const continuePrompt of ["", "   \n ", "x".repeat(PROMPT_MAX_CHARS + 1), 3]) {
    assert.equal(ResumeSettingsSchema.safeParse({ continuePrompt }).success, false);
  }
});

test("a provider runs Oh My Pi when following extends reaches omp; any other provider is unsupported", () => {
  const config = {
    providers: {
      "omp-reserve": { extends: "omp" },
      "omp-deep": { extends: "omp-reserve" },
      "claude-main": { extends: "claude" },
      "codex-reserve": { extends: "codex" },
      loop: { extends: "loop-back" },
      "loop-back": { extends: "loop" },
    },
  } as unknown as DaemonConfig;
  for (const id of ["omp", "omp-reserve", "omp-deep"]) assert.equal(cliFor(config, id), "omp", id);
  for (const id of ["claude", "claude-main", "codex", "codex-reserve", "antigravity", "opencode", "pi", "copilot", "loop", "unknown"]) {
    assert.equal(cliFor(config, id), null, id);
  }
});


test("legacy resume settings leave Labs off, and only a boolean can enable it", () => {
  assert.equal(ResumeSettingsSchema.parse({ continuePrompt: null }).overloadRetry, false);
  assert.equal(ResumeSettingsSchema.parse({ overloadRetry: true }).overloadRetry, true);
  assert.equal(ResumeSettingsSchema.safeParse({ overloadRetry: "true" }).success, false);
});
