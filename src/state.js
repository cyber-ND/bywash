import { Policy, DEFAULTS } from "./policy.js";

/**
 * The live policy has to survive a round trip through JSON, because on Forge it
 * lives in the key-value store between invocations and nothing is in memory.
 *
 * Policy holds Maps. JSON.stringify turns a Map into `{}` WITHOUT ERROR. A
 * silent reset to an empty table does not crash, does not log, and does not
 * fail a smoke test: the gate simply routes everything to a human again and
 * quietly forgets every lesson it has learned. The round-trip test in
 * test/state.test.mjs exists for exactly that failure, and the mutation test
 * beside it deletes a field to prove the test would notice.
 */
export const STATE_VERSION = 1;

export function serialize(policy) {
  return {
    stateVersion: STATE_VERSION,
    version: policy.version,
    opts: policy.opts,
    counts: [...policy.counts.entries()].map(([b, c]) => [b, c.n, c.s]),
    table: [...policy.table.entries()],
    revertedAtN: [...policy.revertedAtN.entries()],
    rejectedPromotions: policy.rejectedPromotions,
    cooldownBlocks: policy.cooldownBlocks,
    auditObservations: policy.auditObservations,
    // Must be stored. The first build returned "simulated: true" in the
    // resolver's reply and wrote none of it, so the banner lived in React
    // state and died on reload — while the Rovo tool went on reporting 5,978
    // fabricated observations as what reviewers actually did.
    seeded: policy.seeded,
    // The admin page shows what changed and when. Keep it bounded: an app that
    // grows one KVS value without limit eventually fails a write in production,
    // and the first symptom is the gate silently refusing to learn.
    history: policy.history.slice(-50),
  };
}

/**
 * A gate with no stored state is not a broken gate.
 *
 * The first deployed build reported "the stored policy could not be read" in
 * red on every fresh install, because it treated "nothing there yet" as a
 * failed restore. Those are different events and only one of them should
 * alarm anybody: an empty gate is how every install starts, while an
 * unreadable one means learning was lost. Crying wolf on day one teaches an
 * admin to ignore the banner that matters.
 */
function blank() {
  const p = new Policy();
  p.restored = { ok: true, reason: null, everStored: false };
  return p;
}

function fresh(reason) {
  const p = new Policy();
  p.restored = { ok: false, reason, everStored: true };
  return p;
}

const pairs = (x) => (Array.isArray(x) ? x : null);

export function deserialize(raw) {
  if (raw === undefined || raw === null) return blank();
  if (typeof raw !== "object") return fresh("stored value is not an object");
  if (raw.stateVersion !== STATE_VERSION) {
    return fresh(`stored state is version ${raw.stateVersion ?? "unknown"}, this app writes version ${STATE_VERSION}`);
  }

  // Every field is checked for shape, not trusted. A stored value that came
  // from a buggy build, a half-finished migration or a hand edit must not take
  // the gate down — and must not quietly look like a fresh install either.
  // Forgetting everything in silence is the failure this whole module exists
  // to prevent, so a fallback always says why.
  const counts = pairs(raw.counts);
  const table = pairs(raw.table);
  const reverted = pairs(raw.revertedAtN);
  const history = pairs(raw.history);
  if (!counts || !table || !reverted || !history) {
    return fresh("stored state is malformed; starting over with every class on human review");
  }

  try {
    const p = new Policy(raw.opts ?? {});
    p.version = Number.isFinite(raw.version) ? raw.version : 1;
    p.counts = new Map(counts.map(([b, n, s]) => [b, { n: Number(n) || 0, s: Number(s) || 0 }]));
    p.table = new Map(table.filter(([, v]) => v === "auto" || v === "human"));
    p.revertedAtN = new Map(reverted);
    p.rejectedPromotions = Number(raw.rejectedPromotions) || 0;
    p.cooldownBlocks = Number(raw.cooldownBlocks) || 0;
    // Added after the first deployment, so state written by that build has no
    // such field. 0 is the true value there: that build never audited anything.
    // Not a version bump — an absent counter defaults correctly, and bumping
    // would throw away a real gate's learning to add a number.
    p.auditObservations = Number(raw.auditObservations) || 0;
    p.seeded = raw.seeded && typeof raw.seeded === "object" ? raw.seeded : null;
    p.history = history;
    p.restored = { ok: true, reason: null, everStored: true };
    return p;
  } catch (e) {
    return fresh(`stored state could not be read (${e.message}); starting over with every class on human review`);
  }
}

/** Defaults, exported so the admin page can show what it would reset to. */
export { DEFAULTS };
