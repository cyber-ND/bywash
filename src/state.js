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
    // The admin page shows what changed and when. Keep it bounded: an app that
    // grows one KVS value without limit eventually fails a write in production,
    // and the first symptom is the gate silently refusing to learn.
    history: policy.history.slice(-50),
  };
}

function fresh(reason) {
  const p = new Policy();
  p.restored = { ok: false, reason };
  return p;
}

const pairs = (x) => (Array.isArray(x) ? x : null);

export function deserialize(raw) {
  if (raw === undefined || raw === null) return fresh("nothing stored yet");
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
    p.history = history;
    p.restored = { ok: true, reason: null };
    return p;
  } catch (e) {
    return fresh(`stored state could not be read (${e.message}); starting over with every class on human review`);
  }
}

/** Defaults, exported so the admin page can show what it would reset to. */
export { DEFAULTS };
