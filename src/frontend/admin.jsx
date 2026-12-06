import React, { useEffect, useState, useCallback } from "react";
import ForgeReconciler, {
  Box, Button, ButtonGroup, DynamicTable, Heading, Inline, LineChart, Lozenge,
  Range, SectionMessage, Select, Spinner, Stack, Tab, TabList, TabPanel, Tabs,
  Text, Textfield, Toggle, Label,
} from "@forge/react";
import { invoke } from "@forge/bridge";

const pct = (x) => (x == null ? "--" : `${(x * 100).toFixed(1)}%`);
const min = (x) => (x == null ? "--" : `${x >= 0 ? "+" : ""}${x.toFixed(2)}`);

/* ------------------------------------------------------------ live policy */

function LivePolicy({ report, onReload, onReset, busy }) {
  if (!report) return <Spinner />;
  const { rows, history, guards } = report;

  const head = {
    cells: [
      { key: "b", content: "Request class", isSortable: true },
      { key: "n", content: "Reviews seen", isSortable: true },
      { key: "s", content: "Needed a person", isSortable: true },
      { key: "r", content: "Observed rate" },
      { key: "u", content: "95% worst case" },
      { key: "d", content: "Gate" },
    ],
  };

  const tableRows = rows.map((r) => ({
    key: r.bucket,
    cells: [
      { key: "b", content: <Text>{r.bucket}</Text> },
      { key: "n", content: <Text>{r.n}</Text> },
      { key: "s", content: <Text>{r.needed}</Text> },
      { key: "r", content: <Text>{pct(r.observedRate)}</Text> },
      { key: "u", content: <Text>{pct(r.wilsonUpper)}</Text> },
      {
        key: "d",
        content:
          r.decision === "auto" ? (
            <Lozenge appearance="success">auto-advance</Lozenge>
          ) : (
            <Lozenge>human</Lozenge>
          ),
      },
    ],
  }));

  return (
    <Stack space="space.200">
      {report.restored && report.restored.ok === false && (
        <SectionMessage title="The stored policy could not be read" appearance="error">
          <Text>
            {report.restored.reason}. Nothing below was learned from your data —
            this is a gate that has started over, and it will route everything
            to a human until it has evidence again.
          </Text>
        </SectionMessage>
      )}
      <Inline space="space.300" alignBlock="center">
        <Text>Policy version {report.version}</Text>
        <Text>{report.totalObservations} reviews recorded</Text>
        <Text>{report.autoCount} classes auto-advancing, {report.humanCount} to a human</Text>
        <Text>threshold {pct(report.threshold)} (K={report.opts.k})</Text>
      </Inline>

      <Text>
        Guards: {guards.looseningsRefused} loosenings refused for too little gain,
        {" "}{guards.cooldownBlockedAttempts} promotion attempts held back by the
        cooldown after a revert.
      </Text>

      {/*
        The loop, made visible. A class on auto stops producing evidence, so
        the gate buys some back. If this reads 0 while classes are on auto, the
        gate is not learning about them and the table above is going stale —
        which is precisely the state the first deployed build shipped in.
      */}
      {report.audit && (
        <Text>
          Audit sample: {pct(report.audit.rate)} of auto-advanced requests still
          go to a person. {report.audit.observations} of {report.totalObservations}{" "}
          reviews recorded came back that way
          {report.autoCount > 0 && report.audit.observations === 0
            ? " — nothing yet, so the auto classes below are running unwatched."
            : "."}
        </Text>
      )}

      {rows.length === 0 ? (
        <SectionMessage title="Nothing learned yet" appearance="information">
          <Text>
            Every class goes to a human until reviews are recorded for it. Use
            the Simulator tab to seed a simulated history, or record outcomes
            through the Bywash Gate agent.
          </Text>
        </SectionMessage>
      ) : (
        <DynamicTable head={head} rows={tableRows} rowsPerPage={12} />
      )}

      <Heading as="h3">Policy changes</Heading>
      {history.length === 0 ? (
        <Text>No policy change yet.</Text>
      ) : (
        <Stack space="space.100">
          {history.map((h) => (
            <Text key={h.version}>
              v{h.version} at {h.at} reviews — {h.tightenings} tightened to human,
              {" "}{h.loosenings} loosened to auto
              {h.changes?.length ? `: ${h.changes.map((c) => `${c.bucket} ${c.from}→${c.to}`).join("; ")}` : ""}
            </Text>
          ))}
        </Stack>
      )}

      <ButtonGroup>
        <Button onClick={onReload} isDisabled={busy}>Reload</Button>
        <Button appearance="warning" onClick={onReset} isDisabled={busy}>
          Reset: send every class back to a human
        </Button>
      </ButtonGroup>
      <Text>
        Reset is the control to reach for when something has changed that the
        gate cannot have seen yet. It discards every observation, so the gate
        earns its way back from nothing.
      </Text>
    </Stack>
  );
}

/* -------------------------------------------------------------- simulator */

function Simulator({ onSeed, busy }) {
  const [k, setK] = useState(10);
  const [audit, setAudit] = useState(20);
  const [result, setResult] = useState(null);
  const [running, setRunning] = useState(false);

  const run = useCallback(async () => {
    setRunning(true);
    try {
      setResult(await invoke("simulate", { k, auditRate: audit / 100 }));
    } finally {
      setRunning(false);
    }
  }, [k, audit]);

  useEffect(() => { run(); }, []); // one run on open, at the shipped settings

  const rows = result
    ? [
        ["What it actually did (prequential)", result.live],
        ["Frozen at the halfway point (held out)", result.frozen],
        ["The rule an admin would write (amount < $1000)", result.hand],
        ["Escalate everything", result.floor],
      ]
    : [];

  const chartData = result
    ? result.curve.flatMap(([upTo, , misses, autoPct]) => [
        [upTo, misses, "missed per 1000"],
        [upTo, autoPct, "auto-advanced %"],
      ])
    : [];

  return (
    <Stack space="space.200">
      <SectionMessage title="This runs the real engine" appearance="information">
        <Text>
          Both dials re-run src/evaluate.js over 12,000 generated requests — the
          same code and the same stream the published numbers come from. A
          security incident at request 7,200 makes low-value access requests
          start needing review, and the gate has to notice through its audit
          sample alone.
        </Text>
      </SectionMessage>

      <Label labelFor="k">Cost of a miss (K): one let through that needed a person costs K needless escalations — currently {k}</Label>
      <Range id="k" min={2} max={25} step={1} value={k} onChange={setK} />

      <Label labelFor="a">Audit sample: share of auto-advanced requests still shown to a person — currently {audit}%</Label>
      <Range id="a" min={0} max={50} step={1} value={audit} onChange={setAudit} />

      <ButtonGroup>
        <Button appearance="primary" onClick={run} isDisabled={running}>
          {running ? "Running…" : "Run with these settings"}
        </Button>
        <Button onClick={() => onSeed(audit / 100, k)} isDisabled={busy || running}>
          Seed the live policy from this (simulated)
        </Button>
      </ButtonGroup>

      {running && <Spinner />}

      {result && (
        <Stack space="space.200">
          <Heading as="h3">Minutes saved per 100 requests, against escalating everything</Heading>
          <DynamicTable
            head={{ cells: [
              { key: "l", content: "Policy" },
              { key: "p", content: "Minutes per 100" },
              { key: "m", content: "Requests missed" },
            ]}}
            rows={rows.map(([label, r], i) => ({
              key: `r${i}`,
              cells: [
                { key: "l", content: <Text>{label}</Text> },
                { key: "p", content: <Text>{min(r.per100)}</Text> },
                { key: "m", content: <Text>{r.misses}</Text> },
              ],
            }))}
          />

          <Text>
            The frozen policy is the honest comparison: it is what this app would
            be if it learned once and stopped. At K={result.settings.k} it scores
            {" "}{min(result.frozen.per100)} against the live gate's {min(result.live.per100)}.
          </Text>

          {result.live.concentration?.top && (
            <Text>
              Misses are not spread evenly: {pct(result.live.concentration.share)} of
              the live gate's {result.live.misses} misses land on
              {" "}{result.live.concentration.top}, across
              {" "}{result.live.concentration.spread} classes in total.
            </Text>
          )}

          <Heading as="h3">Per 1,000 requests, through the drift</Heading>
          <LineChart data={chartData} xAccessor={0} yAccessor={1} colorAccessor={2} />
          <Text>
            Values are whole numbers because this chart truncates decimals.
            Minutes per 100 are in the table above, unrounded.
          </Text>
        </Stack>
      )}
    </Stack>
  );
}

/* ---------------------------------------------------------- try a request */

function TryRequest({ onRecorded }) {
  const [types, setTypes] = useState([]);
  const [type, setType] = useState(null);
  const [amount, setAmount] = useState("750");
  const [vendorKnown, setVendorKnown] = useState(true);
  const [out, setOut] = useState(null);
  const [busy, setBusy] = useState(false);

  // One source of truth for the request types: the engine. A second list in
  // the UI is a list that goes stale the first time the engine gains a type.
  useEffect(() => {
    invoke("meta").then((m) => {
      const opts = m.types.map((t) => ({ label: t, value: t }));
      setTypes(opts);
      setType((cur) => cur ?? opts[0]);
    });
  }, []);

  const req = () => ({ type: type?.value ?? type, amount: Number(amount) || 0, vendorKnown });

  const ask = async () => {
    setBusy(true);
    try { setOut(await invoke("tryRequest", req())); } finally { setBusy(false); }
  };

  const record = async (neededHuman) => {
    setBusy(true);
    try {
      const r = await invoke("recordVerdict", { ...req(), neededHuman });
      onRecorded(r.report);
      setOut(await invoke("tryRequest", req()));
    } finally { setBusy(false); }
  };

  return (
    <Stack space="space.200">
      <Label labelFor="t">Request type</Label>
      <Select id="t" options={types} value={type} onChange={setType} />
      <Label labelFor="amt">Amount in dollars</Label>
      <Textfield id="amt" value={amount} onChange={(e) => setAmount(e.target.value)} />
      <Toggle isChecked={vendorKnown} onChange={() => setVendorKnown((v) => !v)} label="Known counterparty" />
      <Text>Counterparty: {vendorKnown ? "dealt with before" : "first time"}</Text>

      <ButtonGroup>
        <Button appearance="primary" onClick={ask} isDisabled={busy || !type}>Ask the gate</Button>
        <Button onClick={() => record(true)} isDisabled={busy}>Record: needed a person</Button>
        <Button onClick={() => record(false)} isDisabled={busy}>Record: rubber stamp</Button>
      </ButtonGroup>

      {out && (
        <Stack space="space.100">
          <Inline space="space.200" alignBlock="center">
            <Text>{out.bucket}</Text>
            {out.decision === "auto"
              ? <Lozenge appearance="success">auto-advance</Lozenge>
              : <Lozenge>route to a human</Lozenge>}
            <Text>policy v{out.policyVersion}</Text>
          </Inline>
          <Text>{out.reason}.</Text>
          <Text>
            Evidence: {out.evidence.needed} of {out.evidence.n} reviews needed a
            person. 95% worst case {pct(out.evidence.wilsonUpper)} against a
            threshold of {pct(out.evidence.threshold)}.
          </Text>
          <Text>
            If this one is a rubber stamp, auto-advancing saves
            {" "}{out.stake.savedIfStamped} minutes. If it needed a person and nobody
            looked, it costs {out.stake.lostIfMissed}.
          </Text>
        </Stack>
      )}
    </Stack>
  );
}

/* -------------------------------------------------------------------- app */

const App = () => {
  const [report, setReport] = useState(null);
  const [busy, setBusy] = useState(false);
  const [seeded, setSeeded] = useState(null);

  const load = useCallback(async () => {
    setBusy(true);
    try { setReport(await invoke("getPolicy")); } finally { setBusy(false); }
  }, []);

  useEffect(() => { load(); }, [load]);

  const reset = async () => {
    setBusy(true);
    try {
      setReport(await invoke("resetPolicy"));
      setSeeded(null);
    } finally { setBusy(false); }
  };

  const seed = async (auditRate, k) => {
    setBusy(true);
    try {
      // k goes with it. Without it the button seeded a K=10 gate while the
      // panel the user had just dialled in showed something else.
      const r = await invoke("seedFromSimulation", { upTo: 7200, auditRate, k });
      setReport(r.report);
      setSeeded(r);
    } finally { setBusy(false); }
  };

  return (
    <Stack space="space.300">
      {/* Jira already renders the module title above this, so no <h1> here. */}
      <Text>
        An approval gate that starts by sending everything to a human, and earns
        the right to stop — one class of request at a time, from what reviewers
        actually did.
      </Text>

      {/*
        Driven by report.seeded, which is stored with the policy — NOT by the
        useState set when the button is pressed. That version vanished on
        reload while the Rovo tool went on reporting generated counts as real
        reviewer history.
      */}
      {(report?.seeded ?? seeded) && (
        <SectionMessage title="This policy is simulated, not learned" appearance="warning">
          <Text>
            Every count below came from {(report?.seeded?.upTo) ?? seeded?.seededFrom}{" "}
            generated requests, not from anything a reviewer did
            {((report?.seeded?.upTo ?? seeded?.seededFrom) > 7200)
              ? ", and includes the simulated drift"
              : ", stopping before the simulated drift"}.
            {report?.seeded?.at ? ` Seeded ${report.seeded.at}.` : ""} Press Reset
            to clear it.
          </Text>
        </SectionMessage>
      )}

      <Tabs id="bywash">
        <TabList>
          <Tab>Live policy</Tab>
          <Tab>Simulator</Tab>
          <Tab>Try a request</Tab>
        </TabList>
        <TabPanel>
          <LivePolicy report={report} onReload={load} onReset={reset} busy={busy} />
        </TabPanel>
        <TabPanel>
          <Simulator onSeed={seed} busy={busy} />
        </TabPanel>
        <TabPanel>
          <TryRequest onRecorded={setReport} />
        </TabPanel>
      </Tabs>
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
