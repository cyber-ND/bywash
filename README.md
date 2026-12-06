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
20% of auto-advanced requests still go to a person. That sample buys nothing
except the ability to notice when the world changes, and it is charged honestly
in every number below: an audited request saves no time.

**It changes its mind.** Tightening a gate is immediate — safety is never
delayed. Loosening one needs more evidence than holding it loose, must beat the
incumbent policy by at least 10 net minutes per 100 requests, and a class that
was just reverted must earn its way back over 150 further observations.

---

## The numbers

Run them yourself:

```bash
npm test        # 117 tests
npm run report  # the table below
npm run sweep   # the audit-rate sweep, 24 streams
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

### Where the failures land

47.7% of the live gate's 88 misses fall on the single class the drift hit,
`access|<1k|known`, spread over 4 classes in total. A number over a skewed
window has to say so.

### How long it took to notice

The gate reverted `access|<1k|known` at request 7,750 — **550 requests after the
world changed**. That lag is set by the audit rate: it only sees 20% of a class
it auto-advances. Audit sampling reviewed 478 auto-advanced requests across the
run, and that is the only reason the drift was ever seen.

Across 24 seeds, 24 of 24 revert the drifted class.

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

## Checks

```bash
npm run manifest   # manifest self-consistency, mutation-tested 21 ways
npx forge lint     # Atlassian's own validation
```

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
- **The drift is one drift.** One kind of change, at one moment, in one class.

## What went wrong while building it

[LEARNING.md](LEARNING.md) is kept deliberately. It records, among others: a
first churn fix that halved the value, a promotion guard that could refuse a
safety revert, a margin guard that never once fired across 24 streams, an audit
rate tuned on 6 seeds that a 24-seed sweep showed was noise, and a deployed
build that died at module scope because two bundlers disagree about one import.

The corrections are the part of this that cannot be faked.
