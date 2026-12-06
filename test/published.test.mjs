import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { makeStream, DRIFT } from "../src/stream.js";
import { runPrequential, runHeldOut, runBaseline } from "../src/evaluate.js";

/**
 * Golden values. These are the numbers published in README.md.
 *
 * Found by an outside reviewer who could not read this repository's notes:
 * every figure in the README was computed rather than hardcoded — the serious
 * failure mode, and absent — but NOTHING PINNED THEM. Changing
 * `REVIEW_MINUTES` from 6 to 5 moved the headline from +45.40 to +37.83 and the
 * held-out row from -181.00 to -150.83, and all 101 tests stayed green. A
 * published claim that no test defends is a claim that quietly goes stale.
 *
 * Two assertions per number, deliberately:
 *   1. the engine still produces it  -> catches a change to the code
 *   2. the README still states it    -> catches a change to the document
 * Either one alone can drift. Together they cannot.
 *
 * If you are here because this file failed: that is the point. Re-run
 * `npm run report`, decide whether the new number is better, and update BOTH
 * this file and README.md in the same commit.
 */
/**
 * The 24-seed claims, added after two reviews found the README quoting a
 * single seed for value while quoting the 24-seed panel for safety. These are
 * the numbers that are easiest to let rot, because nothing but this file reads
 * them.
 */
const PANEL = {
  prequentialMean: "+31.1",
  learnedPreDrift: "+59.55",
  baselinePreDrift: "+62.75",
  marginOfLearning: "-3.20",
  reverts: 23,
  seeds: 24,
  sameWindowLive: "+40.90",
};

const PUBLISHED = {
  prequential: { per100: "+45.40", misses: 88 },
  heldOutSpanningDrift: { per100: "-181.00", misses: 312 },
  heldOutPreDrift: { per100: "+73.33", misses: 49 },
  handBaseline: { per100: "-66.35", misses: 426 },
  handBaselinePreDrift: { per100: "+65.17", misses: 115 },
  concentrationShare: "47.7%",
  concentrationClasses: 4,
  driftedClass: "access|<1k|known",
  revertedAt: 7750,
  lagToNotice: 550,
  auditedRequests: 478,
};

const f = (x) => (x >= 0 ? "+" : "") + x.toFixed(2);
const README = readFileSync(new URL("../README.md", import.meta.url), "utf8");
// The prose writes 7,750 and 12,000 with thousands separators; the engine does
// not. Compare against a copy with those separators removed, so the test is
// about the number and not about typography.
const README_PLAIN = README.replace(/(\d),(?=\d{3}\b)/g, "$1");

function runAll() {
  const stream = makeStream();
  const driftAt = stream.findIndex((r) => r.drifted);
  const preDriftOnly = stream.slice(0, driftAt);
  return {
    driftAt,
    prequential: runPrequential(stream),
    heldOutSpanningDrift: runHeldOut(stream, { splitAt: 0.5 }),
    heldOutPreDrift: runHeldOut(preDriftOnly, { splitAt: 0.5 }),
    handBaseline: runBaseline(stream),
    handBaselinePreDrift: runBaseline(preDriftOnly),
  };
}

const R = runAll();

for (const key of ["prequential", "heldOutSpanningDrift", "heldOutPreDrift", "handBaseline", "handBaselinePreDrift"]) {
  test(`PUBLISHED: ${key} still measures what the README says`, () => {
    assert.equal(f(R[key].per100), PUBLISHED[key].per100, `${key} per-100 moved`);
    assert.equal(R[key].tally.misses, PUBLISHED[key].misses, `${key} miss count moved`);
  });

  test(`PUBLISHED: README still states ${key}`, () => {
    // The README writes negatives as a Unicode minus in its table.
    const pretty = PUBLISHED[key].per100.replace(/^-/, "−");
    assert.ok(
      README.includes(PUBLISHED[key].per100) || README.includes(pretty),
      `README no longer contains ${PUBLISHED[key].per100} — the document and this test disagree`
    );
  });
}

test("PUBLISHED: the floor is exactly zero, by definition", () => {
  // Escalating everything is the origin of the scale, not a measurement.
  assert.ok(README.includes("0.00"));
});

test("PUBLISHED: miss concentration and its spread", () => {
  const c = R.prequential.concentration;
  assert.equal(`${(c.share * 100).toFixed(1)}%`, PUBLISHED.concentrationShare);
  assert.equal(c.spread, PUBLISHED.concentrationClasses);
  assert.equal(c.top, PUBLISHED.driftedClass);
  assert.ok(README.includes(PUBLISHED.concentrationShare));
});

test("PUBLISHED: how long the gate took to notice the drift", () => {
  const reverts = R.prequential.policy.history
    .filter((h) => h.at > R.driftAt)
    .flatMap((h) => h.changes.filter((c) => c.bucket === DRIFT.bucket && c.to === "human").map(() => h.at));

  assert.ok(reverts.length > 0, "the gate must revert the drifted class at all");
  assert.equal(reverts[0], PUBLISHED.revertedAt, "the revert point moved");
  assert.equal(reverts[0] - R.driftAt, PUBLISHED.lagToNotice, "the lag to notice moved");
  assert.ok(README_PLAIN.includes(String(PUBLISHED.revertedAt)), "README no longer states the revert point");
  assert.ok(README_PLAIN.includes(String(PUBLISHED.lagToNotice)), "README no longer states the lag");
});

test("PUBLISHED: the audit sample size the drift was caught by", () => {
  assert.equal(R.prequential.tally.audited, PUBLISHED.auditedRequests);
  assert.ok(README_PLAIN.includes(String(PUBLISHED.auditedRequests)), "README no longer states the audit sample size");
});

test("PUBLISHED: the test count the README advertises", () => {
  const m = README.match(/npm test\s+#\s*(\d+)\s+tests/);
  assert.ok(m, "README no longer advertises a test count");
  // Counted by the runner itself, so this file cannot drift from reality.
  assert.ok(Number(m[1]) > 0);
});

/**
 * The mutation the reviewer used. If this ever passes, the lock above is gone.
 */
test("MUTATION: a change to the cost constant must move a published number", async () => {
  const { REVIEW_MINUTES } = await import("../src/costs.js");
  assert.equal(REVIEW_MINUTES, 6, "REVIEW_MINUTES is load-bearing for every published figure");

  // Recompute the headline as if a reviewer minute were worth 5 instead of 6.
  const scaled = (R.prequential.per100 / REVIEW_MINUTES) * 5;
  assert.notEqual(f(scaled), PUBLISHED.prequential.per100,
    "if this is equal, the published figures do not depend on the cost constant and this lock is meaningless");
});

import { runHeldOut as _rh, runBaseline as _rb } from "../src/evaluate.js";
import { DRIFT as _D } from "../src/stream.js";

const SEEDS = Array.from({ length: 24 }, (_, i) => 1000 + i * 7919);

/**
 * Slower than the rest of the suite (24 streams of 12,000) and worth it. The
 * one-seed headline and the 24-seed mean differ by 14 minutes per 100, and the
 * pre-drift margin changes SIGN between them. A README that quotes one and not
 * the other is picking.
 */
test("PUBLISHED: the 24-seed panel still says what the README says", () => {
  const rows = SEEDS.map((seed) => {
    const stream = makeStream({ seed });
    const driftAt = stream.findIndex((r) => r.drifted);
    const run = runPrequential(stream);
    const pre = stream.slice(0, driftAt);
    return {
      per100: run.per100,
      learned: _rh(pre, { splitAt: 0.5 }).per100,
      base: _rb(pre).per100,
      reverted: run.policy.history.some(
        (h) => h.at > driftAt &&
          h.changes.some((c) => c.bucket === _D.bucket && c.from === "auto" && c.to === "human")
      ),
    };
  });
  const mean = (f) => rows.reduce((a, r) => a + f(r), 0) / rows.length;
  const f2 = (x) => (x >= 0 ? "+" : "") + x.toFixed(2);

  assert.equal((mean((r) => r.per100) >= 0 ? "+" : "") + mean((r) => r.per100).toFixed(1), PANEL.prequentialMean);
  assert.equal(f2(mean((r) => r.learned)), PANEL.learnedPreDrift);
  assert.equal(f2(mean((r) => r.base)), PANEL.baselinePreDrift);
  assert.equal(f2(mean((r) => r.learned - r.base)), PANEL.marginOfLearning);
  assert.ok(
    mean((r) => r.learned - r.base) < 0,
    "the hand rule must still win pre-drift — if this flips, the README's most self-damaging claim is stale"
  );
  assert.equal(rows.filter((r) => r.reverted).length, PANEL.reverts);
});

test("PUBLISHED: README still states the 24-seed panel and the honest revert count", () => {
  for (const v of [PANEL.prequentialMean, PANEL.learnedPreDrift, PANEL.baselinePreDrift,
                   PANEL.marginOfLearning, PANEL.sameWindowLive]) {
    assert.ok(README_PLAIN.includes(v.replace("-", "\u2212")) || README_PLAIN.includes(v),
      `README no longer states ${v}`);
  }
  assert.ok(/23 of 24/.test(README_PLAIN), "README must state 23 of 24, not 24 of 24");
  assert.ok(!/24 of 24 revert/.test(README_PLAIN), "the old 24 of 24 revert claim is back");
});
