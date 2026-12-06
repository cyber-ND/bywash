import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { execFileSync } from "node:child_process";

const FRONTEND = "src/frontend/admin.jsx";
const BACKEND = "src/index.js";
const jsx = readFileSync(FRONTEND, "utf8");
const backend = readFileSync(BACKEND, "utf8");

/**
 * The admin page is the one part of this app that no unit test can run: it
 * renders inside Jira, against a package whose component names I do not
 * control. Every mistake here deploys cleanly and shows the judge a blank
 * panel. These three checks are what can be verified from here.
 */

/* ------------------------------------------- 1. the JSX actually parses */

test("the admin page is syntactically valid JSX", () => {
  // esbuild parses and discards; it is not the Forge bundler, so this proves
  // the file is parseable, not that Forge will accept everything in it.
  execFileSync("node_modules/.bin/esbuild", [FRONTEND, "--loader:.jsx=jsx", "--outfile=/dev/null"], {
    stdio: ["ignore", "ignore", "pipe"],
  });
});

/* --------------------- 2. every component imported really exists in UI Kit */

function uiKitExports() {
  const seen = new Set();
  const names = new Set();
  (function walk(file) {
    if (!existsSync(file) || seen.has(file)) return;
    seen.add(file);
    const src = readFileSync(file, "utf8");
    for (const m of src.matchAll(/export\s+declare\s+(?:const|function|class)\s+([A-Za-z0-9_]+)/g)) names.add(m[1]);
    for (const m of src.matchAll(/export\s+\{([^}]*)\}/g)) {
      for (const part of m[1].split(",")) {
        const t = part.trim().split(/\s+as\s+/).pop().trim();
        if (/^[A-Za-z0-9_]+$/.test(t)) names.add(t);
      }
    }
    for (const m of src.matchAll(/export\s+\*\s+from\s+['"](\.[^'"]+)['"]/g)) {
      const base = resolve(dirname(file), m[1]);
      walk(base + ".d.ts");
      walk(base + "/index.d.ts");
    }
  })("node_modules/@forge/react/out/index.d.ts");
  return names;
}

function importedComponents() {
  const m = jsx.match(/import\s+ForgeReconciler\s*,\s*\{([\s\S]*?)\}\s*from\s*["']@forge\/react["']/);
  assert.ok(m, "could not find the @forge/react import in the admin page");
  return m[1].split(",").map((s) => s.trim()).filter(Boolean);
}

test("every UI Kit component the admin page imports exists in the installed @forge/react", () => {
  const available = uiKitExports();
  assert.ok(available.size > 50, "could not read UI Kit's exports; this check would pass vacuously");
  const missing = importedComponents().filter((c) => !available.has(c));
  assert.deepEqual(missing, [], `these do not exist in @forge/react and would render nothing: ${missing.join(", ")}`);
});

test("MUTATION: a component that does not exist is caught", () => {
  const available = uiKitExports();
  // The real trap: Atlaskit spells it Textfield, React spells it TextField.
  assert.ok(!available.has("TextField"), "TextField should not exist — Textfield does");
  assert.ok(available.has("Textfield"));
  assert.ok(!available.has("NotARealComponent"));
});

/* ------------- 3. every resolver the page calls is one the backend defines */

test("every invoke() in the admin page has a matching resolver.define()", () => {
  const called = [...jsx.matchAll(/invoke\(\s*["']([^"']+)["']/g)].map((m) => m[1]);
  const defined = new Set([...backend.matchAll(/resolver\.define\(\s*["']([^"']+)["']/g)].map((m) => m[1]));

  assert.ok(called.length >= 5, `expected the page to call several resolvers, found ${called.length}`);
  const missing = [...new Set(called)].filter((c) => !defined.has(c));
  assert.deepEqual(missing, [], `the page calls resolvers that do not exist: ${missing.join(", ")}`);
});

test("every resolver the backend defines is reachable from the page", () => {
  const called = new Set([...jsx.matchAll(/invoke\(\s*["']([^"']+)["']/g)].map((m) => m[1]));
  const defined = [...backend.matchAll(/resolver\.define\(\s*["']([^"']+)["']/g)].map((m) => m[1]);
  const unreachable = defined.filter((d) => !called.has(d));
  assert.deepEqual(unreachable, [], `defined but never called — a rename finished halfway: ${unreachable.join(", ")}`);
});

test("MUTATION: a renamed resolver is caught from either side", () => {
  const defined = new Set([...backend.matchAll(/resolver\.define\(\s*["']([^"']+)["']/g)].map((m) => m[1]));
  assert.ok(defined.has("simulate"));
  assert.ok(!defined.has("simulateV2"), "guards against this test rotting silently");
  const brokenPage = jsx.replace('invoke("simulate"', 'invoke("simulateV2"');
  const called = [...brokenPage.matchAll(/invoke\(\s*["']([^"']+)["']/g)].map((m) => m[1]);
  assert.ok(called.includes("simulateV2") && !defined.has("simulateV2"), "the check above would flag this");
});

/* ---------------------- every handler the manifest names is really exported */

test("every function handler the manifest names is exported by src/index.js", () => {
  const manifest = readFileSync("manifest.yml", "utf8");
  const handlers = [...manifest.matchAll(/handler:\s*index\.([A-Za-z0-9_]+)/g)].map((m) => m[1]);
  assert.ok(handlers.length >= 4, `expected several handlers, found ${handlers.length}`);
  for (const h of handlers) {
    const exported =
      new RegExp(`export\\s+(?:async\\s+)?function\\s+${h}\\b`).test(backend) ||
      new RegExp(`export\\s+const\\s+${h}\\b`).test(backend);
    assert.ok(exported, `manifest names index.${h}, but src/index.js does not export it`);
  }
});

test("MUTATION: a handler the manifest names but the code lost is caught", () => {
  const h = "describePolicy";
  assert.ok(new RegExp(`export\\s+async\\s+function\\s+${h}\\b`).test(backend));
  const brokenBackend = backend.replace(`export async function ${h}`, `async function ${h}`);
  assert.ok(!new RegExp(`export\\s+(?:async\\s+)?function\\s+${h}\\b`).test(brokenBackend));
});
