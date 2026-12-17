import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_PROVIDER_SETTINGS, isProviderOn, switchProvider, type ProviderSettings } from "./settings";

// A settings save replaces the whole stored document, so a provider switch must carry every other value.
test("turning a provider off or on keeps the background switch and the other providers", () => {
  const before: ProviderSettings = { disabledProviders: ["omp"], resumeBackground: true, autoUseReset: false, timeFormat: "auto" };
  const off = switchProvider(before, "omp-reserve", false);
  assert.deepEqual(off, { disabledProviders: ["omp", "omp-reserve"], resumeBackground: true, autoUseReset: false, timeFormat: "auto" });
  assert.equal(isProviderOn("omp-reserve", off), false);
  const on = switchProvider(off, "omp-reserve", true);
  assert.deepEqual(on, { disabledProviders: ["omp"], resumeBackground: true, autoUseReset: false, timeFormat: "auto" });
  assert.deepEqual(before, { disabledProviders: ["omp"], resumeBackground: true, autoUseReset: false, timeFormat: "auto" }, "the input is not changed");
});

test("switching a provider to the state it already has changes nothing", () => {
  const values: ProviderSettings = { ...DEFAULT_PROVIDER_SETTINGS, disabledProviders: ["omp"] };
  assert.deepEqual(switchProvider(values, "omp", false), values);
  assert.deepEqual(switchProvider(values, "omp-reserve", true), values);
});
