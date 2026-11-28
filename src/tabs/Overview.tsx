import { useMemo } from "react";
import { Card, SectionTitle } from "../components/ui";
import { Kpi } from "../components/KpiTile";
import { Funnel, HBars, TimeChart } from "../components/Charts";
import { useUi } from "../components/UiContext";
import { EVENTS, funnel, kpis, list, report, stageCounts, tally, type EventKey } from "../data/metrics";
import { num, pct } from "../lib/format";
import type { TabProps } from "./columns";

export const DEFINITIONS: [string, string][] = [
  ["Seller record", "One row on the Seller Pool Tracker (a Netscribes Seller ID + brand). Where two brands share one Seller ID each is counted separately and flagged for the team."],
  ["Dating", "Each metric uses its own activity date: calls by Date of calling, registrations by Registration Date, go-live by Catalogue Go-Live Date, and so on. Weeks run Monday to Sunday."],
  ["Interested", "A seller with an Interested Date, or whose disposition is Interested for Onboarding. Where the logged call disposition disagrees with a later Interested Date, the dated milestone wins. Date-wise views use the Interested Date, or the call date when it is blank."],
  ["Interested (SAM service)", "Shown as its own disposition and not counted as onboarding interest."],
  ["Connected / RNR / Not reachable", "From the Connectivity Status logged on the call."],
  ["Callbacks, Not interested", "Call outcomes after the interested rule above is applied (so a seller who later became interested is not also counted as a callback)."],
  ["Total seller pool", "Unique Seller IDs on the pool list (Sheet7) plus any tracker sellers not on it."],
  ["Allocated vs contacted", "Every tracker row has an agent and a call date, so both are equal today. They will diverge if the team adds allocated sellers that are not yet called."],
  ["Calling attempts", "The Attempted column; a called seller with no value is counted as 1 attempt."],
  ["Current stage", "As logged in the tracker. Where blank it is derived: no stage + interested = Onboarding WIP; no stage + open outcome (callback, RNR, unreachable, dropped call) = Outreach WIP. Stage counts are a current snapshot and are not date-filtered."],
  ["Pending onboarding", "Interested sellers who are not live, with the first missing step: registration, account activation, catalogue upload or go-live. Days pending run from the last completed milestone to the latest data date."],
];

export default function Overview({ rows, win, grain, meta }: TabProps) {
  const ui = useUi();
  const k = useMemo(() => kpis(rows, win, meta.poolTotal), [rows, win, meta]);
  const drill = (ev: EventKey, title?: string) => ui.openDrill(title ?? EVENTS[ev].label, list(rows, ev, win));
  const called = useMemo(() => list(rows, "contacted", win), [rows, win]);
  const series = useMemo(() => report(rows, grain, win).map((r) => ({ label: r.label, Contacted: r.contacted, Connected: r.connected, Interested: r.interested })), [rows, grain, win]);
  const stages = useMemo(() => stageCounts(rows), [rows]);
  const fun = useMemo(() => funnel(rows, win), [rows, win]);
  const sub = (a: number, b: number, of: string) => (b ? `${pct(a / b)} of ${of}` : "");
  const niRows = called.filter((s) => s.disposition === "Not Interested");
  return (
    <div>
      <div className="grid g-hero">
        <button className="hero" onClick={() => drill("interested")} title="Click to see these sellers">
          <div><div className="l">Interested sellers</div><div className="v">{num(k.interested)}</div><div className="s">sellers are interested in selling on AJIO</div></div>
          <div className="t">{num(k.connected)} connected of {num(k.contacted)} contacted · {sub(k.interested, k.connected, "connected sellers")}</div>
        </button>
        <div className="kpis">
          <Kpi label="Total seller pool" value={num(k.pool)} sub="Unique sellers in the database" help="Unique Seller IDs on the pool list. Not affected by filters." />
          <Kpi label="Sellers allocated" value={num(k.allocated)} sub={sub(k.allocated, k.pool, "pool")} onClick={() => drill("allocated")} />
          <Kpi label="Sellers contacted" value={num(k.contacted)} sub={`${num(k.attempts)} calling attempts`} onClick={() => drill("contacted")} />
          <Kpi label="Connected sellers" value={num(k.connected)} sub={sub(k.connected, k.contacted, "contacted")} onClick={() => drill("connected")} />
          <Kpi label="Not interested" value={num(k.notInterested)} sub={sub(k.notInterested, k.connected, "connected")} onClick={() => drill("notInterested")} />
          <Kpi label="Callbacks required" value={num(k.callbacks)} sub={sub(k.callbacks, k.connected, "connected")} onClick={() => drill("callback")} />
          <Kpi label="Registration completed" value={num(k.registration)} sub={sub(k.registration, k.interested, "interested")} onClick={() => drill("registration")} />
          <Kpi label="Account activated" value={num(k.activation)} sub={sub(k.activation, k.registration, "registered")} onClick={() => drill("activation")} />
          <Kpi label="Catalogue uploaded" value={num(k.upload)} sub={sub(k.upload, k.activation, "activated")} onClick={() => drill("upload")} />
          <Kpi label="Catalogue live" value={num(k.golive)} sub={sub(k.golive, k.upload, "uploaded")} onClick={() => drill("golive")} />
          <Kpi label="Total live options" value={num(k.liveOptions)} sub="Across all live catalogues" />
        </div>
      </div>

      <SectionTitle title="Progress at a glance" sub="Click any bar or number to see the sellers behind it" />
      <div className="grid g2">
        <Card title="Seller journey" sub="How many sellers reached each step">
          <Funnel stages={fun} onPick={(i) => drill(fun[i].key, fun[i].name)} />
        </Card>
        <Card title={`Activity by ${grain}`} sub="Calls, connections and new interest over time">
          <TimeChart kind={grain === "day" ? "line" : "bar"} data={series} series={[{ key: "Contacted", label: "Contacted" }, { key: "Connected", label: "Connected" }, { key: "Interested", label: "Interested" }]} />
        </Card>
      </div>

      <SectionTitle title="Call outcomes" sub="Among sellers called in the selected period" />
      <div className="grid g3">
        <Card title="Call disposition" sub="Final outcome of the call">
          <HBars data={tally(called, (s) => s.disposition)} total={called.length} onPick={(n) => ui.openDrill(`Disposition: ${n}`, called.filter((s) => s.disposition === n))} />
        </Card>
        <Card title="Not-interested reasons" sub={`${num(niRows.length)} sellers declined`}>
          <HBars data={tally(niRows, (s) => s.niReason, undefined, "Reason not logged")} onPick={(n) => ui.openDrill(`Not interested: ${n}`, niRows.filter((s) => (s.niReason ?? "Reason not logged") === n))} />
        </Card>
        <Card title="Existing on AJIO" sub="Whether the seller is already registered">
          <HBars data={tally(called, (s) => s.existing, ["Yes", "No", "Yet to identify"])} onPick={(n) => ui.openDrill(`Existing on AJIO: ${n}`, called.filter((s) => s.existing === n))} />
        </Card>
      </div>

      <SectionTitle title="Where sellers are right now" sub="Current stage snapshot - not date-filtered" />
      <Card>
        <HBars data={stages} onPick={(n) => ui.openDrill(`Stage: ${n}`, rows.filter((s) => s.stage === n))} />
      </Card>

      <details className="card" style={{ marginTop: 18 }}>
        <summary style={{ cursor: "pointer", fontWeight: 600 }}>How these numbers are defined</summary>
        <dl style={{ margin: "12px 0 0", display: "grid", gridTemplateColumns: "minmax(150px, 220px) 1fr", gap: "8px 18px", fontSize: 13 }}>
          {DEFINITIONS.map(([a, b]) => <div key={a} style={{ display: "contents" }}><dt style={{ fontWeight: 600 }}>{a}</dt><dd style={{ margin: 0, color: "var(--ink-2)" }}>{b}</dd></div>)}
        </dl>
      </details>
    </div>
  );
}
