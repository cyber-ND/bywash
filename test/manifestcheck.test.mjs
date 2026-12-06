import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { createRequire } from "node:module";
import { checkManifest } from "../src/manifestcheck.js";

const yaml = createRequire(import.meta.url)("js-yaml");
const SRC = readFileSync(new URL("../manifest.yml", import.meta.url), "utf8");
const load = () => yaml.load(SRC);
const fileExists = (p) => existsSync(new URL(`../${p}`, import.meta.url));

test("the real manifest is self-consistent", () => {
  assert.deepEqual(checkManifest(load(), { fileExists }), []);
});

/**
 * §6.3. A checker that has only ever returned "fine" is a decoration. Each case
 * breaks the real manifest the way a real edit would — a rename finished in one
 * place, a module added without its function — and asserts the checker notices.
 * If any of these starts passing, the checker has stopped working.
 */
const mutations = [
  ["a module points at a function that was renamed", (m) => {
    m.modules.function[0].key = "resolverV2";
  }, /names function "resolver", which is not defined/],

  ["a function is left behind after its module is removed", (m) => {
    m.modules.function.push({ key: "orphan", handler: "index.orphan" });
  }, /function "orphan" is defined but no module references it/],

  ["the admin page points at a resource that does not exist", (m) => {
    m.resources[0].key = "adminPage";
  }, /names resource "admin", which is not defined/],

  ["a resource path is renamed on disk but not in the manifest", (m) => {
    m.resources[0].path = "src/frontend/does-not-exist.jsx";
  }, /which does not exist/],

  ["the agent lists an action that does not exist", (m) => {
    m.modules["rovo:agent"][0].actions.push("bywash-explain");
  }, /lists action "bywash-explain", which is not defined/],

  ["the MCP server exposes a tool that does not exist", (m) => {
    m.modules["rovo:mcp"][0].tools.push("bywash-delete-everything");
  }, /lists tool "bywash-delete-everything", which is not defined/],

  ["the agent name goes over Atlassian's 30-character limit", (m) => {
    m.modules["rovo:agent"][0].name = "Bywash Adaptive Approval Gate Assistant";
  }, /name is 39 characters; the limit is 30/],

  ["an action loses the description the agent decides from", (m) => {
    delete m.modules.action[0].description;
  }, /has no description; the agent decides when to call it/],

  ["an action verb is a word Rovo does not accept", (m) => {
    m.modules.action[0].actionVerb = "READ";
  }, /actionVerb "READ", which is not one of/],

  ["an action input is given a type Rovo does not accept", (m) => {
    m.modules.action[0].inputs.amount.type = "float";
  }, /input "amount" has type "float"/],

  ["an action input stops saying whether it is required", (m) => {
    delete m.modules.action[0].inputs.amount.required;
  }, /input "amount" does not say whether it is required/],

  ["an action input loses its description", (m) => {
    delete m.modules.action[0].inputs.amount.description;
  }, /input "amount" has no description/],

  ["the storage scope is dropped while the app still writes to KVS", (m) => {
    m.permissions.scopes = m.permissions.scopes.filter((s) => s !== "storage:app");
  }, /missing storage:app/],

  ["app.rovo metadata is dropped while rovo:mcp is still declared", (m) => {
    delete m.app.rovo;
  }, /app.rovo metadata is missing/],

  ["a second rovo:mcp module is added", (m) => {
    m.modules["rovo:mcp"].push({ key: "second", name: "Second", tools: [] });
  }, /at most one rovo:mcp module/],

  ["the agent loses its prompt", (m) => {
    delete m.modules["rovo:agent"][0].prompt;
  }, /has no prompt/],

  // The five below are the limits `forge lint` rejected this manifest for.
  // Every one of them deploys as valid-looking YAML and is refused by
  // Atlassian, and not one is written in the manifest reference.
  ["an action description creeps over 255 characters", (m) => {
    m.modules.action[0].description = "x".repeat(256);
  }, /description is 256 characters; the limit is 255/],

  ["app.rovo.description goes over 100 characters", (m) => {
    m.app.rovo.description = "y".repeat(101);
  }, /app.rovo.description is 101 characters; the limit is 100/],

  ["app.rovo.tag goes over 8 characters", (m) => {
    m.app.rovo.tag = "approvals";
  }, /app.rovo.tag is 9 characters; the limit is 8/],

  ["app.rovo.keywords is emptied", (m) => {
    m.app.rovo.keywords = [];
  }, /app.rovo.keywords is missing or empty/],

  ["app.rovo carries a property Forge rejects", (m) => {
    m.app.rovo.summary = "the shape I guessed first, which forge lint refused";
  }, /app.rovo has property "summary", which Forge does not accept/],
];

for (const [name, breakIt, expected] of mutations) {
  test(`MUTATION: ${name}`, () => {
    const m = load();
    breakIt(m);
    const problems = checkManifest(m, { fileExists });
    assert.ok(
      problems.some((p) => expected.test(p)),
      `checker missed it. Expected ${expected}, got:\n  ${problems.join("\n  ") || "(nothing)"}`
    );
  });
}

test("every mutation above is actually a change to the manifest", () => {
  const base = JSON.stringify(load());
  for (const [name, breakIt] of mutations) {
    const m = load();
    breakIt(m);
    assert.notEqual(JSON.stringify(m), base, `"${name}" changed nothing — the test proves nothing`);
  }
});
