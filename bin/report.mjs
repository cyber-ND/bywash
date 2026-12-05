import { makeStream, DRIFT } from "../src/stream.js";
import { runPrequential, runHeldOut, runBaseline } from "../src/evaluate.js";
import { DEFAULT_K, REVIEW_MINUTES } from "../src/costs.js";

const stream = makeStream();
const driftAt = stream.findIndex((r) => r.drifted);

const pre = runPrequential(stream);
const heldSpanningDrift = runHeldOut(stream, { splitAt: 0.5 });
// Held out WITHOUT the regime change, to separate "does it generalise" from
// "did the world move". Train 0-30%, test 30-60%, both entirely pre-drift.
const preDriftOnly = stream.slice(0, driftAt);
const heldPreDrift = runHeldOut(preDriftOnly, { splitAt: 0.5 });
const base = runBaseline(stream);
const basePre = runBaseline(preDriftOnly);

const f = (x) => (x >= 0 ? "+" : "") + x.toFixed(2);

console.log("\nBYWASH — net reviewer-minutes per 100 requests");
console.log(`K = ${DEFAULT_K} (one miss costs ${DEFAULT_K} needless escalations), review = ${REVIEW_MINUTES} min`);
console.log(`stream = ${stream.length} requests, drift at #${driftAt}: ${DRIFT.describe}\n`);

console.log("  measurement                                      per 100     misses");
console.log("  " + "-".repeat(68));
console.log(`  prequential (what it actually did)              ${f(pre.per100).padStart(8)}   ${String(pre.tally.misses).padStart(6)}`);
console.log(`  held-out, spanning the drift                    ${f(heldSpanningDrift.per100).padStart(8)}   ${String(heldSpanningDrift.tally.misses).padStart(6)}`);
console.log(`  held-out, pre-drift only (generalisation)       ${f(heldPreDrift.per100).padStart(8)}   ${String(heldPreDrift.tally.misses).padStart(6)}`);
console.log(`  hand baseline: auto-advance if amount < $1000   ${f(base.per100).padStart(8)}   ${String(base.tally.misses).padStart(6)}`);
console.log(`  hand baseline, pre-drift only                   ${f(basePre.per100).padStart(8)}   ${String(basePre.tally.misses).padStart(6)}`);
console.log(`  escalate everything (the floor)                 ${f(0).padStart(8)}   ${String(0).padStart(6)}`);

console.log("\n  Learning curve (per 1000 requests)");
console.log("  window      policy   per 100   misses   auto-advanced");
for (const c of pre.curve) {
  const mark = c.upTo > driftAt && c.upTo - 1000 <= driftAt ? "  <- drift lands here" : "";
  console.log(
    `  ..${String(c.upTo).padStart(6)}      v${String(c.version).padEnd(4)} ${f(c.per100).padStart(8)}   ${String(c.misses).padStart(6)}   ${(c.autoShare * 100).toFixed(0).padStart(3)}%${mark}`
  );
}

console.log(`\n  Guard: promoted ${pre.policy.version - 1} times, refused ${pre.policy.rejectedPromotions} times.`);

const atDrift = pre.policy.history.filter((h) => h.at > driftAt);
const driftReverts = atDrift.flatMap((h) =>
  h.changes
    .filter((c) => c.bucket === DRIFT.bucket && c.from === "auto" && c.to === "human")
    .map((c) => ({ ...c, at: h.at, version: h.version }))
);
if (atDrift.length) {
  console.log("\n  Policy changes after the drift:");
  for (const h of atDrift) {
    for (const c of h.changes) {
      const isDrift = c.bucket === DRIFT.bucket && c.from === "auto" && c.to === "human";
      console.log(`    #${String(h.at).padStart(6)}  v${h.version}  ${c.bucket.padEnd(28)} ${c.from} -> ${c.to}${isDrift ? "   <- changed its mind" : ""}`);
    }
  }
  const churn = atDrift.flatMap((h) => h.changes).filter((c) => c.bucket !== DRIFT.bucket);
  if (churn.length) console.log(`    (${churn.length} other changes in the same period — some of it churn, not insight)`);
}
if (driftReverts.length) {
  const r = driftReverts[0];
  console.log(`\n  It took ${r.at - driftAt} requests to notice the drift and revert ${r.bucket}.`);
  console.log("  That lag is set by the audit rate: it only sees 20% of a bucket it auto-advances.");
} else {
  console.log(`\n  WARNING: ${DRIFT.bucket} was never reverted after the drift.`);
}

const c = pre.concentration;
console.log(`\n  Concentration: ${(c.share * 100).toFixed(1)}% of ${pre.tally.misses} misses land on ${c.top}`);
console.log(`  (spread over ${c.spread} buckets; top 5: ${c.rows.map(([b, n]) => `${b}=${n}`).join(", ")})`);
console.log(`  Audit sampling reviewed ${pre.tally.audited} auto-advanced requests — that is how the drift was seen at all.\n`);
