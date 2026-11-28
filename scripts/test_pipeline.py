"""Independent check: recompute headline numbers straight from the raw workbook (different code path
from ajio_build.py) and compare with public/data/sellers.json. Then exercise ingest/diff/restore/prune
in a temporary copy of the repo.   python scripts/test_pipeline.py [workbook.xlsx]"""
import json, shutil, subprocess, sys, tempfile, warnings
from pathlib import Path
import pandas as pd
warnings.filterwarnings("ignore")
ROOT = Path(__file__).resolve().parent.parent
xlsx = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / "data/incoming/latest.xlsx"
fails = []
def check(name, got, want):
    ok = got == want
    print(("PASS" if ok else "FAIL"), name, got, "" if ok else f"(expected {want})")
    if not ok: fails.append(name)

# ---------------- reference numbers from raw
t = pd.read_excel(xlsx, sheet_name="Seller Pool Tracker", header=3)
t.columns = [str(c).split("\n")[0].strip().lower() for c in t.columns]
t = t[t["netscribes seller id"].notna()].copy()
disp = t["call disposition"].str.strip().str.lower()
conn = t["connectivity status"].str.strip().str.lower()
idate = t["interested date"].notna()
interested = idate | disp.eq("interested for onboarding")
ref = {
    "rows": len(t),
    "connected": int(conn.eq("connected").sum()),
    "rnr_conn": int(conn.str.startswith("rnr").sum()),
    "unreach_conn": int(conn.str.startswith("not reachable").sum()),
    "interested": int(interested.sum()),
    "not_interested": int((disp.eq("not interested") & ~interested).sum()),
    "callbacks": int((disp.eq("call back requested") & ~interested).sum()),
    "sam": int((disp.eq("interested for sam service") & ~interested).sum()),
    "registered": int(t["registration date"].notna().sum()),
    "attempts_sum": int(t["attempted"].fillna(0).sum()),
    "calls_18nov": int((pd.to_datetime(t["date of calling"]) == "2026-11-18").sum()),
    "level_hot": int(t["interested level"].str.strip().str.lower().eq("hot").sum()),
}
rows = json.loads((ROOT / "public/data/sellers.json").read_text())["rows"]
got = {
    "rows": len(rows),
    "connected": sum(r.get("connectivity") == "Connected" for r in rows),
    "rnr_conn": sum(r.get("connectivity") == "RNR (No Response)" for r in rows),
    "unreach_conn": sum(r.get("connectivity") == "Not Reachable / Switched Off" for r in rows),
    "interested": sum(bool(r.get("interested")) for r in rows),
    "not_interested": sum(r.get("disposition") == "Not Interested" for r in rows),
    "callbacks": sum(r.get("disposition") == "Call Back Requested" for r in rows),
    "sam": sum(r.get("disposition") == "Interested (SAM service)" for r in rows),
    "registered": sum(bool(r.get("regDate")) for r in rows) - 0,
    "attempts_sum": sum(r.get("attempts") or 0 for r in rows),
    "calls_18nov": sum(r.get("callDate") == "2026-11-18" for r in rows),
    "level_hot": sum(r.get("level") == "Hot" for r in rows),
}
# registration: pipeline also takes calendar/Sheet8 dates when the tracker is blank, so it can only be >= tracker
for k in ref:
    if k == "registered":
        print(("PASS" if got[k] >= ref[k] else "FAIL"), "registered (>= tracker)", got[k], ref[k]); 
        if got[k] < ref[k]: fails.append(k)
    else:
        check(k, got[k], ref[k])
check("unique keys", len({r["key"] for r in rows}), len(rows))
check("no PII in sellers.json", any(k in r for r in rows for k in ("email", "phone", "altPhone")), False)

# ---------------- versioning scenario in a temp copy
tmp = Path(tempfile.mkdtemp())
for d in ("scripts", "src/lib", "data/incoming", "data/versions", "public/data/diffs"):
    (tmp / d).mkdir(parents=True, exist_ok=True)
for f in ("ajio_build.py", "pipeline.py"): shutil.copy(ROOT / "scripts" / f, tmp / "scripts" / f)
shutil.copy(ROOT / "src/lib/schema.json", tmp / "src/lib/schema.json")
shutil.copy(xlsx, tmp / "data/incoming/latest.xlsx")
def run(cmd, **env):
    import os
    e = dict(os.environ, REPO_ROOT=str(tmp), **env)
    return subprocess.run([sys.executable, "-I", str(tmp / "scripts/pipeline.py"), cmd], env=e, capture_output=True, text=True)
(tmp / "data/incoming/meta.json").write_text(json.dumps({"uploader": "a@x", "filename": "w1.xlsx", "note": "first"}))
print(run("ingest").stdout.strip())
# week 2: edit one seller's disposition + agent remark, add a seller, drop a seller
import openpyxl
wb = openpyxl.load_workbook(xlsx)
ws = wb["Seller Pool Tracker"]
hdr = {str(c.value).split("\n")[0].strip().lower(): c.column for c in ws[4] if c.value}
ws.cell(10, hdr["agent remark"]).value = "EDITED REMARK"
ws.cell(10, hdr["call disposition"]).value = "Not Interested"
ws.cell(11, hdr["registration date"]).value = pd.Timestamp("2026-11-27")
ws.delete_rows(20)
wb.save(tmp / "data/incoming/latest.xlsx")
(tmp / "data/incoming/meta.json").write_text(json.dumps({"uploader": "a@x", "filename": "w2.xlsx", "note": "second"}))
print(run("ingest").stdout.strip())
d = json.loads((tmp / "public/data/diffs/v0002.json").read_text())
s = d["summary"]
print("diff summary", {k: s[k] for k in ("added", "removed", "changed", "cells")}, list(s["fields"])[:6])
check("diff removed=1", s["removed"], 1)
check("diff changed>=2", s["changed"] >= 2, True)
print(json.dumps([r for r in d["rows"] if r["kind"] == "changed"][:2], indent=1)[:700])
m = json.loads((tmp / "public/data/versions.json").read_text())
check("active=v0002", m["activeId"], "v0002")
(tmp / "data/incoming/restore.json").write_text(json.dumps({"version": "v0001", "requestedBy": "a@x"}))
print(run("restore").stdout.strip())
m = json.loads((tmp / "public/data/versions.json").read_text())
check("restore -> v0003 active", (m["activeId"], m["versions"][0]["type"], m["versions"][0]["restoredFrom"]), ("v0003", "restore", "v0001"))
check("restore returns v0001 data", len(json.loads((tmp / "public/data/sellers.json").read_text())["rows"]), len(rows))
# retention: age v0001 and v0002 beyond 90 days (v0001 file is still referenced by active restore v0003)
for v in m["versions"]:
    if v["id"] in ("v0001", "v0002"): v["ts"] = "2026-01-01T00:00:00Z"
(tmp / "public/data/versions.json").write_text(json.dumps(m))
print(run("prune").stdout.strip())
m = json.loads((tmp / "public/data/versions.json").read_text())
check("retention drops old, keeps active", [v["id"] for v in m["versions"]], ["v0003"])
print("files kept:", sorted(p.name for p in (tmp / "data/versions").iterdir()))
# bad workbook is rejected, state untouched
wb = openpyxl.Workbook(); wb.active.title = "Nope"; wb.save(tmp / "data/incoming/latest.xlsx")
r = run("ingest"); print(r.stdout.strip())
check("bad workbook rejected", r.returncode, 1)
shutil.rmtree(tmp)
print("\nALL PASS" if not fails else f"\nFAILED: {fails}")
sys.exit(1 if fails else 0)
