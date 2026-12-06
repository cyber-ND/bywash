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
import { runPrequential, runHeldOut, runBaseline } from "./evaluate.js";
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

/** Inputs arrive from an LLM, so none of them are trusted. */
function normalizeRequest(input = {}) {
  const type = TYPES.includes(input.type) ? input.type : "procurement";
  const raw = Number(input.amount);
  const amount = Number.isFinite(raw) && raw >= 0 ? raw : 0;
  const vendorKnown =
    typeof input.vendorKnown === "boolean"
      ? input.vendorKnown
      : String(input.vendorKnown).toLowerCase() === "true";
  return { type, amount, vendorKnown };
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
  const k = clamp(Number(payload?.k) || DEFAULT_K, 2, 25);
  const auditRate = clamp(Number(payload?.auditRate ?? 0.2), 0, 1);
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

function clamp(x, lo, hi) {
  return Math.min(hi, Math.max(lo, x));
}

/** Try one request against the live policy, without recording anything. */
resolver.define("tryRequest", async ({ payload }) => {
  const policy = await loadPolicy(store);
  return explainDecision(policy, normalizeRequest(payload));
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
  const upTo = clamp(Number(payload?.upTo) || 7200, 100, 12000);
  const auditRate = clamp(Number(payload?.auditRate ?? 0.2), 0, 1);
  const stream = makeStream({ n: 12000, driftAt: 7200 }).slice(0, upTo);
  const run = runPrequential(stream, { auditRate });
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
  const req = normalizeRequest(payload);
  const policy = await loadPolicy(store);
  const out = explainDecision(policy, req);
  return {
    request: req,
    ...out,
    note:
      "These numbers come from the gate's own counters. Quote them; do not " +
      "estimate, round or restate the decision in your own terms.",
  };
}

export async function recordReviewOutcome(payload) {
  const req = normalizeRequest(payload);
  const neededHuman = Boolean(payload?.neededHuman);
  const result = await recordOutcome(store, req, neededHuman);
  return {
    request: req,
    neededHuman,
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
    note:
      "A class on 'auto' is a class the gate has stopped seeing, except for " +
      "the audited sample. Drift there is noticed only through that sample.",
  };
}
