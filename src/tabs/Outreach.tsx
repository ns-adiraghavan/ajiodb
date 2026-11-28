import { useMemo } from "react";
import { Card, SectionTitle } from "../components/ui";
import { Kpi } from "../components/KpiTile";
import { HBars } from "../components/Charts";
import DataTable, { type Col } from "../components/DataTable";
import { useUi } from "../components/UiContext";
import { agentTable, kpis, list, tally, type AgentRow, type EventKey } from "../data/metrics";
import { num, pct } from "../lib/format";
import { sellerColumns, type TabProps } from "./columns";

export default function Outreach({ rows, win, meta }: TabProps) {
  const ui = useUi();
  const k = useMemo(() => kpis(rows, win, meta.poolTotal), [rows, win, meta]);
  const called = useMemo(() => list(rows, "contacted", win), [rows, win]);
  const agents = useMemo(() => agentTable(rows, win), [rows, win]);
  const C = sellerColumns(ui);
  const by = (title: string, pick: (s: (typeof rows)[number]) => string | undefined) => (n: string) => ui.openDrill(`${title}: ${n}`, called.filter((s) => pick(s) === n));
  const ac = (ev: EventKey, label: string) => (r: AgentRow, v: number) => v ? <button className="link" onClick={() => ui.openDrill(`${label} · ${r.agent}`, list(rows.filter((s) => s.agent === r.agent), ev, win))}>{num(v)}</button> : <span className="muted">–</span>;
  const A = (key: keyof AgentRow, label: string, ev?: EventKey, title?: string): Col<AgentRow> => ({ key, label, title, align: "r", value: (r) => r[key] as number, render: (r) => (ev ? ac(ev, label)(r, r[key] as number) : num(r[key] as number)) });
  const agentCols: Col<AgentRow>[] = [
    { key: "agent", label: "Agent", value: (r) => r.agent, render: (r) => <b>{r.agent}</b> },
    A("allocated", "Allocated", "allocated"), A("contacted", "Contacted", "contacted"), A("attempts", "Attempts"), A("connected", "Connected", "connected"),
    { key: "connectRate", label: "Connect rate", title: "Connected / contacted", align: "r", value: (r) => Math.round(r.connectRate * 1000) / 10, render: (r) => pct(r.connectRate, 1) },
    A("interested", "Interested", "interested"),
    { key: "interestRate", label: "Interest rate", title: "Interested / connected", align: "r", value: (r) => Math.round(r.interestRate * 1000) / 10, render: (r) => pct(r.interestRate, 1) },
    A("notInterested", "Not interested", "notInterested"), A("callbacks", "Callbacks", "callback"), A("rnr", "RNR", "rnr"), A("meetings", "Meetings", "meeting"),
  ];
  const sum = (f: (a: AgentRow) => number) => agents.reduce((x, a) => x + f(a), 0);
  const totals = { agent: "Total", allocated: num(sum((a) => a.allocated)), contacted: num(sum((a) => a.contacted)), attempts: num(sum((a) => a.attempts)), connected: num(sum((a) => a.connected)), interested: num(sum((a) => a.interested)), notInterested: num(sum((a) => a.notInterested)), callbacks: num(sum((a) => a.callbacks)), rnr: num(sum((a) => a.rnr)), meetings: num(sum((a) => a.meetings)) };
  return (
    <div>
      <div className="kpis">
        <Kpi label="Sellers allocated" value={num(k.allocated)} onClick={() => ui.openDrill("Sellers allocated", list(rows, "allocated", win))} />
        <Kpi label="Calling attempts" value={num(k.attempts)} sub={k.contacted ? `${(k.attempts / k.contacted).toFixed(2)} per seller` : ""} />
        <Kpi label="Connected" value={num(k.connected)} sub={k.contacted ? `${pct(k.connected / k.contacted)} of contacted` : ""} onClick={() => ui.openDrill("Connected sellers", list(rows, "connected", win))} />
        <Kpi label="RNR" value={num(k.rnr)} onClick={() => ui.openDrill("RNR", list(rows, "rnr", win))} />
        <Kpi label="Not reachable / off" value={num(k.notReachable)} onClick={() => ui.openDrill("Not reachable / switched off", list(rows, "notReachable", win))} />
        <Kpi label="Callbacks required" value={num(k.callbacks)} onClick={() => ui.openDrill("Callbacks required", list(rows, "callback", win))} />
      </div>

      <SectionTitle title="Agent-wise performance" sub="Click a number to see that agent's sellers" />
      <Card><DataTable cols={agentCols} rows={agents} rowKey={(r) => r.agent} pageSize={20} exportName="ajio-agent-performance" totals={totals} /></Card>

      <SectionTitle title="Outcomes and lead profile" sub={`Among ${num(called.length)} sellers called in the selected period`} />
      <div className="grid g3">
        <Card title="Connectivity status"><HBars data={tally(called, (s) => s.connectivity)} total={called.length} onPick={by("Connectivity", (s) => s.connectivity)} /></Card>
        <Card title="Call disposition"><HBars data={tally(called, (s) => s.disposition)} total={called.length} onPick={by("Disposition", (s) => s.disposition)} /></Card>
        <Card title="Interested level" sub="Hot, warm or cold"><HBars data={tally(called, (s) => s.level, ["Hot", "Warm", "Cold"])} total={called.length} onPick={by("Level", (s) => s.level)} /></Card>
        <Card title="Not-interested reasons"><HBars data={tally(called.filter((s) => s.disposition === "Not Interested"), (s) => s.niReason, undefined, "Reason not logged")} onPick={(n) => ui.openDrill(`Not interested: ${n}`, called.filter((s) => s.disposition === "Not Interested" && (s.niReason ?? "Reason not logged") === n))} /></Card>
        <Card title="Existing on AJIO"><HBars data={tally(called, (s) => s.existing, ["Yes", "No", "Yet to identify"])} onPick={by("Existing on AJIO", (s) => s.existing)} /></Card>
        <Card title="Lead type and mode of calling">
          <div className="lbl" style={{ marginBottom: 4 }}>Lead type</div><HBars data={tally(called, (s) => s.leadType)} onPick={by("Lead type", (s) => s.leadType)} />
          <div className="lbl" style={{ margin: "12px 0 4px" }}>Mode of calling</div><HBars data={tally(called, (s) => s.mode)} onPick={by("Mode", (s) => s.mode)} />
        </Card>
      </div>

      <SectionTitle title="Seller calling details" sub="Search any seller or brand; click a row for its full journey" />
      <Card>
        <DataTable cols={[C.id, C.brand, C.sellerName, C.agent, C.callDate, C.attempts, C.connectivity, C.disposition, C.level, C.niReason, C.agentRemark]} rows={called} rowKey={(s) => s.key} onRowClick={ui.openSeller} pageSize={25} search exportName="ajio-seller-calling-details" />
      </Card>
    </div>
  );
}
