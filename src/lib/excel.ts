// Browser-side check of an uploaded workbook, BEFORE anything is committed.
// Uses the same schema.json as the pipeline so the two never drift apart.
import * as XLSX from "xlsx";
import schema from "./schema.json";

type Spec = Record<string, { field: string; required?: boolean; type?: string }>;
const norm = (h: unknown) => String(h ?? "").replace(/ /g, " ").split("\n")[0].toLowerCase().replace(/\s+/g, " ").trim();
const blank = (v: unknown) => v == null || String(v).trim() === "";

export interface Check {
  errors: string[]; warnings: string[];
  summary?: { rows: number; uniqueIds: number; sharedIds: number; callRange: [string, string] | null; calendarRows: number; masterRows: number; poolRows: number; sheets: string[] };
}

function table(wb: XLSX.WorkBook, names: string[]) {
  const sheetName = wb.SheetNames.find((n) => names.some((x) => x.toLowerCase() === n.trim().toLowerCase()));
  if (!sheetName) return null;
  const aoa = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[sheetName], { header: 1, raw: true, defval: null });
  const hi = aoa.slice(0, 25).findIndex((r) => r.some((c) => norm(c) === schema.idHeader));
  if (hi < 0) return { sheetName, headerRow: -1, cols: new Map<string, number>(), rows: [] as unknown[][] };
  const seen: Record<string, number> = {};
  const cols = new Map<string, number>();
  aoa[hi].forEach((c, j) => {
    if (blank(c)) return;
    const n = norm(c); seen[n] = (seen[n] ?? 0) + 1;
    cols.set(seen[n] === 1 ? n : `${n}#${seen[n]}`, j);
  });
  return { sheetName, headerRow: hi, cols, rows: aoa.slice(hi + 1) };
}

export async function checkWorkbook(file: File, currentRows?: number): Promise<Check> {
  const out: Check = { errors: [], warnings: [] };
  if (!/\.xlsx?$/i.test(file.name)) { out.errors.push("Please choose an Excel file (.xlsx)."); return out; }
  let wb: XLSX.WorkBook;
  try { wb = XLSX.read(await file.arrayBuffer(), { type: "array", cellDates: true }); } catch { out.errors.push("This file could not be opened as an Excel workbook."); return out; }

  const found: Record<string, ReturnType<typeof table>> = {};
  for (const [key, sh] of Object.entries(schema.sheets)) {
    const t = table(wb, sh.names);
    found[key] = t;
    if (!t) { (sh.required ? out.errors : out.warnings).push(`${sh.required ? "Missing sheet" : "Optional sheet not found"}: "${sh.names[0]}"${sh.required ? "" : " (used for the pool total / onboarding details)"}.`); continue; }
    if (t.headerRow < 0) { out.errors.push(`Sheet "${t.sheetName}": could not find the header row (a column called "Netscribes Seller ID").`); continue; }
    const spec = (schema as unknown as Record<string, Spec>)[key];
    const missing = Object.entries(spec).filter(([k, v]) => v.required && !t.cols.has(k)).map(([k]) => k);
    if (missing.length) {
      const msg = `Sheet "${t.sheetName}" is missing column(s): ${missing.map((m) => `"${m}"`).join(", ")}.`;
      (sh.required ? out.errors : out.warnings).push(msg);
    }
    const softMissing = Object.entries(spec).filter(([k, v]) => !v.required && !t.cols.has(k) && !k.endsWith("#2")).map(([k]) => k);
    if (sh.required && softMissing.length && key === "tracker") out.warnings.push(`Tracker has no "${softMissing.slice(0, 6).join('", "')}"${softMissing.length > 6 ? ` and ${softMissing.length - 6} more` : ""} column - those fields will be blank.`);
  }
  if (out.errors.length) return out;

  const tr = found.tracker!;
  const idc = tr.cols.get(schema.idHeader)!, dc = tr.cols.get("date of calling")!;
  const rows = tr.rows.filter((r) => !blank(r[idc]));
  const ids = rows.map((r) => String(r[idc]).trim());
  const counts = new Map<string, number>(); ids.forEach((i) => counts.set(i, (counts.get(i) ?? 0) + 1));
  const sharedIds = [...counts.values()].filter((n) => n > 1).length;
  const toIso = (v: unknown): string => { if (v instanceof Date && !isNaN(+v)) return new Date(v.getTime() + 12 * 3600e3).toISOString().slice(0, 10); if (typeof v === "number" && v > 30000 && v < 80000) return new Date(Math.round((v - 25569) * 864e5)).toISOString().slice(0, 10); const t = String(v ?? "").trim(); const m = t.match(/^(\d{4}-\d{2}-\d{2})/); if (m) return m[1]; const q = Date.parse(t + " UTC"); return isNaN(q) ? "" : new Date(q).toISOString().slice(0, 10); };
  const dates = rows.map((r) => toIso(r[dc])).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort();
  const nCal = found.calendar!.rows.filter((r) => !blank(r[found.calendar!.cols.get(schema.idHeader)!])).length;
  const nMst = found.master ? found.master.rows.filter((r) => !blank(r[found.master!.cols.get(schema.idHeader)!])).length : 0;
  const nPool = found.pool ? found.pool.rows.filter((r) => !blank(r[found.pool!.cols.get(schema.idHeader)!])).length : 0;
  out.summary = { rows: rows.length, uniqueIds: counts.size, sharedIds, callRange: dates.length ? [dates[0], dates[dates.length - 1]] : null, calendarRows: nCal, masterRows: nMst, poolRows: nPool, sheets: Object.values(found).filter(Boolean).map((t) => t!.sheetName) };
  if (!rows.length) out.errors.push("The Seller Pool Tracker has no seller rows.");
  if (currentRows && rows.length < currentRows * 0.9) out.warnings.push(`This file has ${rows.length.toLocaleString("en-IN")} seller rows, ${Math.round((1 - rows.length / currentRows) * 100)}% fewer than the live data (${currentRows.toLocaleString("en-IN")}). Make sure it is the full, cumulative workbook.`);
  if (sharedIds) out.warnings.push(`${sharedIds} Seller ID(s) appear on more than one row. Each row is counted as its own seller (see Data quality).`);
  if (!dates.length) out.warnings.push('No readable "Date of calling" values were found; date-wise views will be empty.');
  return out;
}
