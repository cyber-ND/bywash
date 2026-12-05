/**
 * The objective, in the units a reviewer cares about: minutes.
 *
 *   route to human   -> costs REVIEW_MINUTES of someone's time
 *   auto-advance     -> saves REVIEW_MINUTES if the review would have been a
 *                       rubber stamp; costs K x REVIEW_MINUTES if it would not.
 *
 * K is the asymmetry and it is the whole product. Default 10: letting one
 * request through that needed a human costs ten needless escalations.
 */
export const REVIEW_MINUTES = 6;
export const DEFAULT_K = 10;

/** Auto-advance is worth it only when p(needs human) < 1/K. */
export function autoAdvanceThreshold(k = DEFAULT_K) {
  return 1 / k;
}

/** Minutes gained (+) or lost (-) on one request, against "escalate everything". */
export function netMinutes({ routedToHuman, needsHuman }, k = DEFAULT_K) {
  if (routedToHuman) return 0;
  return needsHuman ? -k * REVIEW_MINUTES : REVIEW_MINUTES;
}

export function per100(totalMinutes, n) {
  return n === 0 ? 0 : (totalMinutes / n) * 100;
}
