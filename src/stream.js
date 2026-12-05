import { mulberry32, pick } from "./rng.js";
import { amountBand } from "./buckets.js";

export const TYPES = ["procurement", "contract", "access", "expense", "budget"];

/**
 * Latent probability that a human review will be SUBSTANTIVE (edited, questioned
 * or rejected) rather than a rubber stamp. The system never sees this table —
 * it only ever sees outcomes of reviews that actually happened.
 */
export const LATENT = {
  procurement: { "<1k": 0.03, "1k-5k": 0.08, "5k-25k": 0.30, "25k-100k": 0.62, ">100k": 0.93 },
  contract:    { "<1k": 0.12, "1k-5k": 0.22, "5k-25k": 0.45, "25k-100k": 0.70, ">100k": 0.95 },
  access:      { "<1k": 0.05, "1k-5k": 0.05, "5k-25k": 0.05, "25k-100k": 0.05, ">100k": 0.05 },
  expense:     { "<1k": 0.02, "1k-5k": 0.06, "5k-25k": 0.25, "25k-100k": 0.55, ">100k": 0.90 },
  budget:      { "<1k": 0.10, "1k-5k": 0.18, "5k-25k": 0.35, "25k-100k": 0.65, ">100k": 0.92 },
};

/** A new vendor is riskier; a known one is not. */
const NEW_VENDOR_LIFT = 0.06;

/**
 * THE DRIFT. At `driftAt` a security incident changes the rules: low-value
 * access requests from known systems now need a human look. By then the gate
 * will have auto-advanced that bucket for thousands of requests on an observed
 * 4.6% rate. It has to notice, and change its mind, through audit sampling
 * alone — because a bucket it auto-advances is a bucket it stops seeing.
 */
export const DRIFT = {
  bucket: "access|<1k|known",
  newP: 0.55,
  describe: "security incident: low-value access requests now need review",
};

function amountFor(rand, type) {
  const scale = { procurement: 4_000, contract: 30_000, access: 500, expense: 900, budget: 20_000 }[type];
  // lognormal-ish, heavy tail
  const u = Math.max(1e-9, rand());
  return Math.round(scale * Math.exp(1.25 * (Math.log(u / (1 - u)) / 2)));
}

export function latentP(type, band, vendorKnown, drifted) {
  const key = `${type}|${band}|${vendorKnown ? "known" : "new"}`;
  if (drifted && key === DRIFT.bucket) return DRIFT.newP;
  const base = LATENT[type][band];
  return Math.min(0.99, base + (vendorKnown ? 0 : NEW_VENDOR_LIFT));
}

/**
 * A deterministic stream. Same seed, same requests, same hidden labels, on any
 * machine. `needsHuman` is the ground truth and is NOT shown to the policy
 * unless a human actually reviews that request.
 */
export function makeStream({ n = 12000, seed = 20261205, driftAt = 7200 } = {}) {
  const rand = mulberry32(seed);
  const out = [];
  for (let i = 0; i < n; i++) {
    const type = pick(rand, TYPES);
    const amount = amountFor(rand, type);
    const vendorKnown = rand() > (type === "procurement" ? 0.45 : 0.3);
    const band = amountBand(amount);
    const drifted = i >= driftAt;
    const p = latentP(type, band, vendorKnown, drifted);
    out.push({
      id: i,
      type,
      amount,
      vendorKnown,
      band,
      needsHuman: rand() < p,
      drifted,
    });
  }
  return out;
}
