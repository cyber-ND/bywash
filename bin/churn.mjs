/**
 * Churn: a bucket returning to a state it already held. That is the policy
 * changing its mind about changing its mind, and it is not insight.
 *
 * Every bucket starts at "human" (an unseen bucket goes to a person), so the
 * state sequence is ["human", ...changes.map(c => c.to)].
 */
import { makeStream, DRIFT } from "../src/stream.js";
import { runPrequential } from "../src/evaluate.js";

/**
 * Churn is a FAST reversal back to "auto".
 *
 * Direction matters, and the asymmetry is deliberate. A bucket snapping back to
 * "human" quickly is the gate tightening, which it is allowed to do at any time
 * — delaying that would mean delaying safety. The harmful oscillation is
 * loosening, tightening, then loosening again: that is the gate repeatedly
 * walking back into risk, and it is what this counts.
 *
 * Fast tightenings are still reported, as `tightenings`, so the choice is
 * visible rather than hidden in a definition.
 */
export const CHURN_SPAN = 2000;

export function churnOf(policy) {
  const seq = new Map();
  for (const h of policy.history) {
    for (const c of h.changes) {
      if (!seq.has(c.bucket)) seq.set(c.bucket, { states: ["human"], ats: [0] });
      const s = seq.get(c.bucket);
      s.states.push(c.to);
      s.ats.push(h.at);
    }
  }
  let reversals = 0;
  const detail = [];
  for (const [bucket, s] of seq) {
    for (let i = 2; i < s.states.length; i++) {
      if (s.states[i] === s.states[i - 2]) {
        reversals += 1;
        detail.push({ bucket, back_to: s.states[i], span: s.ats[i] - s.ats[i - 2], at: s.ats[i] });
      }
    }
  }
  const totalChanges = [...seq.values()].reduce((a, s) => a + s.states.length - 1, 0);
  const fast = detail.filter((d) => d.span <= CHURN_SPAN);
  const churn = fast.filter((d) => d.back_to === "auto");
  const tightenings = fast.filter((d) => d.back_to === "human");
  const considered = detail.filter((d) => d.span > CHURN_SPAN);
  return { totalChanges, reversals, detail, churn, tightenings, considered };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const seeds = [20261205, 11, 777, 42, 98765, 31337];
  console.log(`\n  churn = a bucket back to a previous state within ${CHURN_SPAN} requests\n`);
  console.log("  seed        changes   churn  fast-tighten  considered  reverted?   per100");
  let totR = 0, totC = 0, totP = 0;
  for (const seed of seeds) {
    const r = runPrequential(makeStream({ seed }));   // evaluator RNG left at its default
    const c = churnOf(r.policy);
    totR += c.churn.length; totC += c.totalChanges; totP += r.per100;
    console.log(
      `  ${String(seed).padEnd(12)}${String(c.totalChanges).padStart(7)}${String(c.churn.length).padStart(8)}${String(c.tightenings.length).padStart(14)}${String(c.considered.length).padStart(12)}` +
      `${(r.policy.decide(DRIFT.bucket) === "human" ? "yes" : "NO").padStart(11)}   ${r.per100.toFixed(2).padStart(7)}`
    );
    for (const d of c.churn) {
      console.log(`      CHURN: ${d.bucket} back to "${d.back_to}" after only ${d.span} requests (at #${d.at})`);
    }
  }
  console.log(`\n  totals: ${totC} changes, ${totR} churn events, mean per100 ${(totP / seeds.length).toFixed(2)}\n`);
}
