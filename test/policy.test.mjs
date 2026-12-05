import { test } from "node:test";
import assert from "node:assert/strict";
import { Policy, wilsonUpper, DEFAULTS } from "../src/policy.js";
import { autoAdvanceThreshold } from "../src/costs.js";

test("wilsonUpper is bounded in [0,1] and never runs away", () => {
  for (const [s, n] of [[0, 0], [0, 1], [1, 1], [0, 10000], [10000, 10000], [5, 7]]) {
    const u = wilsonUpper(s, n);
    assert.ok(u >= 0 && u <= 1, `${s}/${n} -> ${u}`);
    assert.ok(Number.isFinite(u));
  }
});

test("no evidence means maximum pessimism", () => {
  assert.equal(wilsonUpper(0, 0), 1);
});

test("an unseen bucket is routed to a human", () => {
  const p = new Policy();
  assert.equal(p.decide("never|seen|before"), "human");
});

test("minEvidence is respected: a thin clean bucket does NOT go auto", () => {
  const p = new Policy({ minEvidence: 40 });
  for (let i = 0; i < 39; i++) p.observe("b", false); // 39 straight rubber stamps
  assert.equal(p.candidateTable().get("b"), "human", "39 < minEvidence 40");
  p.observe("b", false);
  assert.equal(p.candidateTable().get("b"), "auto", "40 clean observations is enough");
});

test("a bucket above the cost threshold stays with a human however much evidence", () => {
  const p = new Policy({ k: 10 });
  for (let i = 0; i < 1000; i++) p.observe("risky", i % 4 === 0); // 25% substantive
  assert.ok(0.25 > autoAdvanceThreshold(10));
  assert.equal(p.candidateTable().get("risky"), "human");
});

test("the guard refuses a LOOSENING that is not clearly better", () => {
  const p = new Policy();
  for (let i = 0; i < 100; i++) p.observe("b", false);
  const first = p.maybePromote(100);
  assert.ok(first, "a genuinely better policy is promoted");
  const second = p.maybePromote(101); // nothing has changed since
  assert.equal(second, null, "an identical successor changes nothing");

  // a loosening that does not pay for itself is counted as refused.
  // The absolute floor is what makes this bite from a cold start: a relative
  // margin alone is 5% of zero, which anything clears.
  const q = new Policy({ promoteMinGain: 10_000 });
  for (let i = 0; i < 100; i++) q.observe("c", false);
  const before = q.rejectedPromotions;
  assert.equal(q.maybePromote(1), null, "an impossible margin blocks the loosening");
  assert.equal(q.rejectedPromotions, before + 1);
  assert.equal(q.table.get("c") ?? "human", "human");
});

test("promotion records a usable before/after diff", () => {
  const p = new Policy();
  for (let i = 0; i < 100; i++) p.observe("b", false);
  const e = p.maybePromote(100);
  assert.deepEqual(e.changes, [{ bucket: "b", from: "human", to: "auto" }]);
  assert.equal(p.version, 2);
});

test("defaults are the ones documented", () => {
  assert.equal(DEFAULTS.minEvidence, 40);
  assert.equal(DEFAULTS.z, 1.96);
});
