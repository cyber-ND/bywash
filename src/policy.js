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

/**
 * The share of auto-advanced requests sent to a person anyway.
 *
 * This is not a benchmark knob. A class the gate auto-advances is a class it
 * stops seeing, so without this the gate's evidence about that class freezes
 * at the moment it stopped looking and nothing can ever correct it.
 * test/evaluate.test.mjs holds the proof: at 0 the drift is never noticed, on
 * any seed, forever. The live gate shipped at 0 for its first deployment —
 * see LEARNING.md.
 */
export const DEFAULT_AUDIT_RATE = 0.2; // §6.5: benchmarked across 24 seeds, see bin/sweep.mjs

export const DEFAULTS = {
  k: DEFAULT_K,
  auditRate: DEFAULT_AUDIT_RATE,
  minEvidence: 40,     // never auto-advance a class on thinner evidence than this
  z: 1.96,             // 95% pessimism
  promoteMarginPct: 5, // a successor must beat the incumbent by this much (relative)
  promoteMinGain: 10, // ...and by at least this many net minutes per 100 (absolute).
                       // A relative margin alone is meaningless from a cold start,
                       // where the incumbent scores 0 and 5% of 0 is 0.
                       // At 1.0 this guard NEVER fired across 24 streams — it was
                       // decoration. At 10 it refuses ~9 loosenings per stream for
                       // no measurable loss of value: a policy change an admin has
                       // to read is not worth under 10 minutes per 100 requests.

  // Hysteresis, deliberately ASYMMETRIC. Loosening a gate is the dangerous
  // direction, so it needs more confidence than holding it loose. Tightening is
  // the safe direction and fires immediately — safety is never delayed.
  enterFactor: 0.95,         // to go human -> auto, beat threshold x 0.95
  cooldownObservations: 150, // after a revert, a bucket must earn its way back
};

export class Policy {
  constructor(opts = {}) {
    this.opts = { ...DEFAULTS, ...opts };
    this.counts = new Map();        // bucket -> { n, s }
    this.table = new Map();         // bucket -> 'auto' | 'human'  (the LIVE policy)
    this.version = 1;
    this.history = [];              // every promotion, with its diff
    this.rejectedPromotions = 0;    // times the guard said no
    this.revertedAtN = new Map();   // bucket -> observations it had when reverted
    this.cooldownBlocks = 0;        // times the cooldown held a bucket back
    // Set when a policy is fabricated from the simulator rather than learned
    // from reviewers. It is persisted and it travels: a demo that cannot be
    // told apart from real history is a demo that lies to the next person.
    this.seeded = null;
    this.auditObservations = 0;     // of the observations below, how many the
                                    // gate asked for itself rather than being
                                    // handed. If this is 0 on a gate with auto
                                    // classes, the loop is not turning.
  }

  totalObservations() {
    let n = 0;
    for (const c of this.counts.values()) n += c.n;
    return n;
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

  /**
   * Derive what the policy WOULD be from the evidence so far.
   *
   * Two thresholds, not one. A bucket already on "auto" stays there until the
   * evidence crosses the full threshold; a bucket on "human" must clear a
   * stricter bar to be loosened. That gap is what stops a class sitting near the
   * line from flipping back and forth.
   */
  candidateTable() {
    const t = new Map();
    const exitThr = autoAdvanceThreshold(this.opts.k);          // auto -> human
    const enterThr = exitThr * this.opts.enterFactor;           // human -> auto
    for (const [bucket, c] of this.counts) {
      const current = this.table.get(bucket) ?? "human";
      const u = wilsonUpper(c.s, c.n, this.opts.z);

      if (current === "auto") {
        // Tightening is immediate. Never make safety wait.
        t.set(bucket, u >= exitThr ? "human" : "auto");
        continue;
      }

      const enoughEvidence = c.n >= this.opts.minEvidence;
      const clearlySafe = u < enterThr;
      const revertedAt = this.revertedAtN.get(bucket);
      const cooled = revertedAt === undefined || c.n - revertedAt >= this.opts.cooldownObservations;
      if (enoughEvidence && clearlySafe && !cooled) this.cooldownBlocks += 1;

      t.set(bucket, enoughEvidence && clearlySafe && cooled ? "auto" : "human");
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
   * The guard.
   *
   * It governs LOOSENING only. A tightening — auto back to human — is a safety
   * move and is applied unconditionally.
   *
   * The scar: the first version ran one benefit comparison over the whole table,
   * and refused to revert a bucket that had just gone bad, because
   * `estimatedBenefit` scores a bucket on its entire history. 200 good reviews
   * drowned out the 15 bad ones that had already crossed the threshold. A guard
   * that can block the protective move is worse than no guard. It survived
   * because the benchmark drift was large enough to swamp the history, so no
   * stream ever showed it.
   */
  maybePromote(at) {
    const candidate = this.candidateTable();
    const applied = [];

    // 1. Tightenings, always, no questions asked.
    const safe = new Map(this.table);
    for (const [bucket, want] of candidate) {
      const from = this.table.get(bucket) ?? "human";
      if (from === "auto" && want === "human") {
        safe.set(bucket, "human");
        applied.push({ bucket, from, to: "human" });
        this.revertedAtN.set(bucket, this.counts.get(bucket)?.n ?? 0);
      }
    }

    // 2. Loosenings, only if the whole table is then clearly better.
    const loosenings = [];
    const withLoosenings = new Map(safe);
    for (const [bucket, want] of candidate) {
      const from = safe.get(bucket) ?? "human";
      if (from === "human" && want === "auto") {
        withLoosenings.set(bucket, "auto");
        loosenings.push({ bucket, from, to: "auto" });
      }
    }

    let loosened = false;
    if (loosenings.length > 0) {
      const safeScore = this.estimatedBenefit(safe);
      const looseScore = this.estimatedBenefit(withLoosenings);
      const relative = Math.abs(safeScore) * (this.opts.promoteMarginPct / 100);
      const required = Math.max(relative, this.opts.promoteMinGain);
      if (looseScore - safeScore > required) {
        loosened = true;
        applied.push(...loosenings);
      } else {
        this.rejectedPromotions += 1;
      }
    }

    if (applied.length === 0) return null;

    this.table = loosened ? withLoosenings : safe;
    this.version += 1;
    const entry = {
      at,
      version: this.version,
      changes: applied,
      tightenings: applied.filter((c) => c.to === "human").length,
      loosenings: applied.filter((c) => c.to === "auto").length,
    };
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
