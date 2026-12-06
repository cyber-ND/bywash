import { Policy, wilsonUpper } from "./policy.js";
import { bucketOf } from "./buckets.js";
import { autoAdvanceThreshold, REVIEW_MINUTES } from "./costs.js";
import { serialize, deserialize } from "./state.js";

export const STATE_KEY = "bywash-policy";
export const PROMOTE_EVERY = 25; // live traffic is slower than a benchmark stream

/**
 * The live gate. Everything here is pure except `store`, which is any object
 * with async get(key) / set(key, value) — Forge's kvs in production, a Map in
 * the tests. The engine itself is untouched: policy.js is the same file the
 * benchmarks and the published numbers run on. If the shipped gate and the
 * measured gate were two codebases, the measurement would be about the other one.
 */

export async function loadPolicy(store) {
  return deserialize(await store.get(STATE_KEY));
}

export async function savePolicy(store, policy) {
  await store.set(STATE_KEY, serialize(policy));
}

/**
 * The decision, with the arithmetic that produced it.
 *
 * Nothing here is generated text. The Rovo agent is handed these numbers and
 * asked to put them in a sentence; it is never asked what the decision was.
 * A model that can invent the verdict is a model that can invent a clean bill
 * of health for a request nobody checked.
 */
export function explainDecision(policy, req) {
  const bucket = bucketOf(req);
  const c = policy.counts.get(bucket) ?? { n: 0, s: 0 };
  const threshold = autoAdvanceThreshold(policy.opts.k);
  const upper = wilsonUpper(c.s, c.n, policy.opts.z);
  const decision = policy.decide(bucket);

  let reason;
  if (c.n === 0) {
    reason = "no reviews recorded for this class yet, so it goes to a human";
  } else if (c.n < policy.opts.minEvidence && decision === "human") {
    reason =
      `only ${c.n} reviews recorded (${policy.opts.minEvidence} needed), ` +
      `so it goes to a human however good they look`;
  } else if (decision === "auto") {
    reason =
      `${c.s} of the last ${c.n} reviews of this class needed a person; ` +
      `the 95% worst case is ${pct(upper)}, under the ${pct(threshold)} that ` +
      `makes a review worth its own cost at K=${policy.opts.k}`;
  } else {
    reason =
      `${c.s} of ${c.n} reviews of this class needed a person; ` +
      `the 95% worst case is ${pct(upper)}, at or above the ${pct(threshold)} line`;
  }

  return {
    bucket,
    decision,
    policyVersion: policy.version,
    // Both forms on purpose. The raw floats are for anything that computes;
    // the formatted strings are for the Rovo agent, which is told never to
    // round the numbers it is given. Handing it 0.07362090507674098 and also
    // forbidding it to round means it prints that, which is exactly what the
    // first deployed agent did. The instruction was right; the data was wrong.
    evidence: {
      n: c.n,
      needed: c.s,
      wilsonUpper: upper,
      wilsonUpperPct: pct(upper),
      threshold,
      thresholdPct: pct(threshold),
      k: policy.opts.k,
    },
    reason,
    // What it costs to be wrong, in the units the admin actually feels.
    stake: {
      savedIfStamped: REVIEW_MINUTES,
      lostIfMissed: policy.opts.k * REVIEW_MINUTES,
    },
  };
}

function pct(x) {
  return `${(x * 100).toFixed(1)}%`;
}

/**
 * Record what a reviewer actually did, and let the policy reconsider.
 *
 * Only called when a human really looked. A request the gate auto-advanced
 * teaches it nothing — that is the whole difficulty, and the audit sample is
 * the only reason drift is ever noticed.
 */
export async function recordOutcome(store, req, neededHuman) {
  const policy = await loadPolicy(store);
  const bucket = bucketOf(req);
  policy.observe(bucket, neededHuman);

  const total = [...policy.counts.values()].reduce((a, c) => a + c.n, 0);
  const change = total % PROMOTE_EVERY === 0 ? policy.maybePromote(total) : null;

  await savePolicy(store, policy);
  return { bucket, observations: policy.counts.get(bucket), change, policyVersion: policy.version };
}

/** Everything the admin page needs about the live policy, in one read. */
export function policyReport(policy) {
  const threshold = autoAdvanceThreshold(policy.opts.k);
  const rows = [...policy.counts.entries()]
    .map(([bucket, c]) => ({
      bucket,
      n: c.n,
      needed: c.s,
      observedRate: c.n ? c.s / c.n : null,
      wilsonUpper: wilsonUpper(c.s, c.n, policy.opts.z),
      decision: policy.decide(bucket),
    }))
    .sort((a, b) => b.n - a.n);

  return {
    version: policy.version,
    // If the stored state could not be read, the table below is a fresh gate,
    // not a learned one. The admin page says so rather than looking normal.
    restored: policy.restored ?? { ok: true, reason: null },
    threshold,
    opts: policy.opts,
    totalObservations: rows.reduce((a, r) => a + r.n, 0),
    autoCount: rows.filter((r) => r.decision === "auto").length,
    humanCount: rows.filter((r) => r.decision === "human").length,
    guards: {
      looseningsRefused: policy.rejectedPromotions,
      cooldownBlocks: policy.cooldownBlocks,
    },
    rows,
    history: policy.history.slice(-15).reverse(),
  };
}

/** A fresh gate, for the reset button. */
export async function resetPolicy(store, opts = {}) {
  const p = new Policy(opts);
  await savePolicy(store, p);
  return p;
}
