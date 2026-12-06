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

> **SUPERSEDED.** There is no cliff. Run `npm run sweep` today: 5% notices the
> drift on every stream and scores +20.8. The "cliff" was an artefact of the
> learner as it stood that day, and the claim outlived it — including in the
> header comment of `bin/sweep.mjs`, directly above a table that contradicted
> it, where it sat until an outside reviewer read the two together. What is
> true is flatter and less dramatic: every rate from 5% to 40% is positive and
> notices the drift, and the low rates pay in variance, not in blindness.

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

  > **FIXED LATER IN THIS FILE, AND LEFT CONTRADICTING ITSELF FOR WEEKS.**
  > Hysteresis ships; `npm run churn` reports 0 loosening oscillations. This
  > file is append-only, so a section called "What is still weak" went on
  > describing a weakness two sections before the one that removed it. That is
  > the failure mode of a document that is only ever added to: its credibility
  > runs ahead of its accuracy, which is the exact thing it was written to
  > prevent. Superseded entries are now marked where they stand rather than
  > deleted — the record of what I believed at the time is the point of the
  > file, but it has to be dated.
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
-45.6**, while 16-20% sits at 31-32 with a worst case around +12.

> **NUMBERS NO LONGER REPRODUCE.** `npm run sweep` today: 5% has mean 20.8 and
> a minimum of **-3.6**; 16% bottoms out at +7.0 and 20% at +4.3. The means
> roughly hold, the worst cases do not. Later engine changes moved them and
> nothing re-read this paragraph. The conclusion — that the 6-seed answer was
> noise — survives; the figures quoted for it do not, and quoting stale figures
> in support of a lecture about measurement discipline is its own lesson. The 6-seed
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

> **"3 of 3" is across six streams, not on the headline one.** On seed
> 20261205 — the seed every published number comes from — `npm run report`
> prints "refused 0 times", and the cooldown blocks nothing either. The guards
> do fire, on other streams; on this one they are as invisible as the
> decoration I declared fixed. Worth saying because the table reads as though
> the flagship run demonstrates all three, and it does not.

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
`test/manifestcheck.test.mjs` breaks the real manifest 21 ways and asserts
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

## What only a real deployment could find

Ninety-two tests passed. `forge lint` found six errors in the manifest. The app
then deployed cleanly and died on its first invocation. Each of those three
stages caught faults the previous one could not.

### `forge lint` rejected four things no documentation mentions

| What it refused | Limit | Where it is documented |
|---|---|---|
| an action `description` of 295 characters | 255 | nowhere |
| `app.rovo.description` of 116 characters | 100 | nowhere |
| `app.rovo.tag: approvals` | **8 characters** | nowhere |
| `app.rovo: { summary: ... }` | must be `tag`, `description`, `keywords` | nowhere |

The `app.rovo` shape was guessed from a one-line note on the `rovo:mcp` page
saying the metadata becomes mandatory in January 2027. The guess was wrong in
both directions: wrong key, and the right keys carry limits nothing states. The
schema bundled in `@forge/manifest` does not contain them either — the CLI
validates against a newer one it fetches — so no amount of local reading would
have found them. All four are now in `src/manifestcheck.js` with mutation tests,
including one that reproduces the exact `summary` shape that was refused.

**And I misread the linter once.** It pointed at line 131, `key: decideRequest`,
and `resolver` — exactly eight characters — had passed. The obvious conclusion
was that function keys cap at eight, so three were renamed. The error did not
move: line 131 then read `key: decide`, six characters, and still failed. The
line numbers are unreliable — one error reported itself at `1:0` — and the real
culprit was `tag: approvals` elsewhere in the file. The renames fixed nothing.

### The deployed app died at module scope, and no test could have caught it

```
TypeError: out_namespaceObject is not a constructor
    at note (webpack://bywash/src/index.js:40:18)
```

Line 40 was `new Resolver()`. `@forge/resolver` is CommonJS with the class on
`.default`. This package is `"type": "module"`, and Forge bundles with webpack.
**Node's interop hands that import the class; webpack's hands back the namespace
object.** Locally it worked everywhere, in every test, every time.

It failed at module scope, so it took down every resolver and every action at
once — the admin page rendered its heading and then sat on a spinner forever.
The browser console was clean, because the app runs in an iframe on another
origin. `forge logs` had it immediately.

This is the honest shape of the lesson: the bug was a disagreement between two
bundlers about a package neither of them owns, and **no test on my machine could
have reproduced it**, because my machine only has one of the two bundlers.
`src/interop.js` now takes whichever shape it is handed, and `test/interop.test.mjs`
asserts both work — including a mutation that reproduces the exact `TypeError`.

### A fresh install reported itself as broken

First successful render, and the page showed a red banner: *"The stored policy
could not be read — nothing stored yet."*

The code that announces a failed restore — written two days earlier precisely so
that a gate which had silently forgotten everything would say so — was treating
"there is nothing stored, because this is a new install" as the same event as
"something was stored and it is unreadable". Every first-time user would have
been told their install was broken.

They are different events and only one should alarm anyone. Crying wolf on day
one teaches an admin to ignore the banner on the day it matters. `deserialize`
now returns `everStored: false` for an empty gate and keeps `ok: false` for a
real failure, and there are tests for both.

### One thing left ugly on purpose

The admin page shows its title twice: once from Jira's admin chrome and once
from `layout: native`. Switching to `layout: basic` removed both titles *and*
overflowed the content past the right edge, which is worse. It is Forge's own
behaviour for this module, it is what every other admin-page app does, and it is
not worth a worse layout to fix.

## Testing the agent found a defect in my own instruction

The Rovo agent works. Asked about a $200 access request from a known system, it
called the tool and reported: class `access|<1k|known`, 227 reviews recorded, 9
of them needed a person, and that "the gate's confidence rests on the audited
sample of 227 observations recorded for this class." Every figure matches the
admin table exactly. It did not invent a verdict and it did not call the request
safe — the two things its prompt forbids.

It also printed the 95% worst case as **`0.07362090507674098`**.

That is not the model misbehaving. It is the model obeying. Rule 2 of its prompt
says *"Do not round them, re-derive them, or describe them as roughly
anything"* — written to stop an LLM softening evidence — and then the action
handed it a raw float. **The instruction was right and the data was wrong.**

The fix is not to relax the rule, which is the one keeping the agent honest. The
action now returns both forms: `wilsonUpper` for anything that computes, and
`wilsonUpperPct` as a formatted string for the agent, with the prompt pointing
at the formatted one. Asked next about a $40,000 contract with a known vendor,
it answered: 479 reviews, 325 needed a person, 95% worst case **71.9%**,
threshold **10.0%**, decision human. All four match the table.

The general shape: when you forbid a model from reformatting its inputs, you
have made the format of those inputs part of the user interface.

## Three strangers read it, and two found the same hole

Playbook §8: before submitting, have it reviewed by agents that cannot see your
notes. I cloned the repo to a scratch directory, copied `node_modules` in, and
gave three reviewers no hypotheses — one to check every claim against the code,
one to attack the strongest claim and audit the least-tested file, one to score
honesty separately from engineering.

**The first found that nothing defended the published figures.** Every number
reproduced to the stated decimal, which is the result I wanted — but it changed
`REVIEW_MINUTES` from 6 to 5 and watched the headline move from +45.40 to
+37.83 with all 101 tests still green. I reproduced that exactly.
`test/published.test.mjs` now asserts each figure twice: that the engine still
computes it, and that README.md still states it. Either can rot alone; together
they cannot. The same mutation now fails six tests.

**The second and third, independently, found that the audit sampling was not in
the product.**

This is the one that mattered. The whole pitch rests on a gate that keeps
watching a class it has stopped seeing. `src/evaluate.js` implements that and
`test/evaluate.test.mjs` proves it is load-bearing — at `auditRate: 0` the drift
is never noticed, on any seed, forever. The shipped gate was `auditRate: 0`.
`explainDecision` returned auto or human and nothing else. There was no sampling
path in `src/gate.js` at all.

Meanwhile this README said, in the present tense, in the section arguing why
this is more than a rule: *"So 20% of auto-advanced requests still go to a
person."* And rule 4 of the Rovo prompt instructed the agent to tell users that
the gate's confidence rests on that sample. I had written an assurance into a
language model's mouth about a mechanism the product did not contain.

Measured cost of the defect, 24 streams: mean **-67.8** and **0 of 24** reverts
at rate 0, against **+31.1** and 23 of 24 at the rate I thought I was shipping.
Not a degradation. The opposite sign.

How it survived: the engine files are imported unchanged by the Forge
functions, and I had said so often enough — *"the gate that ships is the gate
that was measured"* — that I stopped checking whether it was true. It was true
of `policy.js`. The audit loop never lived in `policy.js`. It lived in the
harness that drives it, and the Forge app has a different driver. One sentence
of mine, repeated until it did the work of a test.

**Writing the fix produced a second defect, which a test caught and I would
not have.** The live draw has to be deterministic in the request, because
`bywash-decide` is read-only and an agent may ask twice; a gate that answers
differently the second time is useless. So I hashed the request id with FNV-1a.
Across 5,000 random ids it sampled 19.3% — correct. Across the first 200
*sequential* ids it sampled **zero**. FNV-1a diffuses its low bits poorly and
real request ids are sequential, so a freshly deployed gate would have watched
nothing for its first few hundred requests, when its evidence is thinnest. A
murmur3 finalizer fixes it. The lesson is in which test caught it: the aggregate
test passed the entire time, and only a test written against the shape of real
input found it.

**The third finding I have not fixed, because it is a trade and not a bug.**
Reviewer two took my own `Policy` class, turned every guard off, and beat the
shipped configuration by **+7.70 net minutes per 100** across my own 24 seeds,
winning on 17, still reverting the drift. A 20-line sliding-window counter with
no Wilson bound scored higher still. The machinery I sell as the differentiator
makes the number worse.

I reproduced it and kept the guards, because they buy something the minutes
column cannot see: 8.6 policy changes a stream instead of 21.5, and 3.25
reversals instead of 15.17. A gate that flips a class in and out of auto fifteen
times is one an admin switches off, and a switched-off gate scores zero. But
that is an argument I had never made, because I had never run the ablation — I
had simply placed the guards under a heading that said they made it better. The
ablation is now `npm run ablate`, and the README states the trade in both units.

**And the sweep's safety predicate did not require the event.** "Noticed the
drift" meant the class was on human review when the stream ended, which is also
true of a class that was never loosened. Seed 175218 passes that test with no
post-drift revert in its history. The honest count is 23 of 24, not 24 of 24,
and the script now says MISMATCH about its own shipped rate rather than passing
itself.

The rest, all confirmed before I touched anything: the demo button wrote a
policy fabricated from 7,200 generated requests into live storage with the
"simulated" marker held in React state, so it died on reload while the MCP tool
reported 5,978 invented observations as real reviewer history. `normalizeRequest`
coerced an unknown type to `procurement` and an unparseable amount to 0 — the
most auto-advanced class — so an agent asking about one thing got a confident,
evidence-backed answer about another, and `bywash-record` wrote the verdict into
the wrong counters permanently. `clamp` passed NaN through, so a bad audit rate
silently meant never audit. `PROMOTE_EVERY` was 25 in the product and 250 in
every benchmark. A leak checker was exported and never called — the exact orphan
pattern my own manifest checker fails the build for, two sections after I told
the story of catching two orphaned resolvers.

**What I take from it.** I had written that the corrections are the part of a
submission that cannot be faked. That sentence was the least defensible thing in
the repository, and it is now deleted: a list of scars is the *easiest* thing to
invent, and it asks for trust exactly where verification stops. Three readers
who could not see this file found, between them, one defect that inverted the
product's headline claim, one that put fabricated history behind a tool that
reports it as real, and one that made my central design argument backwards. None
of that was reachable by writing more carefully. It was reachable by someone
else running the code.
