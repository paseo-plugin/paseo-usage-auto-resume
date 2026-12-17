import assert from "node:assert/strict";
import { test } from "node:test";
import { createQuotaAlerts } from "./alerts";

test("warnings fire at 90%, independently per account, and rearm only after recovery", () => {
  const alerts = createQuotaAlerts();
  const row = (usedPct: number, account = "a", resetAt: string | null = null) => ({
    provider: "anthropic", account, status: "ready" as const, bound: true,
    windows: [{ id: "weekly", usedPct, resetAt }],
  });
  assert.deepEqual(alerts([row(89.9)]), []);
  assert.equal(alerts([row(90)])[0]?.body, "weekly: 90% used.");
  assert.deepEqual(alerts([row(96, "a", "2026-01-01T10:00:00Z")]), []);
  assert.equal(alerts([row(97, "b")])[0]?.body, "weekly: 97% used.");
  assert.deepEqual(alerts([row(10)]), []);
  assert.equal(alerts([row(94)])[0]?.body, "weekly: 94% used.");
});
