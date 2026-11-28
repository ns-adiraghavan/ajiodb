// ------------------------------------------------------------------
// ONE place for every number on the dashboard (doc requirement 10.10:
// "all reports use the same seller identification and calculation logic").
//
// Rules
//  * Row unit  : one tracker row = one seller record (Seller IDs can repeat; see Data quality).
//  * Event date: every metric is dated by its OWN activity date -
//                calls by Date of calling, registrations by Registration Date, go-live by
//                Catalogue Go-Live Date, and so on. Interested uses the Interested Date,
//                falling back to the call date when the date is blank.
//  * Window    : an OPEN window (no from/to) counts every seller with the property, dated or not.
//                A closed window counts only events whose date falls inside it.
//  * Nothing here is stored in JSON: totals are recomputed from rows on every load/filter.
// ------------------------------------------------------------------
import type { Seller } from "./types";

export interface Win { from: string | null; to: string | null }
export const OPEN: Win = { from: null, to: null };
export const isOpen = (w: Win) => !w.from && !w.to;
export function inWin(d: string | undefined | null, w: Win): boolean {
  if (!d) return false;
  if (w.from && d < w.from) return false;
  if (w.to && d > w.to) return false;
  return true;
}

export const interestedOn = (s: Seller) => s.interestedDate ?? (s.interested ? s.callDate : undefined);
export const attemptsOf = (s: Seller) => s.attempts ?? (s.callDate ? 1 : 0);

export type EventKey =
  | "allocated" | "contacted" | "connected" | "rnr" | "notReachable" | "callback" | "notInterested"
  | "interested" | "meeting" | "registration" | "activation" | "upload" | "golive";

interface EventDef { label: string; date: (s: Seller) => string | undefined; when: (s: Seller) => boolean }

export const EVENTS: Record<EventKey, EventDef> = {
  allocated: { label: "Sellers allocated", date: (s) => s.callDate, when: (s) => !!s.agent },
  contacted: { label: "Sellers contacted", date: (s) => s.callDate, when: (s) => !!s.callDate || (s.attempts ?? 0) >= 1 },
  connected: { label: "Connected sellers", date: (s) => s.callDate, when: (s) => s.connectivity === "Connected" },
  rnr: { label: "RNR (no response)", date: (s) => s.callDate, when: (s) => s.connectivity === "RNR (No Response)" },
  notReachable: { label: "Not reachable / switched off", date: (s) => s.callDate, when: (s) => s.connectivity === "Not Reachable / Switched Off" },
  callback: { label: "Callbacks required", date: (s) => s.callDate, when: (s) => s.disposition === "Call Back Requested" },
  notInterested: { label: "Not interested sellers", date: (s) => s.callDate, when: (s) => s.disposition === "Not Interested" },
  interested: { label: "Interested sellers", date: interestedOn, when: (s) => !!s.interested },
  meeting: { label: "Meetings scheduled", date: (s) => s.meetingDate, when: (s) => !!s.meetingDate },
  registration: { label: "Registrations completed", date: (s) => s.regDate, when: (s) => !!s.regDate },
  activation: { label: "Accounts activated", date: (s) => s.activationDate, when: (s) => !!s.activationDate },
  upload: { label: "Catalogues uploaded", date: (s) => s.uploadDate, when: (s) => !!s.uploadDate },
  golive: { label: "Catalogues live", date: (s) => s.goLiveDate, when: (s) => !!s.goLiveDate },
};

export function has(s: Seller, ev: EventKey, win: Win): boolean {
  const e = EVENTS[ev];
  if (!e.when(s)) return false;
  return isOpen(win) ? true : inWin(e.date(s), win);
}
export const list = (rows: Seller[], ev: EventKey, win: Win) => rows.filter((s) => has(s, ev, win));
export const count = (rows: Seller[], ev: EventKey, win: Win) => list(rows, ev, win).length;

export function liveOptionsTotal(rows: Seller[], win: Win): number {
  return rows.reduce((a, s) => a + (isOpen(win) || inWin(s.goLiveDate, win) ? s.liveOptions ?? 0 : 0), 0);
}
export function attemptsTotal(rows: Seller[], win: Win): number {
  return rows.reduce((a, s) => a + (isOpen(win) || inWin(s.callDate, win) ? attemptsOf(s) : 0), 0);
}

// ---------------------------------------------------------------- KPIs
export interface Kpis {
  pool: number; allocated: number; contacted: number; connected: number; interested: number; notInterested: number;
  callbacks: number; registration: number; activation: number; upload: number; golive: number; liveOptions: number;
  rnr: number; notReachable: number; meetings: number; attempts: number;
}
export function kpis(rows: Seller[], win: Win, poolTotal: number): Kpis {
  return {
    pool: poolTotal,
    allocated: count(rows, "allocated", win), contacted: count(rows, "contacted", win), connected: count(rows, "connected", win),
    interested: count(rows, "interested", win), notInterested: count(rows, "notInterested", win), callbacks: count(rows, "callback", win),
    registration: count(rows, "registration", win), activation: count(rows, "activation", win), upload: count(rows, "upload", win),
    golive: count(rows, "golive", win), liveOptions: liveOptionsTotal(rows, win), rnr: count(rows, "rnr", win),
    notReachable: count(rows, "notReachable", win), meetings: count(rows, "meeting", win), attempts: attemptsTotal(rows, win),
  };
}

// ---------------------------------------------------------------- tallies
export interface Tally { name: string; value: number }
export function tally(rows: Seller[], pick: (s: Seller) => string | undefined | null, order?: string[], missing?: string): Tally[] {
  const m = new Map<string, number>();
  for (const s of rows) {
    const k = pick(s) ?? missing;
    if (k == null) continue;
    m.set(k, (m.get(k) ?? 0) + 1);
  }
  const out = [...m].map(([name, value]) => ({ name, value }));
  if (order) {
    const idx = (n: string) => (order.includes(n) ? order.indexOf(n) : 999);
    return out.sort((a, b) => idx(a.name) - idx(b.name) || b.value - a.value);
  }
  return out.sort((a, b) => b.value - a.value || a.name.localeCompare(b.name));
}

// ---------------------------------------------------------------- day / week / month
export type Grain = "day" | "week" | "month";
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const utc = (d: string) => new Date(d + "T00:00:00Z");
const iso = (d: Date) => d.toISOString().slice(0, 10);
export const addDays = (d: string, n: number) => { const x = utc(d); x.setUTCDate(x.getUTCDate() + n); return iso(x); };
export const daysBetween = (a: string, b: string) => Math.round((utc(b).getTime() - utc(a).getTime()) / 86400000);

/** Weeks run Monday to Sunday (ISO). */
export function bucket(d: string, g: Grain): string {
  if (g === "day") return d;
  if (g === "month") return d.slice(0, 7);
  const dow = (utc(d).getUTCDay() + 6) % 7;
  return addDays(d, -dow);
}
export function periodEnd(key: string, g: Grain): string {
  if (g === "day") return key;
  if (g === "week") return addDays(key, 6);
  const [y, m] = key.split("-").map(Number);
  return iso(new Date(Date.UTC(y, m, 0)));
}
export function periodStart(key: string, g: Grain): string { return g === "month" ? key + "-01" : key; }
function nextPeriod(key: string, g: Grain): string {
  if (g === "day") return addDays(key, 1);
  if (g === "week") return addDays(key, 7);
  const [y, m] = key.split("-").map(Number);
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
}
export function periodLabel(key: string, g: Grain): string {
  if (g === "month") { const [y, m] = key.split("-").map(Number); return `${MONTHS[m - 1]} ${y}`; }
  const a = utc(periodStart(key, g));
  if (g === "day") return `${a.getUTCDate()} ${MONTHS[a.getUTCMonth()]}`;
  const b = utc(periodEnd(key, g));
  return a.getUTCMonth() === b.getUTCMonth()
    ? `${a.getUTCDate()}–${b.getUTCDate()} ${MONTHS[b.getUTCMonth()]}`
    : `${a.getUTCDate()} ${MONTHS[a.getUTCMonth()]} – ${b.getUTCDate()} ${MONTHS[b.getUTCMonth()]}`;
}

export interface ReportRow {
  period: string; label: string; start: string; end: string;
  allocated: number; contacted: number; attempts: number; connected: number; rnr: number; notReachable: number;
  callbacks: number; interested: number; notInterested: number; meetings: number; registrations: number;
  activations: number; uploads: number; goLive: number; liveOptions: number;
}
type Num = Exclude<keyof ReportRow, "period" | "label" | "start" | "end">;
const SPEC: [Num, EventKey | "attempts" | "liveOptions"][] = [
  ["allocated", "allocated"], ["contacted", "contacted"], ["connected", "connected"], ["rnr", "rnr"], ["notReachable", "notReachable"],
  ["callbacks", "callback"], ["interested", "interested"], ["notInterested", "notInterested"], ["meetings", "meeting"],
  ["registrations", "registration"], ["activations", "activation"], ["uploads", "upload"], ["goLive", "golive"],
  ["attempts", "attempts"], ["liveOptions", "liveOptions"],
];
const blankRow = (period: string, g: Grain): ReportRow => ({
  period, label: periodLabel(period, g), start: periodStart(period, g), end: periodEnd(period, g),
  allocated: 0, contacted: 0, attempts: 0, connected: 0, rnr: 0, notReachable: 0, callbacks: 0, interested: 0,
  notInterested: 0, meetings: 0, registrations: 0, activations: 0, uploads: 0, goLive: 0, liveOptions: 0,
});

export function report(rows: Seller[], g: Grain, win: Win): ReportRow[] {
  const m = new Map<string, ReportRow>();
  const row = (d: string) => { const k = bucket(d, g); let r = m.get(k); if (!r) { r = blankRow(k, g); m.set(k, r); } return r; };
  for (const s of rows) {
    for (const [col, ev] of SPEC) {
      if (ev === "attempts") { if (s.callDate && inWin(s.callDate, win)) row(s.callDate).attempts += attemptsOf(s); continue; }
      if (ev === "liveOptions") { if (s.goLiveDate && s.liveOptions && inWin(s.goLiveDate, win)) row(s.goLiveDate).liveOptions += s.liveOptions; continue; }
      const def = EVENTS[ev];
      const d = def.date(s);
      if (def.when(s) && d && inWin(d, win)) row(d)[col] += 1;
    }
  }
  const keys = [...m.keys()].sort();
  if (!keys.length) return [];
  const out: ReportRow[] = [];
  for (let k = keys[0]; k <= keys[keys.length - 1]; k = nextPeriod(k, g)) out.push(m.get(k) ?? blankRow(k, g));
  return out;
}

export function sumReport(rows: ReportRow[]): Record<Num, number> {
  const t = {} as Record<Num, number>;
  for (const [col] of SPEC) t[col] = rows.reduce((a, r) => a + r[col], 0);
  return t;
}

// ---------------------------------------------------------------- funnel / stage / agents
export function funnel(rows: Seller[], win: Win) {
  return [
    { key: "allocated" as EventKey, name: "Allocated", value: count(rows, "allocated", win) },
    { key: "connected" as EventKey, name: "Connected", value: count(rows, "connected", win) },
    { key: "interested" as EventKey, name: "Interested", value: count(rows, "interested", win) },
    { key: "registration" as EventKey, name: "Registered", value: count(rows, "registration", win) },
    { key: "activation" as EventKey, name: "Account activated", value: count(rows, "activation", win) },
    { key: "upload" as EventKey, name: "Catalogue uploaded", value: count(rows, "upload", win) },
    { key: "golive" as EventKey, name: "Catalogue live", value: count(rows, "golive", win) },
  ];
}

export const STAGES = ["Outreach WIP", "Onboarding WIP", "Awaiting AJIO Approval", "Cataloguing", "Inventory Upload", "Catalogue Go-Live"];
export const STAGE_HELP: Record<string, string> = {
  "Outreach WIP": "Still being contacted or followed up (callback, no response, unreachable, call dropped).",
  "Onboarding WIP": "Interested; registration / onboarding in progress.",
  "Awaiting AJIO Approval": "Details or registration awaiting approval from AJIO.",
  "Cataloguing": "Catalogue being prepared or processed.",
  "Inventory Upload": "Inventory upload in progress.",
  "Catalogue Go-Live": "Catalogue is live on AJIO.",
};
export const stageCounts = (rows: Seller[]) =>
  STAGES.map((name) => ({ name, value: rows.filter((s) => s.stage === name).length }));

export interface AgentRow {
  agent: string; allocated: number; contacted: number; attempts: number; connected: number; rnr: number;
  interested: number; notInterested: number; callbacks: number; meetings: number; connectRate: number; interestRate: number;
}
export function agentTable(rows: Seller[], win: Win): AgentRow[] {
  const agents = [...new Set(rows.map((s) => s.agent).filter(Boolean) as string[])];
  const out = agents.map((agent) => {
    const r = rows.filter((s) => s.agent === agent);
    const contacted = count(r, "contacted", win), connected = count(r, "connected", win), interested = count(r, "interested", win);
    return {
      agent, allocated: count(r, "allocated", win), contacted, attempts: attemptsTotal(r, win), connected,
      rnr: count(r, "rnr", win), interested, notInterested: count(r, "notInterested", win), callbacks: count(r, "callback", win),
      meetings: count(r, "meeting", win), connectRate: contacted ? connected / contacted : 0, interestRate: connected ? interested / connected : 0,
    };
  });
  return out.filter((a) => a.allocated || a.contacted || a.interested).sort((a, b) => b.allocated - a.allocated || a.agent.localeCompare(b.agent));
}

// ---------------------------------------------------------------- interested / meetings
export function interestedBlock(rows: Seller[], win: Win) {
  const P = list(rows, "interested", win);
  return {
    sellers: P,
    total: P.length,
    meetings: P.filter((s) => s.meetingDate),
    pendingMeetings: P.filter((s) => !s.meetingDate),
    registered: P.filter((s) => s.regDate),
    scpDone: P.filter((s) => s.scp === "Done"),
    scpPending: P.filter((s) => s.scp !== "Done"),
  };
}

// ---------------------------------------------------------------- pending onboarding
export interface Pending { seller: Seller; activity: string; since: string; days: number | null; remark?: string }
export const PENDING_ACTIVITIES = ["Registration pending", "Account activation pending", "Catalogue upload pending", "Go-live pending"] as const;
export function pendingOnboarding(rows: Seller[], asOf: string | null): Pending[] {
  const out: Pending[] = [];
  for (const s of rows) {
    if (!s.interested || s.goLiveDate) continue;
    let activity: string, since: string | undefined;
    if (s.uploadDate) { activity = "Go-live pending"; since = s.uploadDate; }
    else if (s.activationDate) { activity = "Catalogue upload pending"; since = s.activationDate; }
    else if (s.regDate) { activity = "Account activation pending"; since = s.regDate; }
    else { activity = "Registration pending"; since = interestedOn(s); }
    out.push({
      seller: s, activity, since: since ?? "", days: since && asOf ? Math.max(0, daysBetween(since, asOf)) : null,
      remark: s.calRemark || s.remarks || s.agentRemark,
    });
  }
  return out.sort((a, b) => (b.days ?? -1) - (a.days ?? -1));
}

// ---------------------------------------------------------------- competitor buckets
export const CATALOG_BUCKETS: [string, number, number][] = [["Under 100", 0, 99], ["100–149", 100, 149], ["150–199", 150, 199], ["200 and above", 200, Infinity]];
export const INVENTORY_BUCKETS: [string, number, number][] = [["Under 300", 0, 299], ["300–499", 300, 499], ["500–699", 500, 699], ["700–1,000", 700, 1000], ["Above 1,000", 1001, Infinity]];
export function bucketize(vals: (number | undefined)[], buckets: [string, number, number][]): Tally[] {
  const v = vals.filter((x): x is number => typeof x === "number");
  return buckets.map(([name, lo, hi]) => ({ name, value: v.filter((x) => x >= lo && x < hi + 1).length }));
}

// ---------------------------------------------------------------- filters
export interface Filters {
  q: string; agent: string[]; category: string[]; stage: string[]; disposition: string[];
  connectivity: string[]; level: string[]; priority: string[]; competitor: string[];
}
export const NO_FILTERS: Filters = { q: "", agent: [], category: [], stage: [], disposition: [], connectivity: [], level: [], priority: [], competitor: [] };
export const FILTER_FIELDS: { key: Exclude<keyof Filters, "q">; label: string; pick: (s: Seller) => string | undefined }[] = [
  { key: "agent", label: "Agent", pick: (s) => s.agent },
  { key: "category", label: "Category", pick: (s) => s.category },
  { key: "stage", label: "Current stage", pick: (s) => s.stage },
  { key: "disposition", label: "Call disposition", pick: (s) => s.disposition },
  { key: "connectivity", label: "Connectivity", pick: (s) => s.connectivity },
  { key: "level", label: "Interested level", pick: (s) => s.level },
  { key: "priority", label: "Priority", pick: (s) => s.priority },
  { key: "competitor", label: "Competitor platform", pick: (s) => s.competitor },
];
export function applyFilters(rows: Seller[], f: Filters): Seller[] {
  const q = f.q.trim().toLowerCase();
  return rows.filter((s) => {
    if (q && ![s.id, s.brand, s.sellerName, s.compBrand].some((x) => x && x.toLowerCase().includes(q))) return false;
    for (const ff of FILTER_FIELDS) {
      const sel = f[ff.key];
      if (sel.length && !sel.includes(ff.pick(s) ?? "")) return false;
    }
    return true;
  });
}
export const activeFilterCount = (f: Filters) => (f.q.trim() ? 1 : 0) + FILTER_FIELDS.reduce((a, ff) => a + (f[ff.key].length ? 1 : 0), 0);

/** Sellers with ANY dated activity inside the window (used by seller tables). Open window = everyone. */
export function touched(rows: Seller[], win: Win): Seller[] {
  if (isOpen(win)) return rows;
  return rows.filter((s) => [s.callDate, interestedOn(s), s.meetingDate, s.regDate, s.activationDate, s.uploadDate, s.goLiveDate].some((d) => inWin(d, win)));
}

export function dateBounds(rows: Seller[]): [string, string] | null {
  const ds = rows.flatMap((s) => [s.callDate, interestedOn(s), s.regDate, s.activationDate, s.uploadDate, s.goLiveDate]).filter(Boolean) as string[];
  if (!ds.length) return null;
  return [ds.reduce((a, b) => (a < b ? a : b)), ds.reduce((a, b) => (a > b ? a : b))];
}

export function uniqueValues(rows: Seller[], pick: (s: Seller) => string | undefined): string[] {
  return [...new Set(rows.map(pick).filter(Boolean) as string[])].sort((a, b) => a.localeCompare(b));
}
