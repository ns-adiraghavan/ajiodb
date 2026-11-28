// Checks src/data/metrics.ts (the code the browser runs) against numbers recomputed from the raw workbook by pandas.
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { kpis, report, sumReport, agentTable, count, OPEN, pendingOnboarding, stageCounts, tally } from "../src/data/metrics";
import type { Seller } from "../src/data/types";

const rows: Seller[] = JSON.parse(readFileSync("public/data/sellers.json", "utf8")).rows;
const meta = JSON.parse(readFileSync("public/data/meta.json", "utf8"));
const py = `
import pandas as pd, json, warnings; warnings.filterwarnings("ignore")
t=pd.read_excel("data/incoming/latest.xlsx",sheet_name="Seller Pool Tracker",header=3)
t.columns=[str(c).split("\\n")[0].strip().lower() for c in t.columns]
t=t[t["netscribes seller id"].notna()]
d=t["call disposition"].str.strip().str.lower(); c=t["connectivity status"].str.strip().str.lower()
i=t["interested date"].notna()|d.eq("interested for onboarding")
cd=pd.to_datetime(t["date of calling"]).dt.strftime("%Y-%m-%d")
wk=(pd.to_datetime(t["date of calling"])-pd.to_timedelta(pd.to_datetime(t["date of calling"]).dt.dayofweek,unit="D")).dt.strftime("%Y-%m-%d")
out={"allocated":len(t),"connected":int(c.eq("connected").sum()),"interested":int(i.sum()),
"notInterested":int((d.eq("not interested")&~i).sum()),"callbacks":int((d.eq("call back requested")&~i).sum()),
"registration":int(t["registration date"].notna().sum()),"attempts":int(t["attempted"].fillna(1).sum()),
"day_1125":{"contacted":int((cd=="2026-11-25").sum()),"connected":int(((cd=="2026-11-25")&c.eq("connected")).sum()),
"rnr":int(((cd=="2026-11-25")&c.str.startswith("rnr")).sum())},
"week_1123":{"contacted":int((wk=="2026-11-23").sum()),"attempts":int(t.loc[wk=="2026-11-23","attempted"].fillna(1).sum())},
"agent_Arijit Nag":{"allocated":int((t["allocations"]=="Arijit Nag").sum()),"connected":int(((t["allocations"]=="Arijit Nag")&c.eq("connected")).sum())}}
print(json.dumps(out))`;
const ref = JSON.parse(execFileSync("python3", ["-I", "-c", py], { encoding: "utf8" }));

let fails = 0;
const eq = (name: string, got: unknown, want: unknown) => { const ok = got === want; if (!ok) fails++; console.log(ok ? "PASS" : "FAIL", name, got, ok ? "" : `(expected ${want})`); };

const k = kpis(rows, OPEN, meta.poolTotal);
eq("allocated", k.allocated, ref.allocated);
eq("contacted = allocated", k.contacted, ref.allocated);
eq("connected", k.connected, ref.connected);
eq("interested", k.interested, ref.interested);
eq("notInterested", k.notInterested, ref.notInterested);
eq("callbacks", k.callbacks, ref.callbacks);
eq("registration >= tracker", k.registration >= ref.registration, true);
eq("attempts", k.attempts, ref.attempts);
eq("pool", k.pool, meta.poolTotal);

const day = report(rows, "day", OPEN);
const d25 = day.find((r) => r.period === "2026-11-25")!;
eq("day 25 Nov contacted", d25.contacted, ref.day_1125.contacted);
eq("day 25 Nov connected", d25.connected, ref.day_1125.connected);
eq("day 25 Nov rnr", d25.rnr, ref.day_1125.rnr);
eq("day grain has no gaps (22 Nov present as zero)", day.find((r) => r.period === "2026-11-22")?.contacted, 0);
const wk = report(rows, "week", OPEN);
const w23 = wk.find((r) => r.period === "2026-11-23")!;
eq("week 23 Nov contacted", w23.contacted, ref.week_1123.contacted);
eq("week 23 Nov attempts", w23.attempts, ref.week_1123.attempts);
eq("week label", w23.label, "23–29 Nov");
eq("day/week/month totals agree (contacted)", [sumReport(day).contacted, sumReport(wk).contacted, sumReport(report(rows, "month", OPEN)).contacted].join("/"), `${k.contacted}/${k.contacted}/${k.contacted}`);
eq("day/week totals agree (interested)", sumReport(day).interested, sumReport(wk).interested);
eq("day total interested == KPI", sumReport(day).interested, k.interested);
const a = agentTable(rows, OPEN).find((x) => x.agent === "Arijit Nag")!;
eq("agent allocated", a.allocated, ref["agent_Arijit Nag"].allocated);
eq("agent connected", a.connected, ref["agent_Arijit Nag"].connected);
eq("agent table sums to allocated", agentTable(rows, OPEN).reduce((x, r) => x + r.allocated, 0), k.allocated);
const win = { from: "2026-11-24", to: "2026-11-25" };
eq("window: contacted", count(rows, "contacted", win), report(rows, "day", win).reduce((x, r) => x + r.contacted, 0));
const pend = pendingOnboarding(rows, meta.dataAsOf);
eq("pending = interested not live", pend.length, k.interested - k.golive);
eq("stage counts cover outreach+onboarding sellers", stageCounts(rows).reduce((x, s) => x + s.value, 0), rows.filter((s) => s.stage).length);
console.log("disposition tally", JSON.stringify(tally(rows, (s) => s.disposition)));
console.log(fails ? `\n${fails} FAILED` : "\nALL PASS");
process.exit(fails ? 1 : 0);
