import { autoAdvanceThreshold, REVIEW_MINUTES, DEFAULT_K } from "./costs.js";

/**
 * Wilson score upper bound on a proportion.
 * Bounded in [0,1] by construction, so it cannot run away — the uncapped-ratio
 * trap that took ANNEAL's output to 0.0% everywhere.
 */
export function wilsonUpper(successes, n, z = 1.96) {
  if (n === 0) return 1;
  const p = successes / n;
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const centre = p + z2 / (2 * n);
  const margin = z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n));
  const upper = (centre + margin) / denom;
  return Math.min(1, Math.max(0, upper));
}

export const DEFAULTS = {
  k: DEFAULT_K,
  minEvidence: 40,     // never auto-advance a class on thinner evidence than this
  z: 1.96,             // 95% pessimism
  promoteMarginPct: 5, // a successor must beat the incumbent by this much
};

export class Policy {
  constructor(opts = {}) {
    this.opts = { ...DEFAULTS, ...opts };
    this.counts = new Map();        // bucket -> { n, s }
    this.table = new Map();         // bucket -> 'auto' | 'human'  (the LIVE policy)
    this.version = 1;
    this.history = [];              // every promotion, with its diff
    this.rejectedPromotions = 0;    // times the guard said no
  }

  _c(bucket) {
    if (!this.counts.has(bucket)) this.counts.set(bucket, { n: 0, s: 0 });
    return this.counts.get(bucket);
  }

  /** Record a human's verdict. Only called when a human actually looked. */
  observe(bucket, needsHuman) {
    const c = this._c(bucket);
    c.n += 1;
    if (needsHuman) c.s += 1;
  }

  /** The live decision. Unseen or thin buckets go to a human. */
  decide(bucket) {
    return this.table.get(bucket) ?? "human";
  }

  /** Derive what the policy WOULD be from the evidence so far. */
  candidateTable() {
    const t = new Map();
    const thr = autoAdvanceThreshold(this.opts.k);
    for (const [bucket, c] of this.counts) {
      const enoughEvidence = c.n >= this.opts.minEvidence;
      const safe = wilsonUpper(c.s, c.n, this.opts.z) < thr;
      t.set(bucket, enoughEvidence && safe ? "auto" : "human");
    }
    return t;
  }

  /**
   * Estimated net minutes per 100 requests if `table` were applied to the
   * evidence seen so far. Uses observed rates, so it is an in-sample estimate —
   * used ONLY to compare two candidate tables, never reported as a result.
   */
  estimatedBenefit(table) {
    let minutes = 0;
    let n = 0;
    for (const [bucket, c] of this.counts) {
      n += c.n;
      if (table.get(bucket) !== "auto") continue;
      const needed = c.s;
      const stamped = c.n - needed;
      minutes += stamped * REVIEW_MINUTES - needed * this.opts.k * REVIEW_MINUTES;
    }
    return n === 0 ? 0 : (minutes / n) * 100;
  }

  /**
   * The guard. A successor replaces the incumbent only if it is clearly better.
   * Returns the diff if promoted, else null.
   */
  maybePromote(at) {
    const candidate = this.candidateTable();
    const incumbentScore = this.estimatedBenefit(this.table);
    const candidateScore = this.estimatedBenefit(candidate);

    const improvement = candidateScore - incumbentScore;
    const required = Math.abs(incumbentScore) * (this.opts.promoteMarginPct / 100);
    const clearlyBetter = improvement > Math.max(required, 1e-9);

    if (!clearlyBetter) {
      this.rejectedPromotions += 1;
      return null;
    }

    const changes = [];
    const buckets = new Set([...this.table.keys(), ...candidate.keys()]);
    for (const b of buckets) {
      const from = this.table.get(b) ?? "human";
      const to = candidate.get(b) ?? "human";
      if (from !== to) changes.push({ bucket: b, from, to });
    }
    if (changes.length === 0) {
      this.rejectedPromotions += 1;
      return null;
    }

    this.table = candidate;
    this.version += 1;
    const entry = { at, version: this.version, changes, incumbentScore, candidateScore };
    this.history.push(entry);
    return entry;
  }

  /** Human-readable snapshot, for the before/after panel. */
  snapshot() {
    return {
      version: this.version,
      auto: [...this.table.entries()].filter(([, v]) => v === "auto").map(([b]) => b).sort(),
      human: [...this.table.entries()].filter(([, v]) => v === "human").map(([b]) => b).sort(),
    };
  }
}
