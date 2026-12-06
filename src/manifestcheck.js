/**
 * The checks `forge lint` would do for the parts I control, runnable before
 * anyone has an Atlassian account.
 *
 * It exists because every one of these mistakes deploys cleanly and fails at
 * runtime, in front of whoever is looking: a function key that no module
 * references, a resource path that was renamed, an action listed on the agent
 * that does not exist. A manifest is configuration, and configuration is the
 * part nobody tests.
 *
 * Returns a list of problems. Empty list means the manifest is self-consistent.
 * It cannot tell you Atlassian will accept it — only that it is not wrong in
 * the ways I can check without them.
 */
export function checkManifest(manifest, { fileExists } = {}) {
  const problems = [];
  const m = manifest?.modules ?? {};

  const functionKeys = new Set((m.function ?? []).map((f) => f.key));
  const actionKeys = new Set((m.action ?? []).map((a) => a.key));
  const resourceKeys = new Set((manifest?.resources ?? []).map((r) => r.key));

  const used = new Set();

  // Every module that names a function must name one that exists.
  for (const [moduleName, entries] of Object.entries(m)) {
    if (moduleName === "function") continue;
    for (const e of entries ?? []) {
      const fn = e.function ?? e.resolver?.function;
      if (fn) {
        used.add(fn);
        if (!functionKeys.has(fn)) {
          problems.push(`${moduleName} "${e.key}" names function "${fn}", which is not defined`);
        }
      }
      if (e.resource) {
        if (!resourceKeys.has(e.resource)) {
          problems.push(`${moduleName} "${e.key}" names resource "${e.resource}", which is not defined`);
        }
      }
    }
  }

  // A function nobody calls is dead weight at best and a rename that went half
  // way at worst.
  for (const k of functionKeys) {
    if (!used.has(k)) problems.push(`function "${k}" is defined but no module references it`);
  }

  // Agents and the MCP server may only list actions that exist.
  for (const agent of m["rovo:agent"] ?? []) {
    for (const a of agent.actions ?? []) {
      if (!actionKeys.has(a)) problems.push(`rovo:agent "${agent.key}" lists action "${a}", which is not defined`);
    }
    if ((agent.name ?? "").length > 30) {
      problems.push(`rovo:agent "${agent.key}" name is ${agent.name.length} characters; the limit is 30`);
    }
    if (!agent.prompt) problems.push(`rovo:agent "${agent.key}" has no prompt`);
  }

  for (const mcp of m["rovo:mcp"] ?? []) {
    for (const a of mcp.tools ?? []) {
      if (!actionKeys.has(a)) problems.push(`rovo:mcp "${mcp.key}" lists tool "${a}", which is not defined`);
    }
    if ((mcp.name ?? "").length > 30) {
      problems.push(`rovo:mcp "${mcp.key}" name is ${mcp.name.length} characters; the limit is 30`);
    }
  }
  if ((m["rovo:mcp"] ?? []).length > 1) problems.push("an app may declare at most one rovo:mcp module");

  // From 5 January 2027 an app with rovo:mcp must also carry app.rovo metadata.
  if ((m["rovo:mcp"] ?? []).length > 0 && !manifest?.app?.rovo) {
    problems.push("rovo:mcp is declared but app.rovo metadata is missing (required from 2027-01-05)");
  }

  // Length limits, every one of them learned from `forge lint` rejecting this
  // manifest rather than from the docs, which state none of them. The bundled
  // schema in @forge/manifest does not carry them either — the CLI validates
  // against a newer one it fetches — so these are written down here to stop the
  // same half hour being spent twice.
  const LIMITS = [
    ["action description", 255],
    ["app.rovo.description", 100],
    ["app.rovo.tag", 8],
    ["rovo:agent name", 30],
    ["rovo:mcp name", 30],
  ];
  const limit = (what) => LIMITS.find(([n]) => n === what)[1];

  const rovo = manifest?.app?.rovo;
  if (rovo) {
    if (typeof rovo.tag !== "string") problems.push("app.rovo.tag is missing");
    else if (rovo.tag.length > limit("app.rovo.tag")) {
      problems.push(`app.rovo.tag is ${rovo.tag.length} characters; the limit is ${limit("app.rovo.tag")}`);
    }
    if (typeof rovo.description !== "string") problems.push("app.rovo.description is missing");
    else if (rovo.description.length > limit("app.rovo.description")) {
      problems.push(`app.rovo.description is ${rovo.description.length} characters; the limit is ${limit("app.rovo.description")}`);
    }
    if (!Array.isArray(rovo.keywords) || rovo.keywords.length === 0) {
      problems.push("app.rovo.keywords is missing or empty");
    }
    for (const k of Object.keys(rovo)) {
      if (!["tag", "description", "keywords"].includes(k)) {
        problems.push(`app.rovo has property "${k}", which Forge does not accept`);
      }
    }
  }

  // Every action needs the fields Rovo uses to decide when to call it.
  for (const a of m.action ?? []) {
    if (!a.description) problems.push(`action "${a.key}" has no description; the agent decides when to call it from that text`);
    else if (a.description.length > 255) {
      problems.push(`action "${a.key}" description is ${a.description.length} characters; the limit is 255`);
    }
    if (!["GET", "CREATE", "UPDATE", "DELETE", "TRIGGER"].includes(a.actionVerb)) {
      problems.push(`action "${a.key}" has actionVerb "${a.actionVerb}", which is not one of GET, CREATE, UPDATE, DELETE, TRIGGER`);
    }
    if (a.inputs === undefined) problems.push(`action "${a.key}" has no inputs block (use {} if it takes none)`);
    for (const [name, i] of Object.entries(a.inputs ?? {})) {
      if (!["string", "integer", "number", "boolean"].includes(i.type)) {
        problems.push(`action "${a.key}" input "${name}" has type "${i.type}", which Rovo does not accept`);
      }
      if (i.required === undefined) problems.push(`action "${a.key}" input "${name}" does not say whether it is required`);
      if (!i.description) problems.push(`action "${a.key}" input "${name}" has no description`);
    }
    if (!a.key || a.key.length >= 64) problems.push(`action key "${a.key}" must be under 64 characters`);
  }

  // Writing to the key-value store without the scope fails at runtime only.
  const scopes = new Set(manifest?.permissions?.scopes ?? []);
  if (!scopes.has("storage:app")) {
    problems.push("permissions.scopes is missing storage:app, which the key-value store requires");
  }

  // Resource paths that do not exist deploy and then render nothing.
  if (fileExists) {
    for (const r of manifest?.resources ?? []) {
      if (!fileExists(r.path)) problems.push(`resource "${r.key}" points at "${r.path}", which does not exist`);
    }
  }

  return problems;
}
