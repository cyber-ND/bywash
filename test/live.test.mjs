import test from "node:test";
import assert from "node:assert/strict";

import { Policy } from "../src/policy.js";
import { explainDecision, recordOutcome, policyReport, auditDraw, isAudited } from "../src/gate.js";
import { serialize, deserialize } from "../src/state.js";

/**
 * The live gate, as deployed — not the benchmark harness.
 *
 * Every test here exists because an outside reviewer found the behaviour
 * missing from the shipped app while it was present, measured and celebrated
 * in the benchmark. Two independent reviewers found the same thing, which is
 * how little the README's confidence was worth on its own.
 */

function autoGate(opts = {}) {
  const p = new Policy(opts);
  p.table.set("access|<1k|known", "auto");
  p.counts.set("access|<1k|known", { n: 300, s: 12 });
  return p;
}
const REQ = (i) => ({ type: "access", amount: 200, vendorKnown: true, requestId: `R-${i}` });
const store = () => {
  const m = new Map();
  return { get: async (k) => m.get(k), set: async (k, v) => void m.set(k, v) };
};

test("AUDIT LOOP: the live gate sends part of an auto class to a person anyway", () => {
  const p = autoGate();
  let audited = 0;
  for (let i = 0; i < 4000; i++) if (explainDecision(p, REQ(i)).audited) audited += 1;
  const share = audited / 4000;
  assert.ok(share > 0.15 && share < 0.25, `expected about 20% sampled, got ${(share * 100).toFixed(1)}%`);
});

test("AUDIT LOOP: an audited request is routed to a human, not waved through", () => {
  const p = autoGate();
  const sampled = Array.from({ length: 200 }, (_, i) => explainDecision(p, REQ(i))).find((d) => d.audited);
  assert.ok(sampled, "no request was sampled in 200 draws");
  assert.equal(sampled.decision, "human", "an audited request must go to a person");
  assert.equal(sampled.classDecision, "auto", "...while its class stays on auto");
  assert.match(sampled.reason, /audit sample/, "and the reason must say why, not imply risk");
});

/**
 * The mutation. This is the defect that shipped: the live gate was the
 * auditRate=0 configuration, which test/evaluate.test.mjs proves never notices
 * drift on any seed. If someone removes the sampling again, this fails.
 */
test("MUTATION: an audit rate of 0 means the gate never looks again", () => {
  const p = autoGate({ auditRate: 0 });
  const any = Array.from({ length: 2000 }, (_, i) => explainDecision(p, REQ(i))).some((d) => d.audited);
  assert.equal(any, false, "rate 0 must audit nothing");
  const live = autoGate();
  const some = Array.from({ length: 2000 }, (_, i) => explainDecision(live, REQ(i))).some((d) => d.audited);
  assert.equal(some, true, "the SHIPPED default must audit something — this is the bug that shipped");
});

/**
 * Real request ids are sequential, so an even rate over 5,000 random strings
 * means nothing. The first version passed that and audited 0 of the first 200
 * sequential ids — a fresh gate that watches nothing for its first few hundred
 * requests, when its evidence is thinnest and drift would hurt most.
 */
test("AUDIT LOOP: the sample is even over SEQUENTIAL ids, not just in aggregate", () => {
  const rate = 0.2;
  for (const win of [200, 500, 1000]) {
    let n = 0;
    for (let i = 0; i < win; i++) if (auditDraw(REQ(i)) < rate) n += 1;
    const share = n / win;
    assert.ok(
      share > 0.1 && share < 0.32,
      `over the first ${win} sequential ids the sample was ${(share * 100).toFixed(1)}%`
    );
  }
  let worst = 1;
  for (let b = 0; b < 40; b++) {
    let n = 0;
    for (let i = b * 100; i < b * 100 + 100; i++) if (auditDraw(REQ(i)) < rate) n += 1;
    worst = Math.min(worst, n / 100);
  }
  assert.ok(worst > 0.05, `some 100-request window was only ${(worst * 100).toFixed(0)}% audited`);
});

test("AUDIT LOOP: the same request always gets the same answer", () => {
  const p = autoGate();
  for (let i = 0; i < 50; i++) {
    const a = explainDecision(p, REQ(i));
    const b = explainDecision(p, REQ(i));
    assert.equal(a.decision, b.decision);
    assert.equal(a.audited, b.audited);
  }
  assert.equal(auditDraw(REQ(1)), auditDraw(REQ(1)), "the draw itself must be a function of the request");
});

test("AUDIT LOOP: the gate classifies its own evidence, it is never told", async () => {
  const s = store();
  const p = autoGate();
  await s.set("bywash-policy", serialize(p));
  const sampledReq = Array.from({ length: 200 }, (_, i) => REQ(i)).find((r) => isAudited(p, r));
  const r = await recordOutcome(s, sampledReq, true);
  assert.equal(r.audited, true, "an observation from the sample must be counted as one");
  const after = deserialize(await s.get("bywash-policy"));
  assert.equal(after.auditObservations, 1, "and it must survive the round trip to storage");
});

test("AUDIT LOOP: the report says how much of what it knows it had to ask for", () => {
  const p = autoGate();
  p.auditObservations = 60;
  const r = policyReport(p);
  assert.equal(r.audit.rate, 0.2);
  assert.equal(r.audit.observations, 60);
  assert.equal(r.audit.share, 60 / 300);
});

/**
 * The seeding marker. The demo button wrote a policy fabricated from 7,200
 * generated requests into live storage, and the only thing that said so was a
 * React useState that died on reload — while the Rovo/MCP tool went on
 * reporting those counts to any agent that asked.
 */
test("SEEDED: a simulated policy is marked, and the mark survives storage", () => {
  const p = autoGate();
  p.seeded = { simulated: true, upTo: 7200, k: 10, at: "2026-12-06T00:00:00.000Z" };
  const back = deserialize(serialize(p));
  assert.deepEqual(back.seeded, p.seeded, "the mark must be persisted, not held in the page");
  assert.equal(policyReport(back).seeded.simulated, true, "and must reach anything that reads the policy");
});

test("SEEDED: a real gate is not marked", () => {
  assert.equal(policyReport(deserialize(serialize(autoGate()))).seeded, null);
});

test("SEEDED: a seeded policy carries the simulated run's audit count", async () => {
  const { makeStream } = await import("../src/stream.js");
  const { runPrequential } = await import("../src/evaluate.js");
  const run = runPrequential(makeStream({ n: 3000 }));
  assert.ok(run.tally.audited > 0, "the benchmark must audit, or this test proves nothing");
  // What the seeding resolver does, asserted here because index.js needs Forge.
  run.policy.auditObservations = run.tally.audited;
  const r = policyReport(deserialize(serialize(run.policy)));
  assert.equal(r.audit.observations, run.tally.audited);
  assert.ok(r.audit.share > 0, "a seeded gate must not claim it is running unwatched");
});
