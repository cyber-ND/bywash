/**
 * §6.5 — benchmark the configuration you actually run.
 *
 * The audit rate is not a free dial. Below ~8% the gate never notices the drift
 * at all and is worse than doing nothing; above ~25% the auditing costs more
 * than it saves. The shipped default must be the one this picks.
 */
import { makeStream, DRIFT } from "../src/stream.js";
import { runPrequential, DEFAULT_AUDIT_RATE } from "../src/evaluate.js";

// 24 streams, not 6. On 6 this sweep picked 5% as best; on 24 that same 5%
// has a worst case of -45.6 and the real optimum is 16-20%. Choosing a shipped
// default from 6 noisy samples is overfitting to your own benchmark.
const SEEDS = Array.from({ length: 24 }, (_, i) => 1000 + i * 7919);
const RATES = [0.05, 0.08, 0.12, 0.16, 0.2, 0.25, 0.3, 0.4];

const grid = RATES.map((rate) => {
  const scores = SEEDS.map((seed) => {
    const r = runPrequential(makeStream({ seed }), { auditRate: rate });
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
const shipped = grid.find((g) => g.rate === DEFAULT_AUDIT_RATE);

// Accept any rate statistically indistinguishable from the best, rather than
// chasing the maximum of a noisy sample. Differences smaller than one standard
// deviation are not differences.
const band = best.mean - best.sd;
console.log(`\n  best mean ${best.mean.toFixed(1)} at ${(best.rate * 100).toFixed(0)}%  |  shipped ${(DEFAULT_AUDIT_RATE * 100).toFixed(0)}% scores ${shipped.mean.toFixed(1)}`);
console.log(`  acceptable band: mean >= ${band.toFixed(1)} (best minus one sd)`);

if (!shipped || shipped.mean < band) {
  console.log("  MISMATCH — the shipped rate is outside the band. Re-pick it.");
  process.exitCode = 1;
} else if (shipped.reverted < SEEDS.length) {
  console.log(`  MISMATCH — the shipped rate misses the drift on ${SEEDS.length - shipped.reverted} stream(s).`);
  process.exitCode = 1;
} else {
  console.log("  OK — shipped rate is inside the band and never misses the drift.");
}
console.log("  Spread is wide: the worst stream does far worse than the mean at every rate.\n");
