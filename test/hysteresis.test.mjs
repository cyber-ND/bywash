import { test } from "node:test";
import assert from "node:assert/strict";
import { Policy, DEFAULTS } from "../src/policy.js";
import { makeStream, DRIFT } from "../src/stream.js";
import { runPrequential } from "../src/evaluate.js";
import { churnOf } from "../bin/churn.mjs";

const SEEDS = [20261205, 11, 777, 42, 98765, 31337];

test("tightening is immediate — safety is never delayed", () => {
  const p = new Policy();
  for (let i = 0; i < 200; i++) p.observe("b", false);
  p.maybePromote(1);
  assert.equal(p.table.get("b"), "auto");

  // the world turns: this class starts needing a human
  for (let i = 0; i < 60; i++) p.observe("b", true);
  assert.equal(p.candidateTable().get("b"), "human", "an auto bucket must revert as soon as it crosses");
});

test("loosening needs MORE confidence than holding loose", () => {
  // 40 clean observations put the Wilson bound at 0.0876: under the loose entry
  // bar of 0.1, over a strict one of 0.05.
  const strict = new Policy({ enterFactor: 0.5 });
  const loose = new Policy({ enterFactor: 1.0 });
  for (const p of [strict, loose]) for (let i = 0; i < 40; i++) p.observe("edge", false);
  assert.equal(loose.candidateTable().get("edge"), "auto");
  assert.equal(strict.candidateTable().get("edge"), "human", "a stricter entry bar must hold it back");
});

test("the cooldown blocks a reverted bucket from bouncing straight back", () => {
  const p = new Policy({ cooldownObservations: 150 });
  for (let i = 0; i < 200; i++) p.observe("b", false);
  p.maybePromote(1);
  assert.equal(p.table.get("b"), "auto");

  // 15 substantive reviews push the bound to 0.1119, over the exit bar
  for (let i = 0; i < 15; i++) p.observe("b", true);
  p.maybePromote(2);
  assert.equal(p.table.get("b"), "human", "it reverts");
  assert.equal(p.revertedAtN.get("b"), 215, "the revert point is recorded");

  // clean again: at n=260 the bound is 0.0930, already under the entry bar,
  // so ONLY the cooldown is holding it back.
  for (let i = 0; i < 45; i++) p.observe("b", false);
  assert.equal(p.candidateTable().get("b"), "human", "45 < cooldown 150, must stay put");
  assert.ok(p.cooldownBlocks > 0, "and the block is counted, not silent");

  for (let i = 0; i < 110; i++) p.observe("b", false); // n = 370, 155 past the revert
  assert.equal(p.candidateTable().get("b"), "auto", "past the cooldown it may earn its way back");
});

test("the cooldown is a backstop, not the main mechanism — say so honestly", () => {
  // It fires on 2 of the 6 benchmark streams. The Wilson bound's long memory
  // does most of the work; this test exists so that stops being a surprise.
  const fired = SEEDS.map((seed) => runPrequential(makeStream({ seed })).policy.cooldownBlocks > 0);
  const n = fired.filter(Boolean).length;
  assert.ok(n >= 1 && n < SEEDS.length, `cooldown fired on ${n}/${SEEDS.length} streams`);
});

test("REGRESSION: no loosening oscillation across six streams", () => {
  let churn = 0;
  for (const seed of SEEDS) {
    const r = runPrequential(makeStream({ seed }));
    churn += churnOf(r.policy).churn.length;
  }
  assert.ok(churn <= 1, `churn regressed to ${churn} events (was 3 before hysteresis, 1 after)`);
});

test("REGRESSION: every stream still reverts the drifted bucket", () => {
  for (const seed of SEEDS) {
    const r = runPrequential(makeStream({ seed }));
    assert.equal(
      r.policy.decide(DRIFT.bucket),
      "human",
      `seed ${seed} failed to notice the drift — hysteresis must never cost safety`
    );
  }
});

test("hysteresis ships with the parameters the grid search picked", () => {
  assert.equal(DEFAULTS.enterFactor, 0.95);
  assert.equal(DEFAULTS.cooldownObservations, 150);
});

test("REGRESSION: the promotion margin actually fires — it must not become decoration", () => {
  // At its first setting (promoteMinGain 1.0) this guard refused ZERO loosenings
  // across 24 streams. It existed, it was tested in isolation, and it never once
  // ran in anger. A guard that cannot be observed firing is not a guard.
  let refusals = 0;
  for (const seed of SEEDS) {
    refusals += runPrequential(makeStream({ seed })).policy.rejectedPromotions;
  }
  assert.ok(refusals > 0, "the promotion margin never fired on any benchmark stream");
});

test("REGRESSION: the cooldown actually fires too", () => {
  let blocks = 0;
  for (const seed of SEEDS) {
    blocks += runPrequential(makeStream({ seed })).policy.cooldownBlocks;
  }
  assert.ok(blocks > 0, "the cooldown never held a bucket back on any benchmark stream");
});
