/**
 * Does the apparatus earn its place?
 *
 * A reviewer who could not read these notes took the Policy class, turned
 * every guard off, and beat the shipped defaults by 7.7 net minutes per 100 on
 * this project's own 24-seed panel. I reproduced it. This script is that
 * reproduction, kept runnable, because a result that embarrassing is one
 * nobody should have to take on trust — least of all from the author.
 *
 * The guards do buy something. They buy it in a different unit, which is why
 * comparing them on minutes alone made them look like decoration.
 */
import { makeStream, DRIFT } from "../src/stream.js";
import { runPrequential } from "../src/evaluate.js";
import { churnOf } from "./churn.mjs";

const SEEDS = Array.from({ length: 24 }, (_, i) => 1000 + i * 7919);

const VARIANTS = [
  ["shipped defaults", {}],
  ["no promoteMinGain", { promoteMinGain: 0 }],
  ["no cooldown", { cooldownObservations: 0 }],
  ["no hysteresis", { enterFactor: 1 }],
  ["every guard off", { promoteMinGain: 0, promoteMarginPct: 0, cooldownObservations: 0, enterFactor: 1 }],
  ["every guard off, re-decide every observation",
    { promoteMinGain: 0, promoteMarginPct: 0, cooldownObservations: 0, enterFactor: 1, promoteEvery: 1 }],
];

const rows = VARIANTS.map(([name, opts]) => {
  const per = [];
  let reverted = 0, reversals = 0, changes = 0;
  for (const seed of SEEDS) {
    const stream = makeStream({ seed });
    const driftAt = stream.findIndex((r) => r.drifted);
    const run = runPrequential(stream, opts);
    per.push(run.per100);
    const c = churnOf(run.policy);
    reversals += c.reversals;
    changes += c.totalChanges;
    if (run.policy.history.some((h) => h.at > driftAt &&
        h.changes.some((x) => x.bucket === DRIFT.bucket && x.to === "human"))) reverted += 1;
  }
  const mean = per.reduce((a, b) => a + b, 0) / per.length;
  const sd = Math.sqrt(per.reduce((a, b) => a + (b - mean) ** 2, 0) / per.length);
  return { name, per, mean, sd, reverted, reversals: reversals / SEEDS.length, changes: changes / SEEDS.length };
});

const base = rows[0];
console.log(`\nABLATION — ${SEEDS.length} independent streams, net minutes per 100\n`);
console.log("  variant                                        mean      sd   reverts   changes   reversals");
console.log("  " + "-".repeat(92));
for (const r of rows) {
  const wins = r.per.filter((v, i) => v > base.per[i]).length;
  const paired = r.mean - base.mean;
  const tag = r === base ? "" : `   ${paired >= 0 ? "+" : ""}${paired.toFixed(2)} vs shipped, wins ${wins}/${SEEDS.length}`;
  console.log(
    `  ${r.name.padEnd(44)} ${r.mean.toFixed(1).padStart(5)}  ${r.sd.toFixed(1).padStart(5)}    ` +
    `${r.reverted}/${SEEDS.length}    ${r.changes.toFixed(1).padStart(5)}      ${r.reversals.toFixed(2).padStart(5)}${tag}`
  );
}
const bare = rows[rows.length - 1];
console.log(`
  Read it straight: turning every guard off scores ${(bare.mean - base.mean).toFixed(2)} minutes per 100 BETTER
  than the shipped configuration, and still reverts the drift on ${bare.reverted}/${SEEDS.length} streams.
  What the guards buy is in the last two columns: ${base.changes.toFixed(1)} policy changes a stream instead of
  ${bare.changes.toFixed(1)}, and ${base.reversals.toFixed(2)} reversals instead of ${bare.reversals.toFixed(2)} — a class flipped to auto and
  back again. That is the trade, in both units. It is not free and this
  project does not pretend it is.
`);
