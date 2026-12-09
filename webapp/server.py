"""Setitec tool-performance workbench: data API + static file server.

Run from the project root (with the venv active):
    python webapp/server.py            # http://127.0.0.1:8050
    python webapp/server.py --port 9000

All features come from helper.py (same definitions as per_tool_analysis.ipynb), computed once at
start-up (~5 s). Raw 100 Hz series for the cycle view are read from Parquet on demand, per tool.
"""
from __future__ import annotations

import argparse
import gzip
import json
import math
import mimetypes
import sys
import threading
import time
from functools import lru_cache
from http import HTTPStatus
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

import numpy as np
import pandas as pd

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(HERE.parent))
import helper as st  # noqa: E402
from analysis import DEFAULT_FEATURES, FEATURES, group_analysis  # noqa: E402
from connection import test_demo, test_remote  # noqa: E402
from ingestion import scan_folder  # noqa: E402
import cleaning as cl  # noqa: E402

STATIC = HERE / "static"
PLOTLY_JS = Path(__import__("plotly").__file__).parent / "package_data" / "plotly.min.js"

# ---- Vocabulary (the helper keeps the French labels used by the notebooks) ----
REGIME_EN = {"approche": "approach", "lent": "slow", "rapide": "fast"}
SIGNALS = {  # key -> (parquet column, label, unit)
    "torque": ("I Torque (A)", "Torque current", "A"),
    "thrust": ("I Thrust (A)", "Thrust current", "A"),
    "power": ("Torque Power (W)", "Spindle power", "W"),
    "gap": ("Gap Length (mm)", "Peck gap", "mm"),
}
NORMAL_END_CODE = 2048  # every OK cycle finishes its last step on this code

# ---------------------------------------------------------------------------------------------
# Data preparation
# ---------------------------------------------------------------------------------------------
def rel_change(x, y) -> float:
    return st.trend(x, y)[1]


PROGRAM_KEYS = {  # program column -> short label used to describe a change
    "RPM": "rpm", "Feed (mm/tr)": "feed mm/rev", "Stroke (mm)": "stroke mm", "Gap (mm)": "peck gap mm", "Peck (nb)": "pecks",
}


def program_segments(holes: pd.DataFrame, program: pd.DataFrame) -> tuple[pd.DataFrame, dict]:
    """Detect drilling-program changes within each tool.

    A cycle's program = its set-points per step. Returns per cycle: program_id (order of first
    appearance within the tool) and final_program (same set-points as most of the tool's last cycles),
    plus per tool the list of cycles where the program differs from the previous cycle.
    """
    cols = list(PROGRAM_KEYS)
    p = program.sort_values(["file_id", "step"])
    sig = {}
    for fid, g in p.groupby("file_id"):
        sig[fid] = tuple((int(r["step"]), *(None if pd.isna(r[c]) else round(float(r[c]), 4) for c in cols))
                         for _, r in g.iterrows())
    out, changes = [], {}
    for ref, h in holes.sort_values("hole_idx").groupby("tool_ref"):
        sigs = [sig.get(f) for f in h["file_id"]]
        ids, first = [], {}
        for sg in sigs:
            first.setdefault(sg, len(first))
            ids.append(first[sg])
        tail = pd.Series(sigs[-max(5, len(sigs) // 10):]).value_counts().index[0]
        tool_changes = []
        for i in range(1, len(sigs)):
            if sigs[i] != sigs[i - 1] and sigs[i] and sigs[i - 1]:
                a, b = {t[0]: t[1:] for t in sigs[i - 1]}, {t[0]: t[1:] for t in sigs[i]}
                what = []
                for step in sorted(set(a) | set(b)):
                    if step not in a or step not in b:
                        what.append(f"Step {step} {'added' if step in b else 'removed'}")
                        continue
                    for k, label in enumerate(PROGRAM_KEYS.values()):
                        va, vb = a[step][k], b[step][k]
                        if va != vb:
                            what.append(f"Step {step} {label} {va:g} → {vb:g}" if va is not None and vb is not None else f"Step {step} {label} changed")
                tool_changes.append(dict(hole_idx=int(h["hole_idx"].iloc[i]), what=what))
        changes[ref] = tool_changes
        out.append(pd.DataFrame({"file_id": h["file_id"].to_numpy(), "program_id": ids, "final_program": [sg == tail for sg in sigs]}))
    return pd.concat(out, ignore_index=True), changes


def load_raw(tool_refs: list[str] | None = None) -> dict:
    """Raw tables (one tool, or all), before any cleaning."""
    tools = st.load_tools()
    holes = st.load_holes()
    program = st.load_program()
    program["regime"] = program["regime"].map(REGIME_EN)
    step_res = st.load_step_results()
    if tool_refs is not None:
        holes = holes[holes["tool_ref"].isin(tool_refs)]
        program = program[program["file_id"].isin(holes["file_id"])]
        step_res = step_res[step_res["file_id"].isin(holes["file_id"])]
    return dict(tools=tools, holes=holes, program=program, step_res=step_res, series=st.load_series(tool_refs))


def prepare(raw: dict, recipe=None, light: bool = False) -> dict:
    """Run a cleaning recipe on raw tables -> features the API serves. light: hole table only (preview)."""
    t0 = time.time()
    recipe = cl.normalize(recipe)
    holes, program, step_res = raw["holes"], raw["program"], raw["step_res"]
    series, log = cl.clean_signals(raw["series"], recipe)

    short = cl.step(recipe, "short_recordings")
    counts = series.groupby("file_id").size()
    valid = set(counts[counts >= (short["min_samples"] if short else 1)].index) & set(holes["file_id"])
    s = series[series["file_id"].isin(valid)]
    hole_feat = st.hole_features(s, holes)
    step_feat = None if light else st.hole_step_features(s, holes, program)
    profiles = None if light else st.depth_profiles(s)
    del s, series

    # Stop-code signature of each cycle: codes of its steps in order, e.g. "4-2048-1-1024"
    sr = step_res.sort_values(["file_id", "step"])
    sig = sr.groupby("file_id").agg(
        signature=("Stop Code", lambda c: "-".join(str(int(v)) for v in c)),
        last_step=("step", "max"),
        final_code=("Stop Code", "last"),
    )
    last_prog_step = program.groupby("file_id")["step"].max().rename("last_prog_step")
    hole_feat = hole_feat.join(sig, on="file_id").join(last_prog_step, on="file_id")
    hole_feat["valid"] = hole_feat["file_id"].isin(valid)

    def outcome(r) -> str:
        if r.cycle_ok:
            return "ok"
        if pd.notna(r.last_step) and r.last_step >= r.last_prog_step:
            return "ko_end"  # ran every programmed step, last one ended on an abnormal code
        return "ko_stop"  # stopped before the last programmed step

    hole_feat["outcome"] = [outcome(r) for r in hole_feat.itertuples()]
    segs, changes = program_segments(hole_feat, program)
    hole_feat = hole_feat.merge(segs, on="file_id", how="left")
    hole_feat["final_program"] = hole_feat["final_program"].fillna(True).astype(bool)
    hole_feat["program_id"] = hole_feat["program_id"].fillna(0).astype(int)

    # Cycle-level processors (+ removal of short recordings when asked)
    removed = set()
    n_short = int((~hole_feat["valid"]).sum())
    if short:
        log["short_recordings"] = dict(rows=n_short)
        if short["action"] == "remove":
            removed |= set(hole_feat.loc[~hole_feat["valid"], "file_id"])
            hole_feat = hole_feat[hole_feat["valid"]]
            log["short_recordings"]["rows_removed"] = n_short
    hole_feat, clog, rem = cl.clean_cycles(hole_feat, recipe)
    log.update(clog)
    removed |= rem
    hole_feat = hole_feat.reset_index(drop=True)
    if not light:
        step_feat = step_feat[~step_feat["file_id"].isin(removed)].merge(segs, on="file_id", how="left")
        step_feat["final_program"] = step_feat["final_program"].fillna(True).astype(bool)
        profiles = profiles[~profiles["file_id"].isin(removed)]
        print(f"  features ready in {time.time() - t0:.1f} s (recipe {cl.key(recipe)})", flush=True)
    return dict(tools=raw["tools"], holes=hole_feat, program=program, step_res=step_res,
                step_feat=step_feat, profiles=profiles, program_changes=changes,
                recipe=recipe, recipe_key=cl.key(recipe), log=log, options=cl.options(recipe),
                files_per_tool=holes.groupby("tool_ref").size().to_dict(), removed=removed)


def build(recipe=None) -> dict:
    return prepare(load_raw(), recipe)


# ---------------------------------------------------------------------------------------------
# JSON helpers
# ---------------------------------------------------------------------------------------------
def num(v, nd: int = 4):
    if v is None:
        return None
    if isinstance(v, (np.integer,)):
        return int(v)
    if isinstance(v, (bool, np.bool_)):
        return bool(v)
    try:
        f = float(v)
    except (TypeError, ValueError):
        return v
    if not math.isfinite(f):
        return None
    return round(f, nd)


def arr(values, nd: int = 4) -> list:
    a = np.asarray(values, dtype=float)
    a = np.round(a, nd)
    return [None if not math.isfinite(x) else x for x in a.tolist()]


def columns(df: pd.DataFrame, spec: dict[str, int | str]) -> dict[str, list]:
    """Column-oriented export. spec: column -> decimals (int) or 'raw' / 'date' / 'bool'."""
    out = {}
    for col, kind in spec.items():
        s = df[col]
        if kind == "date":
            out[col] = s.dt.strftime("%Y-%m-%dT%H:%M:%S").tolist()
        elif kind == "bool":
            out[col] = s.astype(bool).tolist()
        elif kind == "int":
            out[col] = [None if pd.isna(v) else int(v) for v in s]
        elif kind == "raw":
            out[col] = [None if (isinstance(v, float) and not math.isfinite(v)) else v for v in s.tolist()]
        else:
            out[col] = arr(s, kind)
    return out


# ---------------------------------------------------------------------------------------------
# Endpoints
# ---------------------------------------------------------------------------------------------
class Api:
    def __init__(self, data: dict):
        self.d = data

    # -- per-tool summary shared by the fleet view and the tool header --
    def summary(self, ref: str) -> dict:
        t = self.d["tools"].set_index("tool_ref").loc[ref]
        h = self.d["holes"][self.d["holes"]["tool_ref"] == ref]
        ok = h[h["cycle_ok"]]
        opt = self.d["options"]
        basis = ok if len(ok) >= opt["min_ok"] else h[h["valid"]]  # reference set for medians
        changes = self.d["program_changes"].get(ref, [])
        final = basis[basis["final_program"]]
        # drift: same set-points only, unless the recipe says otherwise
        drift_set = final if changes and len(final) >= 5 and not opt["drift_all"] else basis
        ok_rate = float(h["cycle_ok"].mean())
        outcomes = h["outcome"].value_counts()
        ko_sigs = h.loc[~h["cycle_ok"], "signature"].fillna("none").value_counts()
        b = basis.sort_values("hole_idx")
        return dict(
            tool_ref=ref, maker=t["fabricant"], diameter=float(t["diametre"]), label=t["label"],
            head=", ".join(sorted(h["head_name"].dropna().unique())),
            n=int(len(h)), n_ok=int(len(ok)), n_ko=int(len(h) - len(ok)), ok_rate=num(ok_rate),
            outcomes={k: int(outcomes.get(k, 0)) for k in ("ok", "ko_end", "ko_stop")},
            ko_signatures={k: int(v) for k, v in ko_sigs.items()},
            start=h["date"].min().strftime("%Y-%m-%dT%H:%M:%S"),
            end=h["date"].max().strftime("%Y-%m-%dT%H:%M:%S"),
            span_h=num((h["date"].max() - h["date"].min()).total_seconds() / 3600, 2),
            cycle_time_med=num(basis["cycle_time_s"].median(), 1),
            depth_med=num(basis["distance_mm"].median(), 2),
            energy_mm_med=num(basis["energy_J_per_mm"].median(), 1),
            torque_p95_med=num(basis["torque_p95"].median(), 2),
            drift_basis="ok" if basis is ok else "all",
            drift_scope="final" if drift_set is final else "all", drift_n=int(len(drift_set)),
            program_changes=changes,
            drift_energy=num(rel_change(drift_set["hole_idx"], drift_set["energy_J_per_mm"])),
            drift_torque=num(rel_change(drift_set["hole_idx"], drift_set["torque_p95"])),
            spark=dict(hole_idx=b["hole_idx"].tolist(), energy=arr(b["energy_J_per_mm"], 1)),
        )

    def fleet(self) -> dict:
        h = self.d["holes"]
        return dict(
            tools=[self.summary(r) for r in self.present()],
            totals=dict(n=int(len(h)), n_ok=int(h["cycle_ok"].sum()),
                        start=h["date"].min().strftime("%Y-%m-%dT%H:%M:%S"),
                        end=h["date"].max().strftime("%Y-%m-%dT%H:%M:%S")),
            normal_end_code=NORMAL_END_CODE,
            signals={k: dict(label=v[1], unit=v[2]) for k, v in SIGNALS.items()},
            recipe_key=self.d["recipe_key"], default_key=cl.key(cl.default_recipe()),
            removed_tools=[r for r in self.d["tools"]["tool_ref"] if r not in set(self.present())],
        )

    def present(self) -> list[str]:
        """Tools that still have cycles after cleaning (a recipe can remove every cycle of a tool)."""
        have = set(self.d["holes"]["tool_ref"])
        return [r for r in self.d["tools"]["tool_ref"] if r in have]

    def tool(self, ref: str) -> dict:
        d = self.d
        if ref not in set(self.present()):
            raise KeyError(ref)
        h = d["holes"][d["holes"]["tool_ref"] == ref].sort_values("hole_idx")
        prog = d["program"][d["program"]["tool_ref"] == ref]
        sf = d["step_feat"][d["step_feat"]["tool_ref"] == ref]

        # Program: one row per step, distinct set-points encountered
        def distinct(s):
            vals = sorted(s.dropna().unique())
            return [num(v) if not isinstance(v, str) else v for v in vals]

        spans = sf.groupby("step")[["depth_start", "depth_end"]].median()
        steps = []
        for step, g in prog.groupby("step"):
            steps.append(dict(
                step=int(step), n=int(len(g)), regime=g["regime"].mode()[0],
                rpm=distinct(g["RPM"]), feed_rev=distinct(g["Feed (mm/tr)"]), feed_s=distinct(g["Feed (mm/s)"]),
                stroke=distinct(g["Stroke (mm)"]), torque_max=distinct(g["Torque Max (A)"]),
                thrust_max=distinct(g["Thrust Max (A)"]), gap=distinct(g["Gap (mm)"]),
                peck=distinct(g["Peck (nb)"]),
                depth_start=num(spans["depth_start"].get(step), 2), depth_end=num(spans["depth_end"].get(step), 2),
            ))

        # Depth profiles: one matrix per signal, rows = valid holes by hole_idx, cols = depth bins
        p = d["profiles"][d["profiles"]["file_id"].isin(h["file_id"])]
        p = p.merge(h[["file_id", "hole_idx"]], on="file_id")
        # depth_bin is float32: key the 0.1 mm bins by an integer index so they align exactly
        p = p.assign(bin=np.rint(p["depth_bin"].astype("float64") * 10).astype(int))
        bins = np.arange(p["bin"].min(), p["bin"].max() + 1)
        grid = np.round(bins / 10, 1)
        rows = sorted(p["hole_idx"].unique())
        matrices = {}
        for key, (col, *_rest) in SIGNALS.items():
            pv = p.pivot_table(index="hole_idx", columns="bin", values=col).reindex(index=rows, columns=bins)
            nd = 1 if key == "power" else 3
            matrices[key] = [arr(r, nd) for r in pv.to_numpy()]

        sr = d["step_res"][d["step_res"]["tool_ref"] == ref]
        codes = pd.crosstab(sr["step"], sr["Stop Code"].astype(int))

        kpi_cols = ["torque_mean", "torque_p95", "thrust_mean", "thrust_p95", "power_mean", "energy_J",
                    "energy_J_per_mm", "duration_s", "feed_eff_mm_s", "stroke_mm", "torque_empty", "gap_max"]
        return dict(
            summary=self.summary(ref),
            holes=columns(h, dict(file_id="int", hole_idx="int", date="date", cycle_ok="bool", valid="bool",
                                  program_id="int", final_program="bool",
                                  outcome="raw", signature="raw", final_code="int", source_file="raw",
                                  cycle_time_s=2, distance_mm=2, energy_J=0, energy_J_per_mm=1,
                                  torque_mean=3, torque_p95=3, thrust_mean=3, thrust_p95=3, gap_max=2)),
            program=steps,
            step_feat=columns(sf.sort_values(["step", "hole_idx"]),
                              {"file_id": "int", "hole_idx": "int", "step": "int", "cycle_ok": "bool", "final_program": "bool",
                               "regime": "raw", "RPM": 0, **{c: 4 for c in kpi_cols}}),
            profiles=dict(depth=grid.tolist(), hole_idx=[int(r) for r in rows], **matrices),
            stop_codes=dict(steps=[int(s) for s in codes.index], codes=[int(c) for c in codes.columns],
                            counts=codes.to_numpy().tolist()),
        )

    def cleaning(self) -> dict:
        """The recipe on screen and what it kept, removed, imputed or split, per tool (Cleaning stage)."""
        h = self.d["holes"]
        opt = self.d["options"]
        rows = []
        for ref in self.d["tools"]["tool_ref"]:
            t = h[h["tool_ref"] == ref]
            v = t[t["valid"]]
            incomplete = v[DEFAULT_FEATURES].isna().any(axis=1)
            ok = v[v["cycle_ok"]]
            files = int(self.d["files_per_tool"].get(ref, 0))
            rows.append(dict(
                tool_ref=ref, files=files, removed=files - int(len(t)), kept=int(len(t)), usable=int(len(v)),
                short=int((~t["valid"]).sum()), incomplete=int(incomplete.sum()),
                imputed=int((t["imputed"] != "").sum()), clipped=int((t["clipped"] != "").sum()), ok=int(len(ok)),
                ko_end=int((v["outcome"] == "ko_end").sum()), ko_stop=int((v["outcome"] == "ko_stop").sum()),
                programs=int(t["program_id"].nunique()), changes=len(self.d["program_changes"].get(ref, [])),
                final_program=int(t["final_program"].sum()),
                reference="none" if t.empty else "ok" if len(ok) >= opt["min_ok"] else "all",
            ))
        tot = lambda k: sum(r[k] for r in rows)
        return dict(
            tools=rows, depth_bin_mm=0.1,
            recipe=self.d["recipe"], recipe_key=self.d["recipe_key"], default_key=cl.key(cl.default_recipe()),
            default_recipe=cl.default_recipe(), log=self.d["log"], spec=cl.STEPS,
            totals=dict(files=tot("files"), removed=tot("removed"), kept=tot("kept"), usable=tot("usable"),
                        short=tot("short"), incomplete=tot("incomplete"), imputed=tot("imputed"), clipped=tot("clipped"),
                        ok=tot("ok"), ko_end=tot("ko_end"), ko_stop=tot("ko_stop"),
                        tools_changed=sum(1 for r in rows if r["changes"]), tools_all_ref=sum(1 for r in rows if r["reference"] == "all"),
                        tools_empty=sum(1 for r in rows if not r["kept"])),
        )

    PREVIEW_COLS = ["n_samples", "torque_p95", "thrust_p95", "torque_mean", "energy_J_per_mm", "cycle_time_s", "gap_max"]

    def preview(self, ref: str, recipe) -> dict:
        """Dataiku-style preview on a sample (one tool): the recipe output next to the untouched data."""
        if ref not in set(self.d["tools"]["tool_ref"]):
            raise ValueError("Unknown tool")
        recipe = cl.normalize(recipe)
        raw = raw_tool(ref)
        base = prepare(raw, [], light=True)["holes"].set_index("file_id")
        res = prepare(raw, recipe, light=True)
        out = res["holes"].set_index("file_id")
        cols = self.PREVIEW_COLS
        rows, stats = [], {c: dict(missing=0, modified=0, values=[]) for c in cols}
        for fid, b in base.sort_values("hole_idx").iterrows():
            if fid not in out.index:
                rows.append(dict(file_id=int(fid), hole_idx=int(b["hole_idx"]), outcome=b["outcome"], program=int(b["program_id"]) + 1,
                                 final=bool(b["final_program"]), status="removed", values=[num(b[c], 3) for c in cols], changed=[]))
                continue
            o = out.loc[fid]
            changed = []
            for c in cols:
                x, y = b[c], o[c]
                diff = (pd.isna(x) != pd.isna(y)) or (pd.notna(x) and pd.notna(y) and abs(float(x) - float(y)) > 1e-6 * max(1.0, abs(float(x))))
                if diff:
                    changed.append(c)
                    stats[c]["modified"] += 1
                if pd.isna(y):
                    stats[c]["missing"] += 1
                else:
                    stats[c]["values"].append(float(y))
            rows.append(dict(file_id=int(fid), hole_idx=int(o["hole_idx"]), outcome=o["outcome"], program=int(o["program_id"]) + 1,
                             final=bool(o["final_program"]), status="kept" if o["valid"] else "excluded",
                             values=[num(o[c], 3) for c in cols], before=[num(b[c], 3) for c in changed], changed=changed))
        kept = sum(1 for r in rows if r["status"] != "removed")
        columns = []
        for c in cols:
            v = np.array(stats[c]["values"])
            columns.append(dict(key=c, label=COL_LABELS[c][0], unit=COL_LABELS[c][1], kept=kept,
                                missing=stats[c]["missing"], modified=stats[c]["modified"],
                                min=num(v.min(), 3) if len(v) else None, median=num(np.median(v), 3) if len(v) else None,
                                max=num(v.max(), 3) if len(v) else None,
                                hist=np.histogram(v, bins=12)[0].tolist() if len(v) else []))
        return dict(tool_ref=ref, n=len(rows), kept=kept, removed=len(rows) - kept,
                    excluded=sum(1 for r in rows if r["status"] == "excluded"), log=res["log"],
                    recipe_key=res["recipe_key"], columns=columns, rows=rows)

    def group(self, query: dict) -> dict:
        known = set(self.d["tools"]["tool_ref"])
        refs = [r for r in query.get("tools", [""])[0].split(",") if r in known]
        if not refs:
            raise ValueError("Choose at least one tool")
        feats = [f for f in query.get("features", [",".join(DEFAULT_FEATURES)])[0].split(",") if f in FEATURES]
        try:
            z = min(10.0, max(1.5, float(query.get("z", ["3.5"])[0])))
            kmin = min(6, max(2, int(query.get("kmin", ["2"])[0])))
            kmax = min(8, max(kmin, int(query.get("kmax", ["4"])[0])))
        except ValueError:
            raise ValueError("Invalid analysis settings: reset them in Settings") from None
        return group_analysis(self.d["holes"], refs, feats, z, kmin, kmax)

    def cycle(self, file_id: int) -> dict:
        d = self.d
        hrow = d["holes"][d["holes"]["file_id"] == file_id]
        if hrow.empty:
            raise KeyError(file_id)
        hrow = hrow.iloc[0]
        ref = hrow["tool_ref"]
        s = tool_series(ref)
        s, _ = cl.clean_signals(s[s["file_id"] == file_id], d["recipe"])  # the cycle as the recipe cleaned it
        siblings = d["holes"][d["holes"]["tool_ref"] == ref].sort_values("hole_idx")
        ids = siblings["file_id"].tolist()
        i = ids.index(file_id)

        prog = d["program"][d["program"]["file_id"] == file_id].sort_values("step")
        sr = d["step_res"][d["step_res"]["file_id"] == file_id].sort_values("step")
        stops = s[s["Stop code"] != 0]
        return dict(
            tool_ref=ref, file_id=int(file_id), hole_idx=int(hrow["hole_idx"]), n_holes=int(len(ids)),
            prev=int(ids[i - 1]) if i > 0 else None, next=int(ids[i + 1]) if i < len(ids) - 1 else None,
            date=hrow["date"].strftime("%Y-%m-%dT%H:%M:%S"), cycle_ok=bool(hrow["cycle_ok"]),
            outcome=hrow["outcome"], signature=hrow["signature"], source_file=hrow["source_file"],
            head=hrow["head_name"], valid=bool(hrow["valid"]),
            kpi=dict(cycle_time_s=num(hrow["cycle_time_s"], 2), distance_mm=num(hrow["distance_mm"], 2),
                     depth_max=num(hrow["depth_max"], 2), energy_J=num(hrow["energy_J"], 0),
                     energy_J_per_mm=num(hrow["energy_J_per_mm"], 1), torque_p95=num(hrow["torque_p95"], 2),
                     thrust_p95=num(hrow["thrust_p95"], 2), final_code=num(hrow["final_code"], 0)),
            series=dict(t=arr(s["t_s"], 2), depth=arr(s["depth_mm"], 3), step=s["step"].tolist(),
                        torque=arr(s["I Torque (A)"], 3), thrust=arr(s["I Thrust (A)"], 3),
                        power=arr(s["Torque Power (W)"], 1), gap=arr(s["Gap Length (mm)"], 3)),
            stops=dict(t=arr(stops["t_s"], 2), depth=arr(stops["depth_mm"], 3),
                       code=[int(c) for c in stops["Stop code"]]),
            program=[dict(step=int(r["step"]), regime=r["regime"], rpm=num(r["RPM"]),
                          feed_rev=num(r["Feed (mm/tr)"]), feed_s=num(r["Feed (mm/s)"]), stroke=num(r["Stroke (mm)"]),
                          torque_max=num(r["Torque Max (A)"]), thrust_max=num(r["Thrust Max (A)"]),
                          gap=num(r["Gap (mm)"]), peck=num(r["Peck (nb)"]))
                     for _, r in prog.iterrows()],
            step_results=[dict(step=int(r["step"]), code=int(r["Stop Code"]), duration=num(r["Duration (s)"], 2),
                               dist_m2=num(r["Distance M2"], 2), m1_max=num(r["M1 Max Amp"], 2),
                               m1_noload=num(r["M1 No Load Amp"], 2), m2_max=num(r["M2 Max Amp"], 2),
                               gap_max=num(r["Gap Max (mm)"], 2))
                          for _, r in sr.iterrows()],
        )


@lru_cache(maxsize=3)
def tool_series(ref: str) -> pd.DataFrame:
    return st.load_series([ref])


@lru_cache(maxsize=2)
def raw_tool(ref: str) -> dict:
    return load_raw([ref])


COL_LABELS = {
    "n_samples": ("Samples", ""), "torque_p95": ("Torque P95", "A"), "thrust_p95": ("Thrust P95", "A"),
    "torque_mean": ("Mean torque", "A"), "energy_J_per_mm": ("Specific energy", "J/mm"),
    "cycle_time_s": ("Cycle time", "s"), "gap_max": ("Max peck gap", "mm"),
}


# ---------------------------------------------------------------------------------------------
# HTTP
# ---------------------------------------------------------------------------------------------
class Handler(SimpleHTTPRequestHandler):
    api: Api
    cache: dict[str, bytes] = {}

    def __init__(self, *a, **kw):
        super().__init__(*a, directory=str(STATIC), **kw)

    def end_headers(self):
        # Static app files (html/js/css) must never be served from the browser cache: Safari in
        # particular keeps ES modules and ignores Cmd+Shift+R, so an update would not show up.
        path = urlparse(self.path).path
        if not path.startswith(("/api/", "/vendor/")):
            self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def log_message(self, fmt, *args):  # quieter console
        if args and isinstance(args[0], str) and "/api/" in args[0]:
            sys.stderr.write("  " + (fmt % args) + "\n")

    def send_bytes(self, body: bytes, ctype: str, cacheable: bool = False):
        gz = "gzip" in self.headers.get("Accept-Encoding", "") and len(body) > 1024
        if gz:
            body = gzip.compress(body, 5)
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        if gz:
            self.send_header("Content-Encoding", "gzip")
        self.send_header("Cache-Control", "max-age=86400" if cacheable else "no-cache")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        path = urlparse(self.path).path
        if path == "/vendor/plotly.min.js":
            return self.send_bytes(PLOTLY_JS.read_bytes(), "text/javascript", cacheable=True)
        if path == "/api/group":
            return self.handle_group()
        if path.startswith("/api/"):
            return self.handle_api(path)
        return super().do_GET()

    def do_POST(self):
        path = urlparse(self.path).path
        if path not in ("/api/ingest/scan", "/api/connection/test", "/api/recipe/preview", "/api/recipe/run"):
            return self.send_error(HTTPStatus.NOT_FOUND, "Unknown resource")
        if self.client_address[0] not in {"127.0.0.1", "::1"}:
            return self.send_error(HTTPStatus.FORBIDDEN, "Only available from this computer")
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if length > 65_536:
                raise ValueError("Request is too large")
            body = json.loads(self.rfile.read(length) or b"{}")
            if path == "/api/recipe/preview":
                payload = self.api.preview(str(body.get("tool", "")), body.get("recipe"))
            elif path == "/api/recipe/run":
                payload = self.run_recipe(body.get("recipe"))
            elif path == "/api/ingest/scan":
                folder = str(body.get("folder", "")).strip()
                if not folder:
                    raise ValueError("Enter a folder path to scan")
                payload = scan_folder(folder)
            elif body.get("mode") == "demo":
                payload = test_demo(self.api.d, st._query)
            else:
                payload = test_remote(str(body.get("host", "")), int(body.get("port", 0)),
                                      "https" if body.get("protocol") == "https" else "http")
            self.send_json(payload)
        except (OSError, ValueError, TypeError, json.JSONDecodeError) as exc:
            self.send_json({"error": str(exc)}, HTTPStatus.BAD_REQUEST)

    run_lock = threading.Lock()

    def run_recipe(self, recipe) -> dict:
        """Rebuild the whole dataset with a recipe, then swap it in (requests keep the old one meanwhile)."""
        recipe = cl.normalize(recipe)
        if cl.key(recipe) == Handler.api.d["recipe_key"]:
            return dict(recipe_key=Handler.api.d["recipe_key"], log=Handler.api.d["log"], seconds=0, unchanged=True)
        if not Handler.run_lock.acquire(blocking=False):
            raise ValueError("A recipe is already running, try again in a few seconds")
        try:
            t0 = time.time()
            data = build(recipe)
            Handler.api = Api(data)
            Handler.cache = {}
            return dict(recipe_key=data["recipe_key"], log=data["log"], seconds=round(time.time() - t0, 1), unchanged=False)
        finally:
            Handler.run_lock.release()

    def send_json(self, payload, status=HTTPStatus.OK):
        if status != HTTPStatus.OK:
            body = json.dumps(payload).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        self.send_bytes(json.dumps(payload, separators=(",", ":"), allow_nan=False).encode(), "application/json")

    def handle_group(self):
        key = self.path
        try:
            if key not in self.cache:
                payload = self.api.group(parse_qs(urlparse(self.path).query))
                self.cache[key] = json.dumps(payload, separators=(",", ":"), allow_nan=False).encode()
            self.send_bytes(self.cache[key], "application/json")
        except (KeyError, ValueError) as e:
            self.send_json({"error": str(e)}, HTTPStatus.BAD_REQUEST)

    def handle_api(self, path: str):
        parts = path.strip("/").split("/")[1:]
        try:
            if path not in self.cache:
                if parts == ["fleet"]:
                    payload = self.api.fleet()
                elif parts == ["cleaning"]:
                    payload = self.api.cleaning()
                elif len(parts) == 2 and parts[0] == "tool":
                    payload = self.api.tool(parts[1])
                elif len(parts) == 2 and parts[0] == "cycle":
                    payload = self.api.cycle(int(parts[1]))
                else:
                    raise KeyError(path)
                self.cache[path] = json.dumps(payload, separators=(",", ":"), allow_nan=False).encode()
            self.send_bytes(self.cache[path], "application/json")
        except (KeyError, ValueError) as e:
            self.send_json({"error": f"Not found: {str(e).strip(chr(39))}"}, HTTPStatus.NOT_FOUND)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=8050)
    ap.add_argument("--no-browser", action="store_true", help="do not open the dashboard in the browser")
    args = ap.parse_args()

    # Bind first (fast) so a busy port is reported before the 5-10 s data preparation
    server = None
    for port in range(args.port, args.port + 10):
        try:
            server = ThreadingHTTPServer((args.host, port), Handler)
            break
        except OSError:
            print(f"  port {port} is already in use (another copy of the dashboard is probably running), trying {port + 1}…")
    if server is None:
        sys.exit(f"No free port between {args.port} and {args.port + 9}. Close the other dashboard window/terminal, or pass --port.")
    url = f"http://{args.host}:{server.server_address[1]}"

    mimetypes.add_type("text/javascript", ".js")
    print("Setitec dashboard — preparing data…", flush=True)
    Handler.api = Api(build())
    print(f"  ready: {url}   (Ctrl+C to stop)", flush=True)
    if not args.no_browser:
        import webbrowser
        webbrowser.open(url)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n  stopped.")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
