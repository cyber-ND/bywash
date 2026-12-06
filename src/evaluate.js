import { Policy, DEFAULT_AUDIT_RATE } from "./policy.js";
import { bucketOf } from "./buckets.js";
import { netMinutes, per100, DEFAULT_K } from "./costs.js";
import { mulberry32 } from "./rng.js";

/**
 * A bucket the gate auto-advances is a bucket it stops seeing. Audit sampling is
 * the only reason drift is ever noticed — and it costs real reviewer time, which
 * is charged honestly below (an audited request saves nothing).
 *
 * One constant, defined in policy.js, used by both the benchmark and the live
 * gate. Two copies of this number is how the measured rate and the shipped rate
 * drift apart without anybody noticing.
 */
export { DEFAULT_AUDIT_RATE } from "./policy.js";

function emptyTally() {
  return { n: 0, autoAdvanced: 0, audited: 0, routed: 0, misses: 0, minutes: 0 };
}

/**
 * PREQUENTIAL (streaming). Every request judged by the policy that was live when
 * it arrived. This is what the system actually did.
 */
export function runPrequential(stream, opts = {}) {
  const {
    k = DEFAULT_K,
    auditRate = DEFAULT_AUDIT_RATE,
    promoteEvery = 250,
    seed = 7,
    windowSize = 1000,
    ...policyOpts
  } = opts;

  const policy = new Policy({ k, ...policyOpts });
  const rand = mulberry32(seed);
  const tally = emptyTally();
  const perBucketMiss = new Map();
  const curve = [];
  let win = emptyTally();

  for (const req of stream) {
    const bucket = bucketOf(req);
    const says = policy.decide(bucket);
    const audited = says === "auto" && rand() < auditRate;
    const sawAHuman = says === "human" || audited;

    if (sawAHuman) policy.observe(bucket, req.needsHuman);

    const m = netMinutes({ routedToHuman: sawAHuman, needsHuman: req.needsHuman }, k);
    const missed = !sawAHuman && req.needsHuman;

    for (const t of [tally, win]) {
      t.n += 1;
      t.minutes += m;
      if (sawAHuman) t.routed += 1; else t.autoAdvanced += 1;
      if (audited) t.audited += 1;
      if (missed) t.misses += 1;
    }
    if (missed) perBucketMiss.set(bucket, (perBucketMiss.get(bucket) ?? 0) + 1);

    if (req.id > 0 && req.id % promoteEvery === 0) policy.maybePromote(req.id);

    if (win.n >= windowSize) {
      curve.push({
        upTo: req.id + 1,
        version: policy.version,
        per100: per100(win.minutes, win.n),
        misses: win.misses,
        autoShare: win.autoAdvanced / win.n,
      });
      win = emptyTally();
    }
  }
  if (win.n > 0) {
    curve.push({
      upTo: stream.length,
      version: policy.version,
      per100: per100(win.minutes, win.n),
      misses: win.misses,
      autoShare: win.autoAdvanced / win.n,
    });
  }

  return {
    label: "prequential",
    per100: per100(tally.minutes, tally.n),
    tally,
    curve,
    policy,
    concentration: concentrationOf(perBucketMiss, tally.misses),
  };
}

/**
 * HELD OUT. Learn on the first `splitAt` fraction, freeze the policy, then score
 * the remainder with learning switched off.
 */
export function runHeldOut(stream, opts = {}) {
  const { splitAt = 0.5, k = DEFAULT_K } = opts;
  const cut = Math.floor(stream.length * splitAt);
  const trained = runPrequential(stream.slice(0, cut), opts);
  const frozen = trained.policy;

  const tally = emptyTally();
  const perBucketMiss = new Map();
  for (const req of stream.slice(cut)) {
    const bucket = bucketOf(req);
    const sawAHuman = frozen.decide(bucket) === "human";
    const m = netMinutes({ routedToHuman: sawAHuman, needsHuman: req.needsHuman }, k);
    tally.n += 1;
    tally.minutes += m;
    if (sawAHuman) tally.routed += 1; else tally.autoAdvanced += 1;
    if (!sawAHuman && req.needsHuman) {
      tally.misses += 1;
      perBucketMiss.set(bucket, (perBucketMiss.get(bucket) ?? 0) + 1);
    }
  }
  return {
    label: "held-out",
    per100: per100(tally.minutes, tally.n),
    tally,
    frozenVersion: frozen.version,
    concentration: concentrationOf(perBucketMiss, tally.misses),
  };
}

/**
 * THE HAND BASELINE. One literal, the rule an admin actually writes.
 * Published next to the learned result, especially when it wins.
 */
export function runBaseline(stream, opts = {}) {
  const { k = DEFAULT_K, threshold = 1000 } = opts;
  const { name = `auto-advance if amount < $${threshold}` } = opts;
  const tally = emptyTally();
  const perBucketMiss = new Map();
  for (const req of stream) {
    const sawAHuman = !(req.amount < threshold);
    const m = netMinutes({ routedToHuman: sawAHuman, needsHuman: req.needsHuman }, k);
    tally.n += 1;
    tally.minutes += m;
    if (sawAHuman) tally.routed += 1; else tally.autoAdvanced += 1;
    if (!sawAHuman && req.needsHuman) {
      tally.misses += 1;
      const b = bucketOf(req);
      perBucketMiss.set(b, (perBucketMiss.get(b) ?? 0) + 1);
    }
  }
  return {
    label: `baseline: ${name}`,
    per100: per100(tally.minutes, tally.n),
    tally,
    concentration: concentrationOf(perBucketMiss, tally.misses),
  };
}

/** Where the failures land. A number over a skewed window must say so. */
export function concentrationOf(perBucketMiss, totalMisses) {
  if (!totalMisses) return { top: null, share: 0, spread: 0 };
  const rows = [...perBucketMiss.entries()].sort((a, b) => b[1] - a[1]);
  return {
    top: rows[0][0],
    topCount: rows[0][1],
    share: rows[0][1] / totalMisses,
    spread: rows.length,
    rows: rows.slice(0, 5),
  };
}
