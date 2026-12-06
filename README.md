# Bywash

**An approval gate that learns which classes of request still need a human — and
shows the evidence for every decision it makes.**

A Forge app for Jira. Codegeist 2026, Business Teams.

---

## The problem

Every company has approval queues: purchase requests, contracts, access
requests, expense claims. A person reads each one, and most of the time clicks
approve. That review was pure cost. But some genuinely need a person, you cannot
tell which in advance, so you review everything.

Bywash starts by sending **everything** to a human. It then watches what
reviewers actually do, and earns the right to stop — one class of request at a
time.

## What makes it more than a rule

**It knows what a mistake costs.** Letting one bad request through is worth
about ten needless escalations (`K = 10`, configurable). So a class is
auto-advanced only when the *95% worst case* of its failure rate — a Wilson
score upper bound, not the observed average — is under `1/K`. It is pessimistic
by construction.

**It keeps watching.** A class it auto-advances is a class it stops seeing. So
the gate draws 20% of auto-advanced requests back to a person anyway. That
sample buys nothing except the ability to notice when the world changes, and it
is charged honestly in every number below: an audited request saves no time.

*This sentence used to be false.* For its first deployment the sample existed
only in the benchmark harness; the shipped gate had no audit path at all, while
this README described one in the present tense. Two independent reviewers found
it. See [LEARNING.md](LEARNING.md).

**It changes its mind.** Tightening a gate is immediate — safety is never
delayed. Loosening one needs more evidence than holding it loose, must beat the
incumbent policy by at least 10 net minutes per 100 requests, and a class that
was just reverted must earn its way back over 150 further observations.

**And that machinery costs more than it earns, in minutes.** Run `npm run
ablate`: the same `Policy` class with every guard switched off scores **+7.70
net minutes per 100 better** than the shipped configuration across 24 streams,
winning on 17 of them, and still reverts the drift. What the guards buy is paid
in a different unit — **8.6 policy changes per stream instead of 21.5, and 3.25
reversals instead of 15.17**, a reversal being a class flipped to auto and back
again. A gate that re-decides itself 21 times a stream and flips a class in and
out of auto 15 times is not one an admin will leave switched on, and churn is
not visible in a minutes-per-100 column. That is the trade. It is a real cost,
this project chose stability, and the choice belongs in the open rather than
behind a claim that the guards make the number better. They make it worse.

---

## The numbers

Run them yourself:

```bash
npm test        # 131 tests
npm run report  # the table below
npm run sweep   # the audit-rate sweep, 24 streams
npm run ablate  # do the guards earn their place? 24 streams
npm run churn   # policy oscillation, 6 streams
```

No network, no API keys, no environment variables, no state. The engine —
`src/policy.js`, `src/evaluate.js`, `src/stream.js`, `src/costs.js`,
`src/buckets.js`, `src/rng.js` — imports nothing outside this repository. The
Forge wrapper depends on `@forge/*`, and two dev dependencies (`js-yaml`,
`esbuild`) are used only by the manifest and frontend checks.

One stream of 12,000 generated requests, seed `20261205`. At request 7,200 a
simulated security incident makes low-value access requests from known systems
start needing review — a class the gate has by then been confidently
auto-advancing for thousands of requests.

| Measurement | Net minutes per 100 | Requests missed |
|---|---:|---:|
| **Prequential — what it actually did** | **+45.40** | 88 |
| Held out, frozen halfway, spanning the drift | **−181.00** | 312 |
| Held out, pre-drift only | +73.33 | 49 |
| Hand baseline, `auto-advance if amount < $1000` | −66.35 | 426 |
| Hand baseline, pre-drift only | +65.17 | 115 |
| Escalate everything (the floor) | 0.00 | 0 |

**Read the second row before the first.** A policy that learns once and then
stops scores −181.00 — worse than the naive rule it was meant to replace. That
is the argument for adaptation, and it is made with this project's own number,
not against a strawman.

**Those two rows are not the same window.** +45.40 is the whole 12,000
requests; −181.00 is the second half only, because that is the half the frozen
policy is scored on. Over the *same* second half the live gate scores **+40.90**
with 46 missed. The comparison holds either way, but one column heading over two
windows was sloppy, and the honest figure is the smaller one.

### One seed is not a result

Every row above comes from seed `20261205`. On the project's own 24-seed panel
(`npm run ablate`, `npm run sweep`):

| | seed 20261205 | 24-seed mean |
|---|---:|---:|
| Prequential | +45.40 | **+31.1** (sd 12.0, min 4.3) |
| Held out pre-drift, learned | +73.33 | **+59.55** |
| Hand baseline pre-drift | +65.17 | **+62.75** |
| **Margin of learning, pre-drift** | **+8.16** | **−3.20** |

Read the last row. **Absent a drift, the one-line hand rule beats the learned
policy on average**, and the learned policy wins on only 13 of 24 streams. The
headline seed is around the 80th percentile of the distribution. The value of
this system is not that it learns a better static policy than a person would
write — it does not. The value is that it notices when the policy it has stops
being right, which is the row no static rule can score at all.

### Where the failures land

47.7% of the live gate's 88 misses fall on the single class the drift hit,
`access|<1k|known`, spread over 4 classes in total. A number over a skewed
window has to say so.

### How long it took to notice

The gate reverted `access|<1k|known` at request 7,750 — **550 requests after the
world changed**. That lag is set by the audit rate: it only sees 20% of a class
it auto-advances. Audit sampling reviewed 478 auto-advanced requests across the
run, and that is the only reason the drift was ever seen.

Across 24 seeds, **23 of 24** revert the drifted class.

It read 24 of 24 until recently, because the check asked whether the class was
on human review when the stream ended — which is also true of a class that was
never loosened, or that reverted earlier for an unrelated reason. Seed 175218
passes that test with no post-drift revert in its history. The check now
requires the event, and the count went down by one. A safety claim verified by a
predicate that can pass without the event is not a safety claim.

**And the drift is a large one.** `access|<1k|known` jumps from a 5% rate to
55%, against a 10% decision threshold — an 11× move to 5.5× the line. Milder
drift is harder: at a jump to 14%, still 40% above the threshold and still
expensive, reverts fall to roughly 15 of 24. The 23/24 figure is robustness to
*seed*, not to drift severity, and should not be read as the latter.

---

## What is real and what is simulated

**Simulated:** the request stream, the hidden labels, and the drift. There is no
public dataset of "did this approval need a human", so the stream is generated
from an explicit probability table in `src/stream.js` with a seeded RNG — same
requests on any machine. The admin page labels any policy seeded from it as
simulated, in amber, on the page.

**Real:** the engine, the arithmetic, the policy transitions, the Forge app, and
every number above. The code that produced these numbers is the code that
deploys — `src/policy.js` and `src/evaluate.js` are imported unchanged by the
Forge functions.

**The honest limitation:** these results show the mechanism works against a
drift the stream's author designed. They do not show it works on your approval
queue. Nothing here claims otherwise.

**And the hyperparameters saw the test set.** `enterFactor`, `promoteMinGain`,
`cooldownObservations`, `minEvidence` and the audit rate were all chosen by
sweeping streams that include the stream the headline table is computed from.
The held-out discipline above is applied rigorously at the level of individual
requests and not at all at the level of these constants. The 24-seed panel is
the closest thing here to an honest estimate, and it is the lower number.

---

## The app

| Module | What it does |
|---|---|
| `jira:adminPage` | The live policy table with per-class evidence, the policy-change history, two dials that re-run the real engine server-side, and a request you can try by hand |
| `rovo:agent` "Bywash Gate" | Explains one decision in words, using the gate's own counters. Its prompt forbids it from deciding anything, from rounding the evidence, and from telling anyone a request is safe |
| `rovo:mcp` "Bywash Gate" | The same three actions as MCP tools |
| `action` ×3 | `bywash-decide` (GET), `bywash-record` (UPDATE), `bywash-policy` (GET) |

Scopes: **`storage:app`** only — its own key-value store, no access to anything
else. Eligible for Runs on Atlassian.

The learning loop is deterministic code over free KVS storage. Forge's LLM
allowance is zero credits, and nothing here spends any: the model is handed
numbers and asked to put them in a sentence, never asked what the decision was.

---

## Installing it

The benchmarks above need none of this — they are plain Node and run from a
clone. To put the app in a Jira site you need a free Atlassian developer
account and the Forge CLI:

```bash
npm install -g @forge/cli
```

```bash
forge login
```

```bash
npm install && forge register && forge deploy && forge install
```

`forge register` rewrites the `app.id` in `manifest.yml` to an app of your own;
the id committed here belongs to the author's account and will not deploy to
yours. `forge install` asks which site and prompts for the `storage:app` scope.
The Rovo agent appears in Jira's Rovo chat as **Bywash Gate**, and the admin
page under **Jira settings → Apps → Bywash**.

A fresh install starts with every class on human review and an empty table,
which is correct and not an error. The Simulator tab will seed it from
generated history — and marks the policy as simulated in stored state, so the
amber banner survives a reload and the Rovo tools report the warning too.

---

## Checks

```bash
npm run manifest   # manifest self-consistency, mutation-tested 21 ways
```

`npx forge lint` runs Atlassian's own validation, but needs a Forge account and
an app registered to it — it is not a check a judge can run from a clone. `npm
run manifest` is the offline stand-in, and its own output says it is not a
substitute.

Every checker in this repo is mutation-tested: fed exactly the defect it exists
to catch, and asserted to fail. A checker nobody has watched fail is decoration.
`test/published.test.mjs` goes further and pins the figures in this README to
both the engine and this document, so neither can drift from the other in
silence.
`test/mutation.test.mjs`, `test/manifestcheck.test.mjs` and `test/state.test.mjs`
carry those cases.

## Known limits

- **Concurrent writes lose an observation.** Forge's KVS has no
  compare-and-swap in the basic API. There is a test asserting what actually
  happens: one observation is lost, the stored state stays readable, the gate
  stays on the safe side. For a system already learning from a sample, that is a
  slightly smaller sample, not a corruption.
- **The admin page renders its title twice**, once from Jira's chrome and once
  from `layout: native`. `layout: basic` removes both titles and overflows the
  content, which is worse.
- **The drift is one drift.** One kind of change, at one moment, in one class,
  and a large one — see above.
- **The second leak guard has a blind spot.** `checkDecisionsIgnoreLabel` hides
  the label by making it non-enumerable, because the scorer legitimately needs
  it, so it catches anything that enumerates a request but not a direct
  `req.needsHuman` read. `checkNoLabelLeak` really deletes the field and does
  catch that, but only for `bucketOf`. Both reaches are asserted in
  `test/mutation.test.mjs`, including the blind spot, so that a later fix
  removes the limit and the test rather than leaving the note stale.
- **The guards cost 7.70 net minutes per 100** against turning them off, and buy
  a fifth of the policy churn. See `npm run ablate`.

## What went wrong while building it

[LEARNING.md](LEARNING.md) is kept deliberately. It records, among others: a
first churn fix that halved the value, a promotion guard that could refuse a
safety revert, a margin guard that never once fired across 24 streams, an audit
rate tuned on 6 seeds that a 24-seed sweep showed was noise, a deployed build
that died at module scope because two bundlers disagree about one import, and
the shipped gate that was missing the audit loop this whole README is built on.

None of that is checkable from outside, so it should not be where your
confidence comes from. The repository is. Every figure above reproduces from
`npm run report`, `npm run sweep` and `npm run ablate` with no network, no keys
and no environment, and `test/published.test.mjs` fails if the engine and this
document ever stop agreeing. An earlier draft ended by calling the corrections
"the part of this that cannot be faked", which was the least defensible sentence
in the file: a list of scars is the easiest thing in a submission to invent. The
numbers are the part that cannot be faked, and only because you can run them.
