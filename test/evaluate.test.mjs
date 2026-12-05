import { test } from "node:test";
import assert from "node:assert/strict";
import { makeStream, DRIFT } from "../src/stream.js";
import { runPrequential, runHeldOut, runBaseline } from "../src/evaluate.js";

test("the stream is deterministic across runs", () => {
  const a = makeStream();
  const b = makeStream();
  assert.deepEqual(a, b);
});

test("the same seed gives the same prequential number", () => {
  const s = makeStream();
  assert.equal(runPrequential(s).per100, runPrequential(s).per100);
});

test("nothing is auto-advanced before there is evidence for it", () => {
  const s = makeStream();
  const r = runPrequential(s.slice(0, 50));
  assert.equal(r.tally.autoAdvanced, 0, "a cold policy must route everything to a human");
});

test("the gate reverts the drifted bucket", () => {
  const s = makeStream();
  const r = runPrequential(s);
  assert.equal(r.policy.decide(DRIFT.bucket), "human", "must change its mind after the drift");
  const reverts = r.policy.history.flatMap((h) =>
    h.changes.filter((c) => c.bucket === DRIFT.bucket && c.from === "auto" && c.to === "human")
  );
  assert.equal(reverts.length, 1);
});

test("WITHOUT audit sampling the drift is never seen — the dial is load-bearing", () => {
  const s = makeStream();
  const blind = runPrequential(s, { auditRate: 0 });
  assert.equal(blind.policy.decide(DRIFT.bucket), "auto", "with no audits it stays wrong");
  assert.ok(blind.per100 < runPrequential(s).per100, "and it scores worse for it");
});

test("concentration shares sum to at most 1 and name a real bucket", () => {
  const r = runPrequential(makeStream());
  assert.ok(r.concentration.share > 0 && r.concentration.share <= 1);
  assert.ok(r.concentration.top.includes("|"));
});

test("held-out does not learn: its policy version is frozen", () => {
  const s = makeStream();
  const h = runHeldOut(s, { splitAt: 0.5 });
  assert.ok(h.frozenVersion >= 1);
  assert.ok(Number.isFinite(h.per100));
});

test("the hand baseline is scored on the same stream and accounting", () => {
  const s = makeStream();
  const b = runBaseline(s);
  assert.equal(b.tally.n, s.length);
  assert.equal(b.tally.audited, 0, "a fixed rule audits nothing");
});
