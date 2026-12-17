import assert from "node:assert/strict";
import { test } from "node:test";
import { policyFields, policyToSave } from "./policy";
import { allowedAt } from "../shared/policy";

test("saving a UTC pause keeps the provider switches and rejects partial or malformed settings", () => {
  const draft = { ...policyFields(), snooze: "2027-02-28 23:45", start: "22:00", end: "06:00", delays: "3, 10", grace: "0" };
  const policy = policyToSave(draft, { disabledOmpUpstreams: ["anthropic"] });
  assert.ok(typeof policy !== "string");
  assert.deepEqual(policy.disabledOmpUpstreams, ["anthropic"]);
  assert.deepEqual(policyFields(policy), draft);
  assert.equal(allowedAt(Date.parse("2027-02-27T09:00:00Z"), policy), Date.parse("2027-03-01T06:00:00Z"));
  for (const invalid of [{ snooze: "2027-02-29 12:00" }, { end: "" }, { start: "06:00" }, { end: "24:00" }, { attempts: "25" }, { attempts: "0" }, { grace: "" }, { delays: "2,,5" }, { delays: "0" }, { delays: "1.5" }]) {
    assert.equal(typeof policyToSave({ ...draft, ...invalid }), "string", JSON.stringify(invalid));
  }
});

test("overnight quiet hours hold both sides of midnight, not the precise ending minute", () => {
  const policy = { quietHours: { start: "21:30", end: "04:15" } };
  const end = Date.parse("2027-03-01T04:15:00Z");
  const start = Date.parse("2027-02-28T21:30:00Z");
  assert.equal(allowedAt(start - 1, policy), start - 1);
  assert.equal(allowedAt(start, policy), end);
  assert.equal(allowedAt(end - 1, policy), end);
  assert.equal(allowedAt(end, policy), end);
});
