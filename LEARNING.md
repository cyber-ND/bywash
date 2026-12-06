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

## The churn fix, and the three defects it uncovered

Fixing the churn was supposed to be a small change. It found three real bugs.

### 1. My first fix made things worse, and I nearly shipped it

Asymmetric hysteresis: a stricter bar to loosen a gate, immediate reverting to
tighten one. I set the entry bar at 0.8x the threshold. Churn went 3 -> 2 and the
mean dropped from **+30.33 to +16.38**. A grid search over `enterFactor` x
`cooldown` showed the entry bar was doing all the damage and almost none of the
work: anything below 0.95 cost roughly half the value. Shipped 0.95.

### 2. The promotion guard refused a safety revert

Constructing a test for the cooldown, the revert never happened. `maybePromote`
compared whole-table benefit, and `estimatedBenefit` scores a bucket over its
entire history — so 200 good reviews drowned out the 15 bad ones that had already
crossed the threshold. **The guard meant to protect was blocking the protective
move.**

It survived because every benchmark drift was large and sustained enough to swamp
the history, so no stream ever exhibited it. Only a hand-built case found it.

Fixed by splitting the guard: tightenings apply unconditionally, loosenings must
clear the margin. That alone took prequential from **+38.95 to +45.40** and
misses from 120 to 88 — the drift window went from -109.80 to -1.80.

### 3. The margin guard had never fired

After the split, the report read "refused 0 times". The old count of 41 was no-op
calls, not refusals. Swept across 24 streams at the shipped setting: **zero
refusals, ever.** It was decoration, exactly the thing §6.3 warns about.

Raising `promoteMinGain` from 1.0 to 10 makes it refuse ~9 loosenings per stream
at no measurable cost (31.1 -> 31.06). There are now regression tests asserting
both this guard and the cooldown are observed firing on the benchmark.

### And the churn metric was measuring the wrong thing

It counted any fast reversal. But reverting to "human" quickly is the gate
tightening, which the asymmetric design deliberately permits at any time —
delaying it would delay safety. Only a fast return to **"auto"** is the harmful
oscillation. Both are still reported, so the choice is visible rather than buried
in a definition.

### The audit-rate benchmark was overfitted to six streams

With the learner changed, `bin/sweep.mjs` flagged a mismatch and named 5% as the
new best. On 24 streams instead of 6, 5% has a mean of 21.2 and a **worst case of
-45.6**, while 16-20% sits at 31-32 with a worst case around +12. The 6-seed
answer was noise. The sweep now runs 24 streams and accepts any rate within one
standard deviation of the best, rather than chasing the maximum of a small sample.

### Where it stands

| | before | after |
|---|---|---|
| prequential (seed 20261205) | +38.95 | **+45.40** | 
| misses | 120 | **88** |
| worst window at the drift | -109.80 | **-1.80** |
| time to notice the drift | 800 requests | **550** |
| loosening oscillations (6 streams) | 3 | **0** |
| guards observed firing | 1 of 3 | **3 of 3** |

## Wrapping it as a Forge app

### I broke the machine's Node installing a Node

The Forge CLI wants `^22.23.4 || ^24.22.1 || >=26.12.1`; this Mac had 26.7.0.
I ran `brew install node@24`, which was keg-only and therefore "safe". It
upgraded `simdjson` as a dependency, and the existing `node` binary was linked
against the old one. Every `node` command on the machine died with a dyld error
until I ran `brew reinstall node`.

That repair pulled node 26.14.0 — which is above 26.12.1, so the blocker I had
installed node@24 to work around no longer existed. The install was unnecessary
and the breakage it caused is what fixed the problem.

The lesson is not "don't use brew". It is that **keg-only describes the formula,
not its dependencies**. A package that promises not to touch your PATH can still
upgrade a shared library out from under something already installed.

### Four defects the Forge wrapper's own tests found

**1. `JSON.stringify(new Map())` is `{}`, and nothing complains.**

The policy holds its counts and its table in Maps. On Forge it lives in the
key-value store, so it round-trips through JSON between every invocation. Had I
serialized it naively, every request would have been met by a gate that had
learned nothing — and a gate that has learned nothing behaves exactly like a new
install. No crash, no log, no failing smoke test. Just a system that silently
never improves while the admin page shows a perfectly reasonable empty table.

`src/state.js` exists for that one failure, and `test/state.test.mjs` includes
the mutation that proves the test would catch it.

**2. The mutation test found a crash the real test had missed.**

Writing a mutation that fed `deserialize` a Map-shaped `{}`, the function threw
`TypeError: (raw.counts ?? []).map is not a function`. My "an unreadable stored
value yields a fresh gate" test had passed because it only tried `undefined`,
`null`, `{}` and a wrong version — never a *wrong-typed field*. On Forge that
would have taken down every resolver invocation for an installation whose stored
state came from an older or buggier build.

The fix was not just to catch it. Falling back silently to a fresh gate is the
same silent-forgetting failure as #1 wearing a different hat. So a failed
restore now carries a reason, `policyReport` passes it through, and the admin
page shows a red banner saying the table below was learned from nothing. **A
system that forgot everything has to say so.**

**3. Two resolvers were defined and never called.**

`test/frontend.test.mjs` checks that every `invoke()` in the page has a
`resolver.define()` and that every `define()` is reached from the page. The
second direction caught `resetPolicy` and `meta`: backend code I had written,
wired to nothing. Reset is the control an admin most needs — the one you reach
for when something changed that the gate cannot have seen — and I had shipped it
as dead code. `meta` is now the single source of the request types, so the UI
cannot drift from the engine.

**4. `LineChart` truncates decimals to integers.**

A known Forge bug. The headline number of this project is minutes per 100
requests, which is a decimal. Plotted directly, +45.40 would have rendered as
45 and −1.80 as −1, and the drift window would have looked like a rounding
artefact. Every plotted series is now an integer by construction — misses per
window, auto-advance share as whole percent — and the chart says so underneath.
The unrounded numbers are in the table above it.

### What `forge lint` could not tell me, so I checked it myself

`forge lint` needs `forge register`, which needs an Atlassian account. So the
manifest — the part of this app that is pure configuration, and therefore the
part nothing tests — could not be validated at all.

`src/manifestcheck.js` does the checks I can do without them: every module names
a function that exists, every function is referenced by something, every action
the agent and the MCP server list is defined, every action input has a type Rovo
accepts, `storage:app` is present, and resource paths exist on disk.
`test/manifestcheck.test.mjs` breaks the real manifest sixteen ways and asserts
each one is caught, plus a test that each mutation actually changed the manifest
— because a mutation test that mutates nothing passes forever.

It cannot tell me Atlassian will accept the manifest. It says so in its own
output.

### A limit I am documenting instead of hiding

Two invocations recording outcomes at the same moment both read, both modify,
and the later write wins. Forge's KVS has no compare-and-swap in the basic API.

I could have written something that looks like a fix. Instead there is a test
asserting what actually happens: one observation is lost, the stored state stays
readable, and the gate stays on the safe side. For a system that already learns
from a 20% sample, a dropped observation is statistically a slightly smaller
sample — not a corruption. Forge KVS transactions are the real fix, and I have
not used them because I cannot test them from here.

### Why the learning loop uses no LLM

Forge's LLM free allowance is zero credits. That is not the reason the loop is
deterministic, but it is the reason the decision was easy: the arithmetic that
decides anything is plain code over free KVS, and the Rovo agent is handed the
numbers and asked only to put them in a sentence. Its prompt forbids it from
deciding anything, from rounding the evidence, and from telling anyone a request
is safe.

A model that can invent the verdict is a model that can invent a clean bill of
health for a request nobody checked.
