/**
 * A request class. The policy is learned per bucket, so bucket cardinality is
 * the knob that trades evidence-per-bucket against expressiveness.
 */
export const AMOUNT_BANDS = [
  { name: "<1k", max: 1_000 },
  { name: "1k-5k", max: 5_000 },
  { name: "5k-25k", max: 25_000 },
  { name: "25k-100k", max: 100_000 },
  { name: ">100k", max: Infinity },
];

export function amountBand(amount) {
  for (const b of AMOUNT_BANDS) if (amount < b.max) return b.name;
  return AMOUNT_BANDS[AMOUNT_BANDS.length - 1].name;
}

export function bucketOf(req) {
  return `${req.type}|${amountBand(req.amount)}|${req.vendorKnown ? "known" : "new"}`;
}
