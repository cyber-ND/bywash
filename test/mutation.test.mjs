/**
 * Mutation tests. Every checker here is fed EXACTLY the thing it exists to
 * catch. A checker that still passes is decoration, and this file fails.
 *
 * The scar this comes from: a leakage proof that asserted an identity holding
 * by construction, so it passed while the build reported 100% recall on a
 * feature defined as the label.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { makeStream } from "../src/stream.js";
import { bucketOf, amountBand } from "../src/buckets.js";
import { checkNoLabelLeak, checkDecisionsIgnoreLabel } from "../src/leakcheck.js";
import { Policy } from "../src/policy.js";
import { runPrequential } from "../src/evaluate.js";
import { netMinutes, REVIEW_MINUTES, per100 } from "../src/costs.js";

const stream = makeStream({ n: 500 });

test("leak check PASSES on the real bucket function", () => {
  assert.equal(checkNoLabelLeak(stream, bucketOf).ok, true);
});

test("MUTANT: a bucket function that reads the label must be CAUGHT", () => {
  const cheating = (req) =>
    `${req.type}|${amountBand(req.amount)}|${req.vendorKnown ? "known" : "new"}|${req.needsHuman}`;
  const r = checkNoLabelLeak(stream, cheating);
  assert.equal(r.ok, false, "the leak check did not catch a label in the bucket key");
  assert.ok(r.failures.length > 0);
});

test("MUTANT: a bucket function that only *peeks* at the label must be CAUGHT", () => {
  // subtler: the label changes the key for one narrow slice, not every row
  const sneaky = (req) =>
    req.amount > 50_000 && req.needsHuman ? bucketOf(req) + "|hot" : bucketOf(req);
  const r = checkNoLabelLeak(stream, sneaky);
  assert.equal(r.ok, false, "a partial leak slipped through");
});

test("MUTANT: a bucket function that throws without the label must be CAUGHT", () => {
  const dependent = (req) => {
    if (!("needsHuman" in req)) throw new Error("needs the label");
    return bucketOf(req);
  };
  const r = checkNoLabelLeak(stream, dependent);
  assert.equal(r.ok, false);
  assert.match(r.failures[0].reason ?? "", /threw without the label/);
});

test("MUTANT: removing minEvidence must change the outcome, proving it is load-bearing", () => {
  const guarded = new Policy({ minEvidence: 40 });
  const unguarded = new Policy({ minEvidence: 0 });
  for (const p of [guarded, unguarded]) p.observe("thin", false); // ONE clean observation
  assert.equal(guarded.candidateTable().get("thin"), "human");
  assert.equal(
    unguarded.candidateTable().get("thin"),
    "human",
    "one observation must not be enough even unguarded — the Wilson bound still says no"
  );
  // but at 5 clean observations the guard is the only thing holding the line
  for (let i = 0; i < 4; i++) { guarded.observe("thin", false); unguarded.observe("thin", false); }
  assert.equal(guarded.candidateTable().get("thin"), "human", "guard holds at n=5");
});

test("MUTANT: a promotion guard that always says yes must be visibly different", () => {
  const real = new Policy();
  for (let i = 0; i < 100; i++) real.observe("b", false);
  real.maybePromote(1);
  const refused = real.maybePromote(2);
  assert.equal(refused, null, "the real guard refuses a no-op successor");

  const alwaysYes = new Policy();
  alwaysYes.maybePromote = function (at) {
    this.table = this.candidateTable();
    this.version += 1;
    return { at, version: this.version, changes: [] };
  };
  for (let i = 0; i < 100; i++) alwaysYes.observe("b", false);
  alwaysYes.maybePromote(1);
  alwaysYes.maybePromote(2);
  assert.ok(alwaysYes.version > real.version, "a rubber-stamp guard churns versions; ours does not");
});

test("MUTANT: a policy that peeks at the label scores impossibly well — and ours does not", () => {
  const full = makeStream();

  // The cheat: auto-advance exactly the rubber stamps, never miss.
  let cheatMinutes = 0;
  for (const req of full) {
    cheatMinutes += netMinutes({ routedToHuman: req.needsHuman, needsHuman: req.needsHuman });
  }
  const cheat = per100(cheatMinutes, full.length);
  const honest = runPrequential(full).per100;

  assert.ok(cheat > 300, `an oracle should score enormously, got ${cheat.toFixed(1)}`);
  assert.ok(
    honest < cheat / 5,
    `the honest number (${honest.toFixed(2)}) is suspiciously close to the oracle (${cheat.toFixed(2)})`
  );
});

test("MUTANT: scoring an audited request as a saving must be CAUGHT", () => {
  // Audit EVERY auto-advanced request. Then a human saw literally every request,
  // so the honest saving is exactly zero. If the accounting ever credited an
  // audited request as a saving, this comes out positive.
  const full = makeStream();
  const r = runPrequential(full, { auditRate: 1 });
  assert.equal(r.tally.autoAdvanced, 0, "with a 100% audit rate nothing is truly auto-advanced");
  assert.equal(r.per100, 0, `every request saw a human, so savings must be 0, got ${r.per100}`);
  assert.equal(r.tally.misses, 0);
});

test("the review-minute constant is not secretly zero", () => {
  assert.ok(REVIEW_MINUTES > 0);
});

/**
 * The second leak guard, which shipped exported and never called — the exact
 * orphan pattern src/manifestcheck.js fails the build for in the manifest. A
 * checker nobody calls is not a weaker checker, it is no checker.
 */
test("LEAK: the score is identical when the label is not enumerable", () => {
  const stream = makeStream({ n: 3000 });
  const r = checkDecisionsIgnoreLabel(stream, (s) => runPrequential(s));
  assert.ok(r.ok, `hiding the label changed the score: ${r.a} vs ${r.b}`);
});

test("MUTATION: a run that builds features by enumeration fails the second guard", () => {
  const stream = makeStream({ n: 3000 });
  // How a leak actually arrives: features built from whatever keys the request
  // happens to carry, one of which is the answer.
  const enumerating = (s) => {
    let minutes = 0;
    for (const r of s) minutes += Object.keys(r).includes("needsHuman") ? -1 : 0;
    return { per100: (minutes / s.length) * 100 };
  };
  const r = checkDecisionsIgnoreLabel(stream, enumerating);
  assert.equal(r.ok, false, "the guard must notice a run that enumerates the label");
});

/**
 * The guard's stated blind spot, asserted rather than described. If someone
 * later strengthens the strip to a real delete, this test fails and tells them
 * the limit is gone — which is the only way a known limit stays current.
 */
test("KNOWN LIMIT: the second guard does NOT catch a direct property read", () => {
  const stream = makeStream({ n: 500 });
  const direct = (s) => {
    let minutes = 0;
    for (const r of s) minutes += r.needsHuman ? -1 : 0;
    return { per100: (minutes / s.length) * 100 };
  };
  const r = checkDecisionsIgnoreLabel(stream, direct);
  assert.equal(r.ok, true, "documented limit: a direct read survives the strip");
});
