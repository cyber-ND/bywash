/**
 * Unwrap a CommonJS default export.
 *
 * `@forge/resolver` is CommonJS with `__esModule: true` and the class on
 * `.default`. This package is `"type": "module"`, and Forge bundles with
 * webpack. Node's own interop hands `import Resolver from "@forge/resolver"`
 * the class, so it works locally and in every test. Webpack's hands back the
 * namespace object, so the deployed app died on its first invocation with
 * `TypeError: out_namespaceObject is not a constructor` — at module scope,
 * which takes down every resolver and every action at once.
 *
 * Nothing local could have caught it: the bug is a disagreement between two
 * bundlers about a package neither of them owns. So this takes whichever shape
 * it is handed.
 */
export function interopDefault(mod) {
  if (typeof mod === "function") return mod; // already the constructor
  return mod?.default ?? mod;                // namespace object: unwrap it
}
