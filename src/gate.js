import { Policy, wilsonUpper } from "./policy.js";
import { bucketOf } from "./buckets.js";
import { autoAdvanceThreshold, REVIEW_MINUTES } from "./costs.js";
import { serialize, deserialize } from "./state.js";

export const STATE_KEY = "bywash-policy";
export const PROMOTE_EVERY = 250; // the cadence every published number was measured at

/**
 * Which auto-advanced requests go to a person anyway.
 *
 * Deterministic in the request, not random. `bywash-decide` is a read-only
 * tool an agent may call twice about the same request, and a gate that said
 * "auto" and then "send it to a human" to the same question is a gate nobody
 * trusts. Hashing means the same request always gets the same answer, while
 * across a population of different requests the share sampled is the rate.
 *
 * Pass a stable `requestId` and the sample follows the request. Without one it
 * follows the request's own fields, which is weaker — two identical requests
 * are one draw — and is why the id is worth passing.
 */
export function auditDraw(req) {
  const key =
    req?.requestId != null
      ? String(req.requestId)
      : `${req?.type}|${req?.amount}|${req?.vendorKnown}`;
  let h = 2166136261;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  // FNV-1a alone diffuses its low bits badly, and request ids are sequential.
  // Without this finalizer the first 200 ids of "R-0", "R-1", ... all landed
  // above the rate: a freshly deployed gate audited NOTHING for its first few
  // hundred requests, which is exactly when its evidence is thinnest. Caught by
  // the test below, not by reading the code. Murmur3's avalanche fixes it.
  h ^= h >>> 16;
  h = Math.imul(h, 2246822507);
  h ^= h >>> 13;
  h = Math.imul(h, 3266489909);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/** Would this request be pulled into the audit sample, given the live policy? */
export function isAudited(policy, req) {
  const bucket = bucketOf(req);
  if ((policy.table.get(bucket) ?? "human") !== "auto") return false;
  return auditDraw(req) < policy.opts.auditRate;
}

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
  const classDecision = policy.decide(bucket);

  // The audit sample. A class on 'auto' stops producing evidence, so the gate
  // keeps buying some: this request goes to a person even though its class
  // would be waved through. The first deployed build had no such path, which
  // made the live gate the auditRate=0 configuration that test/evaluate.test.mjs
  // proves never notices drift. The benchmark had the loop; the product did not.
  const audited = classDecision === "auto" && auditDraw(req) < policy.opts.auditRate;
  const decision = audited ? "human" : classDecision;

  let reason;
  if (audited) {
    reason =
      `this class is auto-advanced, but this request is in the ` +
      `${pct(policy.opts.auditRate)} audit sample, so it goes to a person ` +
      `anyway. That is routine and says nothing about this request: it is how ` +
      `the gate keeps learning about a class it has stopped seeing`;
  } else if (c.n === 0) {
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
    // What the class is set to, apart from the sample. An auto class that
    // routed this one request is not a class the gate has turned off.
    classDecision,
    audited,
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
  // Whether this came from the audit sample is the gate's own arithmetic, from
  // the same draw that routed it. Asking the caller would mean trusting an LLM
  // to classify the evidence it is submitting.
  const audited = isAudited(policy, req);
  policy.observe(bucket, neededHuman);
  if (audited) policy.auditObservations += 1;

  const total = [...policy.counts.values()].reduce((a, c) => a + c.n, 0);
  const change = total % PROMOTE_EVERY === 0 ? policy.maybePromote(total) : null;

  await savePolicy(store, policy);
  return {
    bucket,
    audited,
    observations: policy.counts.get(bucket),
    change,
    policyVersion: policy.version,
  };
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
    // null on a real gate. An object here means every row below is fiction.
    seeded: policy.seeded ?? null,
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
      // Promotion ATTEMPTS blocked by a cooldown, not distinct buckets: one
      // bucket in cooldown counts once per attempt. Named for what it counts.
      cooldownBlockedAttempts: policy.cooldownBlocks,
    },
    audit: {
      rate: policy.opts.auditRate,
      observations: policy.auditObservations,
      // Of everything the gate has learned, how much it had to ask for. On a
      // gate with auto classes this sitting at 0 means the loop is not turning.
      share: policy.totalObservations() ? policy.auditObservations / policy.totalObservations() : 0,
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
