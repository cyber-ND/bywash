/**
 * §6.5 — benchmark the configuration you actually run.
 *
 * The audit rate is not a free dial. Below ~8% the gate never notices the drift
 * at all and is worse than doing nothing; above ~25% the auditing costs more
 * than it saves. The shipped default must be the one this picks.
 */
import { makeStream, DRIFT } from "../src/stream.js";
import { runPrequential, DEFAULT_AUDIT_RATE } from "../src/evaluate.js";

const SEEDS = [20261205, 11, 777, 42, 98765, 31337];
const RATES = [0.05, 0.08, 0.12, 0.16, 0.2, 0.25, 0.3, 0.4];

const grid = RATES.map((rate) => {
  const scores = SEEDS.map((seed) => {
    const r = runPrequential(makeStream({ seed }), { auditRate: rate, seed: seed + 1 });
    return { per100: r.per100, reverted: r.policy.decide(DRIFT.bucket) === "human" };
  });
  const vals = scores.map((s) => s.per100);
  const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
  const sd = Math.sqrt(vals.reduce((a, b) => a + (b - mean) ** 2, 0) / vals.length);
  return {
    rate,
    mean,
    sd,
    min: Math.min(...vals),
    max: Math.max(...vals),
    reverted: scores.filter((s) => s.reverted).length,
  };
});

console.log(`\nAudit-rate sweep — ${SEEDS.length} independent streams, net minutes per 100\n`);
console.log("  rate     mean      sd       min      max    noticed the drift");
console.log("  " + "-".repeat(63));
for (const g of grid) {
  const star = g.rate === DEFAULT_AUDIT_RATE ? "  <- shipped default" : "";
  console.log(
    `  ${(g.rate * 100).toFixed(0).padStart(3)}%  ${g.mean.toFixed(1).padStart(7)}  ${g.sd.toFixed(1).padStart(6)}  ${g.min.toFixed(1).padStart(8)} ${g.max.toFixed(1).padStart(8)}   ${g.reverted}/${SEEDS.length}${star}`
  );
}
const best = grid.reduce((a, b) => (b.mean > a.mean ? b : a));
console.log(`\n  best mean: ${(best.rate * 100).toFixed(0)}%  |  shipped: ${(DEFAULT_AUDIT_RATE * 100).toFixed(0)}%`);
if (best.rate !== DEFAULT_AUDIT_RATE) {
  console.log("  MISMATCH — the benchmarked configuration is not the deployed one.");
  process.exitCode = 1;
}
console.log("  Spread is wide: one stream in six does far worse than the mean at every rate.\n");
