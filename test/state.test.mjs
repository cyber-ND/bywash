import test from "node:test";
import assert from "node:assert/strict";

import { serialize, deserialize } from "../src/state.js";
import { Policy } from "../src/policy.js";
import { makeStream } from "../src/stream.js";
import { runPrequential } from "../src/evaluate.js";

/**
 * On Forge the policy lives in the key-value store, so it round-trips through
 * JSON between every single invocation. Policy holds Maps, and JSON.stringify
 * turns a Map into {} without raising anything. A gate that silently forgot
 * everything would behave exactly like a new install: no crash, no log, no
 * failing smoke test. These are the tests for that.
 */

function learned(n = 4000) {
  return runPrequential(makeStream({ n, driftAt: n }), {}).policy;
}

test("a learned policy survives the trip through storage intact", () => {
  const before = learned();
  const after = deserialize(JSON.parse(JSON.stringify(serialize(before))));

  assert.equal(after.version, before.version);
  assert.deepEqual(after.snapshot(), before.snapshot());
  assert.equal(after.counts.size, before.counts.size);
  for (const [bucket, c] of before.counts) {
    assert.deepEqual(after.counts.get(bucket), c, `counts differ for ${bucket}`);
  }
});

test("the restored policy decides every bucket the same way", () => {
  const before = learned();
  const after = deserialize(JSON.parse(JSON.stringify(serialize(before))));
  let autos = 0;
  for (const bucket of before.counts.keys()) {
    assert.equal(after.decide(bucket), before.decide(bucket), `decision differs for ${bucket}`);
    if (before.decide(bucket) === "auto") autos += 1;
  }
  // If the fixture taught it nothing, the assertion above is vacuous.
  assert.ok(autos > 0, "fixture must contain at least one auto-advancing bucket");
});

test("the restored policy keeps learning from where it left off", () => {
  const before = learned();
  const after = deserialize(JSON.parse(JSON.stringify(serialize(before))));
  const bucket = [...before.counts.keys()][0];
  const n = before.counts.get(bucket).n;

  after.observe(bucket, true);
  assert.equal(after.counts.get(bucket).n, n + 1, "restored counts must continue, not restart");
});

test("the cooldown ledger survives, so a reverted bucket cannot come straight back", () => {
  const p = new Policy();
  p.revertedAtN.set("access|<1k|known", 412);
  const after = deserialize(JSON.parse(JSON.stringify(serialize(p))));
  assert.equal(after.revertedAtN.get("access|<1k|known"), 412);
});

test("history is bounded, so one KVS value cannot grow until a write fails", () => {
  const p = new Policy();
  for (let i = 0; i < 400; i++) p.history.push({ at: i, version: i, changes: [] });
  assert.equal(serialize(p).history.length, 50);
  assert.equal(serialize(p).history.at(-1).version, 399, "it must keep the newest, not the oldest");
});

test("an unreadable or absent stored value yields a fresh gate, not a broken one", () => {
  for (const bad of [undefined, null, {}, { stateVersion: 99 }, "nonsense"]) {
    const p = deserialize(bad);
    assert.equal(p.decide("anything"), "human", `${JSON.stringify(bad)} must fall back to human`);
    assert.equal(p.counts.size, 0);
  }
});

/* ------------------------------------------------------------- mutations */
/**
 * §6.3: a checker nobody has seen fail is not a checker. Each case below breaks
 * serialization the way a plausible edit would, and asserts the tests above
 * would have caught it.
 */

test("MUTATION: serializing counts as a bare Map loses everything, and is caught", () => {
  const before = learned();
  const broken = { ...serialize(before), counts: before.counts }; // the classic
  const after = deserialize(JSON.parse(JSON.stringify(broken)));
  assert.equal(after.counts.size, 0, "JSON.stringify(Map) is {} — this is the trap");
  assert.notDeepEqual(after.snapshot(), before.snapshot());
});

test("MUTATION: dropping the table loses every learned decision, and is caught", () => {
  const before = learned();
  const broken = { ...serialize(before), table: [] };
  const after = deserialize(JSON.parse(JSON.stringify(broken)));
  let differs = false;
  for (const bucket of before.counts.keys()) {
    if (after.decide(bucket) !== before.decide(bucket)) differs = true;
  }
  assert.ok(differs, "a dropped table must change at least one decision");
});

test("MUTATION: dropping the cooldown ledger lets a reverted bucket return early", () => {
  const p = new Policy();
  p.revertedAtN.set("b", 412);
  const broken = { ...serialize(p), revertedAtN: [] };
  const after = deserialize(JSON.parse(JSON.stringify(broken)));
  assert.equal(after.revertedAtN.get("b"), undefined);
});

test("a failed restore is announced, not disguised as a fresh install", () => {
  const silent = [];
  for (const bad of [{ stateVersion: 1, counts: {} }, { stateVersion: 99 }, "nonsense"]) {
    const p = deserialize(bad);
    assert.equal(p.counts.size, 0);
    if (p.restored?.ok !== false || !p.restored?.reason) silent.push(JSON.stringify(bad));
  }
  assert.deepEqual(silent, [], "a gate that forgot everything must say why; these did not");
});

test("an install with nothing stored yet is normal, not a failure", () => {
  // The first deployed build showed a red "could not be read" banner on every
  // fresh install. An empty gate is how every install starts.
  for (const empty of [undefined, null]) {
    const p = deserialize(empty);
    assert.equal(p.restored.ok, true, "an empty install must not report a failure");
    assert.equal(p.restored.everStored, false);
    assert.equal(p.decide("anything"), "human");
  }
});

test("a restore that really failed is still announced", () => {
  const p = deserialize({ stateVersion: 1, counts: {} });
  assert.equal(p.restored.ok, false);
  assert.ok(p.restored.reason, "a lost policy must say why");
  assert.equal(p.restored.everStored, true, "something was there; that is the alarming part");
});

test("a good restore does not cry wolf", () => {
  const before = learned(1200);
  const after = deserialize(JSON.parse(JSON.stringify(serialize(before))));
  assert.equal(after.restored.ok, true);
  assert.equal(after.restored.reason, null);
});
