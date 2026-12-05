# What went wrong while building this

Kept deliberately. A correction is more credible than never having erred, and it
is the only part of a submission that cannot be faked.

## The audit rate I shipped was worse than doing nothing

I picked `DEFAULT_AUDIT_RATE = 0.08` because 8% sounded like a reasonable spot
check. I did not benchmark it. Then I swept it across six independent streams:

| audit rate | mean net min/100 | noticed the drift |
|---|---|---|
| 5% | **-20.2** | 3 of 6 |
| 8% | **-3.5** | 6 of 6 |
| 12% | +12.6 | 6 of 6 |
| 16% | +18.2 | 6 of 6 |
| **20%** | **+29.8** | 6 of 6 |
| 25% | +18.4 | 6 of 6 |
| 40% | +16.4 | 6 of 6 |

My default sat on the wrong side of zero, one notch above a cliff: below 8% the
gate never notices the drift at all. Changing it to 20% took the headline figure
from +12.15 to +38.95 — a 3x swing from a constant I had never measured.

This is the §6.5 scar from the playbook repeating: *a measurement of a
configuration you never deploy measures nothing.* `bin/sweep.mjs` now **fails with
exit code 1** if the best rate ever stops matching the shipped one.

Honest caveat on the replacement: 20% has the best mean but a standard deviation
of 17.4, while 16% scores +18.2 with an sd of 6.9. 20% wins on average and is
more volatile. One stream in six does far worse than the mean at every rate.

## A mutation test that asserted the wrong thing

I wrote a test asserting that a higher audit rate must *lower* the score, on the
reasoning that auditing costs reviewer time. It failed: 50% audit scored +13.40
against 2%'s -56.95.

The assertion was wrong, not the code. In a world that drifts, auditing is not a
cost — it is what buys the ability to notice. The test was replaced with one that
can actually catch the bug it was aiming at: audit **everything**, and the honest
saving must then be exactly zero, because a human saw every request. If the
accounting ever credited an audited request as a saving, that comes out positive.

## The first lane count was wrong by 4x

Day 1 reported 390 repos in the Software Teams lane. The regex matched `jira`,
which 356 of 479 repos mention. Recounted on domain words only: 91. The direction
held — Software Teams really is the crowded one — but the number was fiction.

## The report named the wrong bucket

The "it took N requests to notice" line took the first reverted bucket in
chronological order, which was an unrelated flip-flop 50 requests after the
drift. The real answer was 800 requests on the drifted bucket. The line now
tracks the drift bucket by name.

## What is still weak

- **The policy churns.** Around the drift, `expense|<1k|new` flips auto -> human ->
  auto within 750 requests. The promotion guard tolerates it because each step
  looked better in isolation. There is no hysteresis.
- **The stream is synthetic.** Every number here comes from a seeded generator
  with a hand-written latent table. It is a faithful test of the mechanism and
  not evidence about any real approval queue.
- **The hand baseline nearly matches the learned policy when nothing changes**:
  +65.17 against +73.33 pre-drift. The learned gate earns its keep only when the
  world moves. Saying so first is cheaper than being caught.
