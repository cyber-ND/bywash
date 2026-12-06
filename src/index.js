import ResolverModule from "@forge/resolver";
import { kvs } from "@forge/kvs";
import { interopDefault } from "./interop.js";

import {
  loadPolicy,
  savePolicy,
  explainDecision,
  recordOutcome,
  policyReport,
  resetPolicy,
} from "./gate.js";
import { makeStream, DRIFT, TYPES } from "./stream.js";
import { runPrequential, runHeldOut, runBaseline, DEFAULT_AUDIT_RATE } from "./evaluate.js";
import { AMOUNT_BANDS } from "./buckets.js";
import { DEFAULT_K } from "./costs.js";

/**
 * Forge's kvs behind the two-method interface src/gate.js expects, so the gate
 * logic is testable against a Map and never imports anything Forge-shaped.
 */
const store = {
  get: (key) => kvs.get(key),
  set: (key, value) => kvs.set(key, value),
};

/**
 * Inputs arrive from an LLM, so none of them are trusted.
 *
 * REFUSING is the point. The first version coerced: an unrecognised type
 * became "procurement", an unparseable amount became 0 (band "<1k"), anything
 * non-boolean became false. So an agent asking about `type: "purchase"` got a
 * confident, evidence-backed answer about a different class — and
 * bywash-record wrote that reviewer's verdict into the wrong class's
 * counters, where it would go on affecting real decisions forever. A gate
 * that quietly answers a question nobody asked is worse than one that says no.
 */
function normalizeRequest(input = {}) {
  const problems = [];
  if (!TYPES.includes(input.type)) {
    problems.push(`type must be one of ${TYPES.join(", ")} — got ${JSON.stringify(input?.type)}`);
  }
  const amount = Number(input.amount);
  if (!Number.isFinite(amount) || amount < 0) {
    problems.push(`amount must be a number of dollars, 0 or more — got ${JSON.stringify(input?.amount)}`);
  }
  let vendorKnown;
  if (typeof input.vendorKnown === "boolean") vendorKnown = input.vendorKnown;
  else if (input.vendorKnown === "true") vendorKnown = true;
  else if (input.vendorKnown === "false") vendorKnown = false;
  else problems.push(`vendorKnown must be true or false — got ${JSON.stringify(input?.vendorKnown)}`);

  if (problems.length) return { ok: false, problems };
  return { ok: true, req: { type: input.type, amount, vendorKnown, requestId: input.requestId } };
}

/** What an action returns instead of guessing. */
function refuse(problems) {
  return {
    error: "The gate cannot answer this request as given.",
    problems,
    note:
      "Do not retry with a guess at the missing value, and do not describe " +
      "this as a decision. Ask the person for the exact value.",
  };
}

// ---------------------------------------------------------------- admin page

// See src/interop.js: webpack and Node disagree about this import.
const Resolver = interopDefault(ResolverModule);
const resolver = new Resolver();

resolver.define("getPolicy", async () => {
  const policy = await loadPolicy(store);
  return policyReport(policy);
});

resolver.define("resetPolicy", async () => {
  const policy = await resetPolicy(store);
  return policyReport(policy);
});

/**
 * The dials. Both re-run the real engine on the real stream — the same
 * evaluate.js the published numbers come from, not a simplified copy that
 * happens to draw a nicer curve. 12,000 requests take about 12ms, so this is
 * an ordinary resolver call, not a job.
 */
resolver.define("simulate", async ({ payload }) => {
  const k = clamp(payload?.k, 2, 25, DEFAULT_K);
  const auditRate = clamp(payload?.auditRate, 0, 1, DEFAULT_AUDIT_RATE);
  const n = 12000;
  const driftAt = 7200;

  const stream = makeStream({ n, driftAt });
  const live = runPrequential(stream, { k, auditRate });
  const frozen = runHeldOut(stream, { k, auditRate, splitAt: 0.5 });
  const hand = runBaseline(stream, { k });

  return {
    settings: { k, auditRate, n, driftAt, threshold: 1 / k },
    drift: { at: driftAt, ...DRIFT },
    live: summarize(live),
    frozen: summarize(frozen),
    hand: summarize(hand),
    floor: { label: "escalate everything", per100: 0, misses: 0 },
    // LineChart truncates decimals to integers, so every plotted series is an
    // integer on purpose. Minutes per 100 are rounded and labelled as rounded;
    // misses and auto-share-as-percent are integers already.
    curve: live.curve.map((w) => [
      w.upTo,
      Math.round(w.per100),
      w.misses,
      Math.round(w.autoShare * 100),
      w.version,
    ]),
  };
});

function summarize(r) {
  return {
    label: r.label,
    per100: r.per100,
    misses: r.tally.misses,
    routed: r.tally.routed,
    autoAdvanced: r.tally.autoAdvanced,
    audited: r.tally.audited,
    n: r.tally.n,
    concentration: r.concentration,
    version: r.policy?.version ?? r.frozenVersion ?? null,
  };
}

/**
 * NaN-safe on purpose. `Math.min(hi, Math.max(lo, NaN))` is NaN, and a NaN
 * audit rate makes every `rand() < rate` false — so the gate silently stops
 * auditing and nothing anywhere says so. A clamp that passes NaN through is
 * not a clamp.
 */
function clamp(x, lo, hi, fallback = lo) {
  // null is "not supplied", not zero. Number(null) is 0, which is finite, so
  // a missing audit rate would have clamped to "never audit" and said nothing.
  if (x === null || x === undefined || x === "") return fallback;
  const n = Number(x);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(hi, Math.max(lo, n));
}

/** Try one request against the live policy, without recording anything. */
resolver.define("tryRequest", async ({ payload }) => {
  const parsed = normalizeRequest(payload);
  if (!parsed.ok) return refuse(parsed.problems);
  const policy = await loadPolicy(store);
  return explainDecision(policy, parsed.req);
});

/** Record a reviewer verdict against the live policy. */
resolver.define("recordVerdict", async ({ payload }) => {
  const req = normalizeRequest(payload);
  const result = await recordOutcome(store, req, Boolean(payload?.neededHuman));
  const policy = await loadPolicy(store);
  return { ...result, report: policyReport(policy) };
});

/**
 * Seed the live policy from the simulated stream, so a judge opening a fresh
 * install sees a gate that has learned something. Labelled as simulated
 * everywhere it appears: a demo that cannot be told apart from real history is
 * a demo that lies.
 */
resolver.define("seedFromSimulation", async ({ payload }) => {
  const upTo = clamp(payload?.upTo, 100, 12000, 7200);
  const auditRate = clamp(payload?.auditRate, 0, 1, DEFAULT_AUDIT_RATE);
  const k = clamp(payload?.k, 1, 100, DEFAULT_K);
  const stream = makeStream({ n: 12000, driftAt: 7200 }).slice(0, upTo);
  // k goes in. Without it the button seeded a K=10 gate while the panel above
  // it showed the K the user had actually dialled in.
  const run = runPrequential(stream, { auditRate, k });
  // Carry the simulated run's audit count onto the policy. Without this a
  // freshly seeded gate reported "0 reviews came back from the audit sample,
  // so these classes are running unwatched" about a run in which the sample
  // did the work — true of the counter, false about the gate, and alarming in
  // the wrong direction. The benchmark tallies audits; the Policy object did
  // not, so the number was lost on the way across.
  run.policy.auditObservations = run.tally.audited;
  run.policy.seeded = { simulated: true, upTo, auditRate, k, at: new Date().toISOString() };
  await savePolicy(store, run.policy);
  return {
    seededFrom: upTo,
    simulated: true,
    driftIncluded: upTo > 7200,
    report: policyReport(run.policy),
  };
});

resolver.define("meta", async () => ({
  types: TYPES,
  bands: AMOUNT_BANDS.map((b) => b.name),
  drift: DRIFT,
}));

export const handler = resolver.getDefinitions();

// ------------------------------------------------------- Rovo actions / MCP

export async function decideRequest(payload) {
  const parsed = normalizeRequest(payload);
  if (!parsed.ok) return refuse(parsed.problems);
  const policy = await loadPolicy(store);
  const out = explainDecision(policy, parsed.req);
  return {
    request: parsed.req,
    ...out,
    note:
      "These numbers come from the gate's own counters. Quote them; do not " +
      "estimate, round or restate the decision in your own terms." +
      (out.audited
        ? " This one is an audit sample: the class is auto-advanced and this " +
          "request was drawn to go to a person anyway. Say that plainly — it " +
          "is not a judgement that this request looks risky."
        : ""),
  };
}

export async function recordReviewOutcome(payload) {
  const parsed = normalizeRequest(payload);
  if (!parsed.ok) return refuse(parsed.problems);
  if (typeof payload?.neededHuman !== "boolean") {
    return refuse([`neededHuman must be true or false — got ${JSON.stringify(payload?.neededHuman)}`]);
  }
  const neededHuman = payload.neededHuman;
  const req = parsed.req;
  const result = await recordOutcome(store, req, neededHuman);
  return {
    request: req,
    neededHuman,
    // This tool CHANGES what the gate will decide for everyone. The agent is
    // the one calling it, so every result says so out loud.
    wrote: "This changed the gate's evidence for this class.",
    audited: result.audited,
    bucket: result.bucket,
    observations: result.observations,
    policyVersion: result.policyVersion,
    policyChanged: result.change
      ? {
          version: result.change.version,
          tightenings: result.change.tightenings,
          loosenings: result.change.loosenings,
          changes: result.change.changes,
        }
      : null,
  };
}

export async function describePolicy() {
  const policy = await loadPolicy(store);
  const r = policyReport(policy);
  return {
    version: r.version,
    autoAdvancing: r.rows.filter((x) => x.decision === "auto").map((x) => x.bucket),
    totalObservations: r.totalObservations,
    threshold: r.threshold,
    lastChanges: r.history.slice(0, 5),
    guards: r.guards,
    audit: r.audit,
    // Loud, first, and impossible to leave out of a summary.
    ...(r.seeded
      ? {
          WARNING:
            `This policy was NOT learned from reviewers. It was generated from ` +
            `${r.seeded.upTo} simulated requests on ${r.seeded.at}. Every count ` +
            `below is fiction. Say so before anything else, in any answer that ` +
            `uses these numbers.`,
          seeded: r.seeded,
        }
      : {}),
    note:
      "A class on 'auto' is a class the gate has stopped seeing, except for " +
      "the audited sample. Drift there is noticed only through that sample, " +
      "so if audit.observations is 0 while classes are on 'auto', the gate is " +
      "not learning about them at all and its confidence is stale.",
  };
}
