import test from "node:test";
import assert from "node:assert/strict";

import {
  loadPolicy, savePolicy, recordOutcome, explainDecision, policyReport, resetPolicy, STATE_KEY,
} from "../src/gate.js";
import { makeStream } from "../src/stream.js";
import { runPrequential } from "../src/evaluate.js";

/** Forge's kvs is two async methods. So is this. */
function fakeStore(initial = {}) {
  const m = new Map(Object.entries(initial));
  return {
    m,
    get: async (k) => structuredClone(m.get(k)),
    set: async (k, v) => { m.set(k, structuredClone(v)); },
  };
}

/* ---------------------------------------------------------- the money path */
/**
 * §6.4. The money path for an approval gate is the decision itself. Everything
 * else in this app is reporting; this is the part that decides whether a
 * request a person should have seen goes out unseen.
 */

test("MONEY PATH: a brand new install sends everything to a human", async () => {
  const store = fakeStore();
  const policy = await loadPolicy(store);
  for (const req of makeStream({ n: 300 })) {
    assert.equal(explainDecision(policy, req).decision, "human");
  }
});

test("MONEY PATH: a class with no evidence is never auto-advanced, at any K", async () => {
  for (const k of [2, 5, 10, 25]) {
    const store = fakeStore();
    await resetPolicy(store, { k });
    const policy = await loadPolicy(store);
    const d = explainDecision(policy, { type: "expense", amount: 1, vendorKnown: true });
    assert.equal(d.decision, "human", `K=${k} auto-advanced a class it has never seen`);
    assert.equal(d.evidence.n, 0);
  }
});

test("MONEY PATH: the stated reason matches the decision that was made", async () => {
  const store = fakeStore();
  await savePolicy(store, runPrequential(makeStream({ n: 6000, driftAt: 6000 }), {}).policy);
  const policy = await loadPolicy(store);

  let checkedAuto = 0;
  let checkedHuman = 0;
  for (const req of makeStream({ n: 1500, seed: 999 })) {
    const d = explainDecision(policy, req);
    if (d.decision === "auto") {
      checkedAuto += 1;
      // An auto-advance is only ever justified by evidence under the line.
      assert.ok(
        d.evidence.wilsonUpper < d.evidence.threshold,
        `auto-advanced ${d.bucket} with worst case ${d.evidence.wilsonUpper} >= ${d.evidence.threshold}`
      );
      assert.ok(d.reason.includes("under the"), `auto reason must say why: "${d.reason}"`);
    } else {
      checkedHuman += 1;
      assert.ok(!d.reason.includes("under the"), `human reason must not read as an approval: "${d.reason}"`);
    }
  }
  assert.ok(checkedAuto > 0 && checkedHuman > 0, "fixture must exercise both branches");
});

test("MONEY PATH: a thin class says it is thin, and does not call the request risky", async () => {
  const store = fakeStore();
  const policy = await loadPolicy(store);
  for (let i = 0; i < 10; i++) policy.observe("expense|<1k|known", false);
  const d = explainDecision(policy, { type: "expense", amount: 500, vendorKnown: true });
  assert.equal(d.decision, "human");
  assert.match(d.reason, /only 10 reviews recorded/);
});

/* ------------------------------------------------------------- persistence */

test("a recorded outcome survives to the next invocation", async () => {
  const store = fakeStore();
  const req = { type: "access", amount: 200, vendorKnown: true };
  await recordOutcome(store, req, true);
  await recordOutcome(store, req, false);

  const policy = await loadPolicy(store);
  const c = policy.counts.get("access|<1k|known");
  assert.deepEqual(c, { n: 2, s: 1 });
});

test("outcomes recorded one invocation at a time learn the same policy as one batch", async () => {
  const stream = makeStream({ n: 900, driftAt: 900 });

  const store = fakeStore();
  for (const req of stream) await recordOutcome(store, req, req.needsHuman);
  const incremental = await loadPolicy(store);

  // Same evidence, assembled in memory.
  const direct = await loadPolicy(fakeStore());
  for (const req of stream) {
    direct.observe(`${req.type}|${req.band}|${req.vendorKnown ? "known" : "new"}`, req.needsHuman);
  }

  for (const [bucket, c] of direct.counts) {
    assert.deepEqual(incremental.counts.get(bucket), c, `counts drifted for ${bucket}`);
  }
});

test("the gate only learns from requests a person actually reviewed", async () => {
  const store = fakeStore();
  await savePolicy(store, runPrequential(makeStream({ n: 5000, driftAt: 5000 }), {}).policy);
  const before = await loadPolicy(store);
  const total = [...before.counts.values()].reduce((a, c) => a + c.n, 0);

  // Asking the gate must never teach it anything.
  for (const req of makeStream({ n: 500, seed: 3 })) explainDecision(before, req);
  const after = await loadPolicy(store);
  assert.equal([...after.counts.values()].reduce((a, c) => a + c.n, 0), total);
});

test("reset puts every class back under human review", async () => {
  const store = fakeStore();
  await savePolicy(store, runPrequential(makeStream({ n: 4000, driftAt: 4000 }), {}).policy);
  assert.ok(policyReport(await loadPolicy(store)).autoCount > 0);

  await resetPolicy(store);
  const r = policyReport(await loadPolicy(store));
  assert.equal(r.autoCount, 0);
  assert.equal(r.totalObservations, 0);
});

test("the report counts the same table the gate decides from", async () => {
  const store = fakeStore();
  await savePolicy(store, runPrequential(makeStream({ n: 6000, driftAt: 6000 }), {}).policy);
  const policy = await loadPolicy(store);
  const r = policyReport(policy);
  const autos = r.rows.filter((x) => x.decision === "auto").length;
  assert.equal(r.autoCount, autos);
  assert.equal(r.humanCount, r.rows.length - autos);
  for (const row of r.rows) assert.equal(row.decision, policy.decide(row.bucket));
});

test("stored state is written under one key, so nothing else can be clobbered", async () => {
  const store = fakeStore({ "someone-elses-key": { keep: true } });
  await recordOutcome(store, { type: "access", amount: 10, vendorKnown: true }, false);
  assert.deepEqual(store.m.get("someone-elses-key"), { keep: true });
  assert.ok(store.m.has(STATE_KEY));
  assert.equal(store.m.size, 2);
});

/* ----------------------------------------------------------- known limits */
/**
 * Two invocations recording outcomes at the same moment both read, both modify,
 * and the later write wins. This test asserts that this is what happens, rather
 * than claiming it does not. The consequence is a dropped observation, not a
 * corrupted policy — which a sampling system already tolerates, and which is
 * why this is documented rather than worked around with untested code.
 * LEARNING.md says what it would take to fix properly.
 */
test("KNOWN LIMIT: simultaneous writes lose an observation, and nothing worse", async () => {
  const store = fakeStore();
  const req = { type: "access", amount: 100, vendorKnown: true };
  await recordOutcome(store, req, false);

  // Two invocations that both read before either writes.
  const a = loadPolicy(store);
  const b = loadPolicy(store);
  const [pa, pb] = await Promise.all([a, b]);
  pa.observe("access|<1k|known", false);
  pb.observe("access|<1k|known", true);
  await savePolicy(store, pa);
  await savePolicy(store, pb);

  const final = await loadPolicy(store);
  const c = final.counts.get("access|<1k|known");
  assert.equal(c.n, 2, "one of the two concurrent observations is lost, as documented");
  assert.equal(final.restored.ok, true, "but the stored state is still readable");
  assert.equal(final.decide("access|<1k|known"), "human", "and the gate stays on the safe side");
});

test("the evidence carries a human-readable form of every rate it reports", () => {
  // The first deployed agent printed "0.07362090507674098" as the 95% worst
  // case, because it was handed a raw float and told never to round. Both
  // forms now travel together.
  const policy = runPrequential(makeStream({ n: 4000, driftAt: 4000 }), {}).policy;
  const d = explainDecision(policy, { type: "access", amount: 200, vendorKnown: true });

  assert.match(d.evidence.wilsonUpperPct, /^\d+\.\d%$/, "worst case must have a readable form");
  assert.match(d.evidence.thresholdPct, /^\d+\.\d%$/, "threshold must have a readable form");
  assert.equal(d.evidence.thresholdPct, "10.0%");
  assert.equal(
    d.evidence.wilsonUpperPct,
    `${(d.evidence.wilsonUpper * 100).toFixed(1)}%`,
    "the readable form must be the same number, not a different one"
  );
});
