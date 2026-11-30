"""
AJIO x Netscribes - Seller Pool dashboard: workbook -> clean, joined seller rows.

Pure functions, no file output. `pipeline.py` writes the JSON and handles versions.

Rules (see docs/BUILD_PLAN.md):
  * One row per Seller Pool Tracker row that has a Netscribes Seller ID.
  * Interested Calendar + Sheet8 are joined on Seller ID (brand-matched when an ID repeats).
    Tracker wins on overlaps; the other sheets only fill blanks. Conflicts are reported.
  * Nothing is fabricated: missing stays missing.  KPIs are NOT computed here - the browser
    computes every KPI from these rows (src/data/metrics.ts).
"""
from __future__ import annotations

from difflib import SequenceMatcher
import json
import math
import re
from collections import Counter, defaultdict
from datetime import date, datetime, time
from pathlib import Path

import pandas as pd

SCHEMA = json.loads((Path(__file__).resolve().parent.parent / "src/lib/schema.json").read_text(encoding="utf-8"))

# --------------------------------------------------------------------------- helpers

def norm_header(h) -> str:
    s = str(h).replace("\xa0", " ")
    s = s.split("\n")[0].lower()
    return re.sub(r"\s+", " ", s).strip()


def slug(s) -> str:
    return re.sub(r"[^a-z0-9]", "", str(s).lower())


def blank(v) -> bool:
    if v is None:
        return True
    if isinstance(v, float) and math.isnan(v):
        return True
    if v is pd.NaT:
        return True
    if isinstance(v, str) and v.strip() == "":
        return True
    return False


def clean_str(v):
    if blank(v):
        return None
    if isinstance(v, (datetime, date, pd.Timestamp)):
        return v.strftime("%Y-%m-%d")
    if isinstance(v, float) and v.is_integer():
        v = int(v)
    s = re.sub(r"\s+", " ", str(v).replace("\xa0", " ")).strip()
    return s or None


def to_date(v):
    if blank(v):
        return None, False
    try:
        if isinstance(v, (int, float)) and not isinstance(v, bool):
            d = pd.to_datetime(v, unit="D", origin="1899-12-30")
        else:
            d = pd.to_datetime(v, errors="raise", dayfirst=True)
        return d.strftime("%Y-%m-%d"), False
    except Exception:
        return None, True


def to_num(v):
    if blank(v):
        return None, False
    try:
        f = float(str(v).replace(",", "").strip())
        return (int(f) if f.is_integer() else round(f, 2)), False
    except Exception:
        return None, True


def to_time(v):
    if blank(v):
        return None
    if isinstance(v, (time, datetime, pd.Timestamp)):
        return v.strftime("%H:%M")
    return clean_str(v)


# --------------------------------------------------------------------------- canonical value maps

def _canon(mapping: dict, v, unmapped: Counter, field: str):
    s = clean_str(v)
    if s is None:
        return None
    k = slug(s)
    for pat, label in mapping.items():
        if k == pat or (pat.endswith("*") and k.startswith(pat[:-1])):
            return label
    unmapped[(field, s)] += 1
    return s


CONNECTIVITY = {"connected": "Connected", "rnr*": "RNR (No Response)", "notreachable*": "Not Reachable / Switched Off"}
DISPOSITION = {
    "rnr*": "RNR (No Response)",
    "callbackrequested": "Call Back Requested",
    "notinterested": "Not Interested",
    "callpickeddisconnected": "Picked & Disconnected",
    "notreachable*": "Not Reachable / Switched Off",
    "interestedforonboarding": "Interested for Onboarding",
    "interestedforsamservice": "Interested (SAM service)",
}
LEVEL = {"hot": "Hot", "warm": "Warm", "cold": "Cold"}
EXISTING = {"yes": "Yes", "no": "No", "pending": "Yet to identify"}
NI_REASON = {
    "businessisclosed": "Business closed",
    "nocurrentrequirement": "No current requirement",
    "trademarkcertificatenotavaiable": "Trademark certificate not available",
    "trademarkcertificatenotavailable": "Trademark certificate not available",
    "workinothercategory": "Works in other category",
    "marginissue": "Margin issue",
    "inventoryissue": "Inventory issue",
}
CATEGORY = {
    "womensethnic": "Women's Ethnic", "womensethnicwear": "Women's Ethnic",
    "womenswesternwear": "Women's Western Wear", "womenswestern": "Women's Western Wear",
    "mensethnicwear": "Men's Ethnic Wear", "mensethnic": "Men's Ethnic Wear",
    "menswesternwear": "Men's Western Wear", "menswestern": "Men's Western Wear",
    "jewellery": "Jewellery", "kidswear": "Kids Wear",
    "womensfootwear": "Women's Footwear", "mensfootwear": "Men's Footwear",
    "luggagetravelaccessories": "Luggage, Travel & Accessories",
}
STAGES = ["Outreach WIP", "Onboarding WIP", "Awaiting AJIO Approval", "Cataloguing", "Inventory Upload", "Catalogue Go-Live"]
STAGE = {slug(s): s for s in STAGES}
STAGE["cataloguegolive"] = "Catalogue Go-Live"
STAGE["golive"] = "Catalogue Go-Live"
PRIORITY = {"high": "High", "medium": "Medium", "low": "Low"}
SCP = {"done": "Done", "pending": "Pending"}
OPEN_OUTCOMES = {"Call Back Requested", "RNR (No Response)", "Not Reachable / Switched Off", "Picked & Disconnected"}

# --------------------------------------------------------------------------- reading

class WorkbookError(Exception):
    pass


def _find_sheet(xl: pd.ExcelFile, names):
    lookup = {n.strip().lower(): n for n in xl.sheet_names}
    for n in names:
        if n.lower() in lookup:
            return lookup[n.lower()]
    return None


def _read_table(xl, sheet, spec: dict, id_header: str):
    """Return (rows[dict field->raw], header_row_index, missing_required[list], unknown_headers[list])."""
    raw = xl.parse(sheet, header=None, dtype=object)
    hdr_idx = None
    for i in range(min(25, len(raw))):
        if any(norm_header(c) == id_header for c in raw.iloc[i].tolist() if not blank(c)):
            hdr_idx = i
            break
    if hdr_idx is None:
        raise WorkbookError(f'Sheet "{sheet}": could not find the header row (a column called "Netscribes Seller ID").')
    seen = Counter()
    cols = {}
    for j, c in enumerate(raw.iloc[hdr_idx].tolist()):
        if blank(c):
            continue
        n = norm_header(c)
        seen[n] += 1
        key = n if seen[n] == 1 else f"{n}#{seen[n]}"
        if key in spec:
            cols[j] = spec[key]["field"]
    missing = [k for k, v in spec.items() if v.get("required") and v["field"] not in cols.values()]
    rows = []
    for i in range(hdr_idx + 1, len(raw)):
        r = raw.iloc[i].tolist()
        rec = {f: r[j] for j, f in cols.items() if j < len(r)}
        rows.append(rec)
    return rows, hdr_idx, missing, cols


def _coerce(rec: dict, spec: dict, issues: list, ctx: str):
    """Apply type coercion declared in the schema; returns a new dict of cleaned values."""
    by_field = {v["field"]: v for v in spec.values()}
    out = {}
    for f, v in rec.items():
        t = by_field.get(f, {}).get("type")
        if t == "date":
            val, bad = to_date(v)
            if bad:
                issues.append((ctx, f, clean_str(v)))
        elif t == "num":
            val, bad = to_num(v)
            if bad:
                issues.append((ctx, f, clean_str(v)))
        elif t == "time":
            val = to_time(v)
        else:
            val = clean_str(v)
        out[f] = val
    return out


def read_workbook(path: str | Path):
    xl = pd.ExcelFile(path)
    found = {}
    errors = []
    for key, sh in SCHEMA["sheets"].items():
        name = _find_sheet(xl, sh["names"])
        if name is None and sh["required"]:
            errors.append(f'Missing sheet "{sh["names"][0]}"')
        found[key] = name
    if errors:
        raise WorkbookError("; ".join(errors))
    out = {"sheets": found, "bad_values": [], "unmapped": Counter()}
    for key in ("tracker", "calendar", "master", "pool"):
        if not found.get(key):
            out[key] = []
            continue
        rows, _, missing, _cols = _read_table(xl, found[key], SCHEMA[key], SCHEMA["idHeader"])
        if missing and SCHEMA["sheets"][key]["required"]:
            labels = ", ".join(f'"{m}"' for m in missing)
            raise WorkbookError(f'Sheet "{found[key]}" is missing required column(s): {labels}')
        cleaned = [_coerce(r, SCHEMA[key], out["bad_values"], found[key]) for r in rows]
        out[key] = [r for r in cleaned if r.get("id")]
    return out


# --------------------------------------------------------------------------- build

ROW_FIELDS = [
    "id", "key", "brand", "sellerName", "agent", "callDate", "attempts", "mode", "connectivity",
    "disposition", "dispositionLogged", "interested", "level", "niReason", "existing", "leadType", "agentRemark",
    "category", "competitor", "compBrand", "compLink", "compCatalog", "compInventory", "ajioInventory",
    "margin", "priceBracket", "commission", "stage", "stageSource", "priority", "remarks",
    "interestedDate", "regDate", "activationDate", "uploadDate", "goLiveDate", "liveOptions",
    "meetingDate", "meetingTime", "meetLink", "calConnectivity", "scp", "calRemark", "flags",
]


def build(path: str | Path) -> dict:
    wb = read_workbook(path)
    unmapped: Counter = wb["unmapped"]
    dq = []  # list of {code, severity, title, detail, count, rows[]}

    def add(code, severity, title, detail, items):
        if items:
            dq.append({"code": code, "severity": severity, "title": title, "detail": detail,
                       "count": len(items), "rows": items[:60]})

    tracker = wb["tracker"]
    # ---- ids / keys
    id_counts = Counter(r["id"] for r in tracker)
    used_keys = Counter()
    for r in tracker:
        k = f'{r["id"]}|{slug(r.get("brand") or "")}'
        used_keys[k] += 1
        r["key"] = k if used_keys[k] == 1 else f"{k}#{used_keys[k]}"

    # ---- index secondary sheets
    def index(rows):
        d = defaultdict(list)
        for r in rows:
            d[r["id"]].append(r)
        return d

    cal_idx, mst_idx = index(wb["calendar"]), index(wb["master"])
    tracker_ids = set(id_counts)

    def pick(cands, brand, brand_fields):
        """Pick the matching row among candidates sharing an ID."""
        if not cands:
            return None
        if len(cands) == 1:
            only = cands[0]
            # a repeated tracker ID must not silently attach to a differently-named row
            return only
        b = slug(brand or "")
        for c in cands:
            if any(slug(c.get(f) or "") == b for f in brand_fields):
                return c
        return None

    rows, pii = [], {}
    conflicts = defaultdict(list)
    cal_used, mst_used = set(), set()
    for t in tracker:
        brand = t.get("brand")
        shared = id_counts[t["id"]] > 1
        cal = pick(cal_idx.get(t["id"], []), brand, ["brand"])
        mst = pick(mst_idx.get(t["id"], []), brand, ["brand"])
        # A secondary row (Calendar / Sheet8) is only trusted when its brand matches the tracker brand, for every ID,
        # so an ID typo cannot pull another brand's Interested Date, stage or contact details onto this seller.
        # Rows that are dropped here are listed in the data-quality report as unmatched.
        def same_brand(other):
            a, b = slug(other.get("brand") or ""), slug(brand or "")
            if not (a and b):
                return False
            if a == b or (min(len(a), len(b)) >= 5 and (a in b or b in a)):
                return True
            return SequenceMatcher(None, a, b).ratio() >= 0.85  # tolerate small typos, e.g. "Jacke" vs "Jack"
        if cal and not same_brand(cal):
            cal = None
        if mst and not same_brand(mst):
            mst = None
        if cal:
            cal_used.add(id(cal))
        if mst:
            mst_used.add(id(mst))

        o = {"id": t["id"], "key": t["key"], "brand": brand}
        for f in ("sellerName", "agent", "callDate", "attempts", "agentRemark", "leadType", "commission", "attempts"):
            o[f] = t.get(f)
        o["mode"] = _canon({"phone": "Phone", "convox": "Convox", "whatsapp": "WhatsApp"}, t.get("mode"), unmapped, "Mode of calling")
        o["connectivity"] = _canon(CONNECTIVITY, t.get("connectivity"), unmapped, "Connectivity Status")
        logged = _canon(DISPOSITION, t.get("disposition"), unmapped, "Call Disposition")
        o["dispositionLogged"] = logged
        o["level"] = _canon(LEVEL, t.get("level"), unmapped, "Interested Level")
        o["niReason"] = _canon(NI_REASON, t.get("niReason"), unmapped, "Not Interested Reasons")
        o["existing"] = _canon(EXISTING, t.get("existing"), unmapped, "Existing on Ajio")
        o["priority"] = _canon(PRIORITY, t.get("priority"), unmapped, "Priority")

        def merged(field, canon=None):
            """tracker value, else Sheet8 value; report disagreement."""
            tv = t.get(field)
            mv = mst.get(field) if mst else None
            if canon:
                tv = _canon(canon, tv, unmapped, field)
                mv = _canon(canon, mv, unmapped, field)
            if tv is not None and mv is not None and tv != mv:
                conflicts[field].append({"key": t["key"], "id": t["id"], "brand": brand, "detail": f"Tracker: {tv} | Sheet8: {mv}"})
            return tv if tv is not None else mv

        o["category"] = merged("category", CATEGORY)
        o["competitor"] = (lambda v: v.title() if v else None)(merged("competitor"))
        for f in ("compLink", "compCatalog", "compInventory", "ajioInventory", "margin", "liveOptions"):
            o[f] = merged(f)
        o["compBrand"] = merged("compBrand")
        o["priceBracket"] = mst.get("priceBracket") if mst else None
        for f in ("interestedDate", "regDate", "activationDate", "uploadDate", "goLiveDate"):
            if f == "regDate":
                tv = t.get(f)
                cv = cal.get("regDate") if cal else None
                mv = mst.get(f) if mst else None
                if tv and cv and tv != cv:
                    conflicts["regDate"].append({"key": t["key"], "id": t["id"], "brand": brand, "detail": f"Tracker: {tv} | Calendar: {cv}"})
                o[f] = tv or cv or mv
            else:
                o[f] = merged(f)
        remarks = [x for x in (t.get("remarks"), mst.get("buComment") if mst else None) if x]
        o["remarks"] = " | ".join(dict.fromkeys(remarks)) or None
        o["meetingDate"] = cal.get("meetingDate") if cal else None
        o["meetingTime"] = cal.get("meetingTime") if cal else None
        o["meetLink"] = cal.get("meetLink") if cal else None
        o["calConnectivity"] = _canon(CONNECTIVITY, cal.get("calConnectivity"), unmapped, "Calendar connectivity") if cal else None
        o["scp"] = _canon(SCP, cal.get("scp"), unmapped, "SCP Submission Status") if cal else None
        o["calRemark"] = cal.get("calRemark") if cal else None

        # ---- reconciliation: ONE definition of "interested" used by every tab
        interested = bool(o["interestedDate"]) or logged == "Interested for Onboarding"
        o["interested"] = interested
        o["disposition"] = "Interested for Onboarding" if interested else logged

        # ---- stage
        stage_logged = _canon(STAGE, t.get("stage") if t.get("stage") else (mst.get("stage") if mst else None), unmapped, "Current Stage")
        if o["goLiveDate"] and stage_logged != "Catalogue Go-Live":
            stage, src = "Catalogue Go-Live", "derived"
        elif stage_logged:
            stage, src = stage_logged, "logged"
        elif interested:
            stage, src = "Onboarding WIP", "derived"
        elif o["disposition"] in OPEN_OUTCOMES:
            stage, src = "Outreach WIP", "derived"
        else:
            stage, src = None, None
        o["stage"], o["stageSource"] = stage, src

        flags = []
        if shared:
            flags.append("dupId")
        if o["interestedDate"] and logged != "Interested for Onboarding":
            flags.append("dispConflict")
        o["flags"] = flags or None
        rows.append({k: o.get(k) for k in ROW_FIELDS})

        contact = {"email": t.get("email") or (mst.get("email") if mst else None),
                   "phone": t.get("phone") or (mst.get("phone") if mst else None),
                   "altPhone": t.get("altPhone")}
        contact = {k: v for k, v in contact.items() if v}
        if contact:
            pii[t["key"]] = contact

    # ---- compact: drop None values
    rows = [{k: v for k, v in r.items() if v is not None} for r in rows]

    # ---- data-quality report
    def items(sel, detail=lambda r: ""):
        return [{"key": r["key"], "id": r["id"], "brand": r.get("brand"), "detail": detail(r)} for r in sel]

    shared_ids = [i for i, n in id_counts.items() if n > 1]
    add("dup_id", "warn", "Seller ID shared by more than one brand",
        "Each tracker row is counted as its own seller. Ask the team to give each brand a unique Netscribes Seller ID.",
        items([r for r in rows if r["id"] in shared_ids], lambda r: f'ID {r["id"]} appears {id_counts[r["id"]]} times'))
    add("disp_conflict", "warn", "Interested Date present but logged disposition is different",
        "Counted as Interested (the dated milestone wins). The logged disposition is kept on the seller record.",
        items([r for r in rows if "dispConflict" in (r.get("flags") or [])],
              lambda r: f'Logged: {r.get("dispositionLogged")} | Interested Date: {r.get("interestedDate")}'))
    add("interested_no_date", "info", "Disposition is Interested but Interested Date is blank",
        "Counted as Interested; the call date is used as the interest date in date-wise views.",
        items([r for r in rows if r.get("interested") and not r.get("interestedDate")], lambda r: f'Called {r.get("callDate")}'))
    add("sam", "info", "Interested for SAM service",
        "Shown as its own disposition and not counted as onboarding interest.",
        items([r for r in rows if r.get("disposition") == "Interested (SAM service)"], lambda r: r.get("agentRemark") or ""))
    cal_orphans = [r for r in wb["calendar"] if id(r) not in cal_used]
    add("calendar_unmatched", "warn", "Interested Calendar rows that do not match a tracker seller",
        "Not shown in any seller view. Check the Seller ID / brand on the calendar sheet.",
        [{"key": r["id"], "id": r["id"], "brand": r.get("brand"), "detail": "No tracker row with this ID and brand"} for r in cal_orphans])
    mst_orphans = [r for r in wb["master"] if id(r) not in mst_used]
    add("master_unmatched", "warn", "Sheet8 rows that do not match a tracker seller",
        "Not shown in any seller view. Check the Seller ID / seller name on Sheet8.",
        [{"key": r["id"], "id": r["id"], "brand": r.get("brand") or r.get("compBrand"), "detail": "No tracker row with this ID and brand"} for r in mst_orphans])
    cal_ids = {r["id"] for r in wb["calendar"]}
    add("interested_not_in_calendar", "info", "Interested sellers missing from the Interested Calendar",
        "Counted as meeting pending and SCP pending.",
        items([r for r in rows if r.get("interested") and r["id"] not in cal_ids]))
    for f, label in (("category", "Category"), ("competitor", "Competitor platform"), ("compCatalog", "Competitor catalogue size"),
                     ("compInventory", "Competitor inventory"), ("stage", "Current stage"), ("interestedDate", "Interested date"), ("regDate", "Registration date")):
        add(f"conflict_{f}", "info", f"{label}: Tracker and other sheets disagree",
            "Tracker value is used.", conflicts.get(f, []))
    out_of_order = []
    for r in rows:
        if r.get("interestedDate") and r.get("callDate") and r["interestedDate"] < r["callDate"]:
            out_of_order.append({"key": r["key"], "id": r["id"], "brand": r.get("brand"),
                                 "detail": f'Interested {r["interestedDate"]} is before Date of calling {r["callDate"]}'})
        chain = [("interestedDate", "Interested"), ("regDate", "Registration"), ("activationDate", "Activation"), ("uploadDate", "Catalogue upload"), ("goLiveDate", "Go-live")]
        present = [(r[f], n) for f, n in chain if r.get(f)]
        for (d1, n1), (d2, n2) in zip(present, present[1:]):
            if d2 < d1:
                out_of_order.append({"key": r["key"], "id": r["id"], "brand": r.get("brand"), "detail": f"{n2} {d2} is before {n1} {d1}"})
    add("dates_out_of_order", "info", "Milestone dates out of sequence", "Shown as entered.", out_of_order)
    add("stage_gap", "warn", "Milestone dates beyond the logged stage",
        "Example: a registration date but the stage still says Onboarding WIP.",
        [{"key": r["key"], "id": r["id"], "brand": r.get("brand"), "detail": f'Stage {r.get("stage")} but {n} date present'}
         for r in rows for f, n, ok in (("activationDate", "activation", ("Cataloguing", "Inventory Upload", "Catalogue Go-Live")),
                                         ("uploadDate", "catalogue upload", ("Inventory Upload", "Catalogue Go-Live")))
         if r.get(f) and r.get("stage") not in ok])
    add("attempts_outlier", "info", "Unusually high calling attempts (more than 5)", "Check for a typing error.",
        items([r for r in rows if (r.get("attempts") or 0) > 5], lambda r: f'{r.get("attempts")} attempts'))
    add("missing_call_fields", "warn", "Tracker rows missing agent or call date", "Excluded from agent and date-wise views where blank.",
        items([r for r in rows if not r.get("agent") or not r.get("callDate")]))
    dup_brand = Counter(slug(r.get("brand") or "") for r in rows)
    add("dup_brand", "info", "Same brand name appears on more than one row", "Check these are different sellers.",
        items([r for r in rows if dup_brand[slug(r.get("brand") or "")] > 1]))
    add("bad_values", "warn", "Cells that could not be read as a date or number", "Treated as blank.",
        [{"key": c, "id": c, "brand": None, "detail": f"{f}: '{v}'"} for c, f, v in wb["bad_values"]])
    add("unmapped", "info", "Values not recognised by the standard lists", "Shown as typed. Add to the mapping if they should be grouped.",
        [{"key": f, "id": f, "brand": None, "detail": f"'{v}' x{n}"} for (f, v), n in sorted(unmapped.items())])

    # ---- pool
    pool_ids = {r["id"] for r in wb["pool"]} | tracker_ids
    pool_total = len(pool_ids) if wb["pool"] else len(tracker_ids)
    pool_gap = [i for i in tracker_ids if wb["pool"] and i not in {r["id"] for r in wb["pool"]}]
    add("not_in_pool", "info", "Tracker sellers not listed on the pool sheet (Sheet7)",
        "Added to the total pool count.", [{"key": i, "id": i, "brand": None, "detail": ""} for i in sorted(pool_gap)])

    dates = [d for r in rows for d in (r.get(f) for f in ("callDate", "interestedDate", "regDate", "activationDate", "uploadDate", "goLiveDate")) if d]
    meta = {
        "dataAsOf": max(dates) if dates else None,
        "callDateRange": [min(r["callDate"] for r in rows if r.get("callDate")), max(r["callDate"] for r in rows if r.get("callDate"))] if any(r.get("callDate") for r in rows) else None,
        "poolTotal": pool_total,
        "poolSheet": bool(wb["pool"]),
        "counts": {"trackerRows": len(rows), "uniqueIds": len(tracker_ids), "calendarRows": len(wb["calendar"]), "masterRows": len(wb["master"]),
                   "interested": sum(1 for r in rows if r.get("interested"))},
        "sheets": wb["sheets"],
    }
    order = {"warn": 0, "info": 1}
    dq.sort(key=lambda d: (order[d["severity"]], -d["count"]))
    return {"rows": rows, "pii": pii, "meta": meta, "dq": dq}


if __name__ == "__main__":
    import sys
    res = build(sys.argv[1])
    print(json.dumps(res["meta"], indent=2))
    for d in res["dq"]:
        print(f'[{d["severity"]}] {d["title"]}: {d["count"]}')
