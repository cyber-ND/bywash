import test from "node:test";
import assert from "node:assert/strict";
import { interopDefault } from "../src/interop.js";

/**
 * The deployed app died on its first invocation because webpack handed
 * `import Resolver from "@forge/resolver"` the namespace object instead of the
 * class, while Node handed over the class. Every local test passed. These
 * assert the unwrap copes with both shapes, and with the shapes that would
 * make it silently wrong.
 */

class FakeResolver {
  constructor() { this.defined = []; }
  define(k) { this.defined.push(k); return this; }
}

test("Node's shape: the import is already the constructor", () => {
  assert.equal(interopDefault(FakeResolver), FakeResolver);
  assert.ok(new (interopDefault(FakeResolver))() instanceof FakeResolver);
});

test("webpack's shape: a namespace object carrying .default", () => {
  const ns = { __esModule: true, default: FakeResolver, makeResolver: () => {} };
  assert.equal(interopDefault(ns), FakeResolver);
  assert.ok(new (interopDefault(ns))() instanceof FakeResolver);
});

test("both shapes produce a working resolver, which is the only thing that matters", () => {
  for (const shape of [FakeResolver, { __esModule: true, default: FakeResolver }]) {
    const R = interopDefault(shape);
    const r = new R();
    r.define("getPolicy").define("simulate");
    assert.deepEqual(r.defined, ["getPolicy", "simulate"]);
  }
});

test("a module with no default is passed straight through", () => {
  const plain = { kvs: {} };
  assert.equal(interopDefault(plain), plain);
});

test("REGRESSION: the real @forge/resolver unwraps to something constructible", async () => {
  const mod = (await import("@forge/resolver")).default;
  const R = interopDefault(mod);
  assert.equal(typeof R, "function", "whatever this runtime hands us must be constructible");
  assert.doesNotThrow(() => new R());
});

test("MUTATION: returning the namespace unchanged is not constructible", () => {
  const ns = { __esModule: true, default: FakeResolver };
  assert.throws(() => new ns(), TypeError, "this is the exact failure the deploy hit");
});
