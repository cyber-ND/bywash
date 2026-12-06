#!/usr/bin/env node
import { readFileSync, existsSync } from "node:fs";
import { createRequire } from "node:module";
import { checkManifest } from "../src/manifestcheck.js";

const yaml = createRequire(import.meta.url)("js-yaml");
const manifest = yaml.load(readFileSync(new URL("../manifest.yml", import.meta.url), "utf8"));
const problems = checkManifest(manifest, {
  fileExists: (p) => existsSync(new URL(`../${p}`, import.meta.url)),
});

if (problems.length === 0) {
  console.log("manifest.yml: self-consistent (this is not forge lint; it cannot tell you Atlassian will accept it)");
  process.exit(0);
}
console.error(`manifest.yml: ${problems.length} problem(s)`);
for (const p of problems) console.error(`  - ${p}`);
process.exit(1);
