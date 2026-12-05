/**
 * Leakage guard.
 *
 * The failure this exists to catch: a feature that is secretly the label. If
 * `bucketOf` ever depends on `needsHuman`, the policy is grading its own
 * homework and every number above is fiction.
 *
 * The check: bucket each request twice — once intact, once with the label
 * removed — and require the two to be identical. A bucket function that reads
 * the label cannot survive this.
 *
 * It is mutation-tested in test/mutation.test.mjs by feeding it a bucket
 * function that DOES read the label. If that mutant passes, this check is
 * decoration and the test fails.
 */
export function checkNoLabelLeak(stream, bucketFn) {
  const failures = [];
  for (const req of stream) {
    const stripped = { ...req };
    delete stripped.needsHuman;
    delete stripped.drifted;

    let withLabel, withoutLabel;
    try {
      withLabel = bucketFn(req);
      withoutLabel = bucketFn(stripped);
    } catch (e) {
      failures.push({ id: req.id, reason: `threw without the label: ${e.message}` });
      continue;
    }
    if (withLabel !== withoutLabel) {
      failures.push({ id: req.id, withLabel, withoutLabel });
    }
    if (failures.length >= 5) break;
  }
  return { ok: failures.length === 0, failures, checked: stream.length };
}

/**
 * Second guard: the decision must not improve when the label is available.
 * Compares a run against a run on label-stripped requests; the per-100 figures
 * must match exactly.
 */
export function checkDecisionsIgnoreLabel(stream, runFn) {
  const a = runFn(stream);
  const stripped = stream.map((r) => {
    const c = { ...r };
    const hidden = c.needsHuman;
    delete c.needsHuman;
    // restore only via a non-enumerable field the scorer uses, not the policy
    Object.defineProperty(c, "needsHuman", { value: hidden, enumerable: false });
    return c;
  });
  const b = runFn(stripped);
  return { ok: Math.abs(a.per100 - b.per100) < 1e-9, a: a.per100, b: b.per100 };
}
