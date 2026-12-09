"""Cleaning recipe: an ordered list of processors the user switches on, configures and runs.

Modelled on a Dataiku "Prepare" recipe. A recipe is a list of steps {id, enabled, params}; the order is
fixed by STEPS (sample-level processors on the raw 100 Hz signals first, then cycle-level processors on
the one-row-per-hole indicators), because a cycle indicator can only be computed once its samples are
clean. Every processor reports what it changed (rows removed, cells or samples modified), shown next to
the step in the workbench.

    prepare(raw, recipe)   raw tables + recipe -> hole / step features, depth profiles, log
    clean_signals(series, recipe)  only the sample-level part (also used by the cycle view)
"""
from __future__ import annotations

import hashlib
import json

import numpy as np
import pandas as pd
from scipy.ndimage import median_filter, uniform_filter1d

TORQUE, THRUST, POWER = "I Torque (A)", "I Thrust (A)", "Torque Power (W)"
SIGNAL_COLS = {"torque": TORQUE, "thrust": THRUST, "power": POWER}
# indicators the cycle-level processors work on (same keys as analysis.FEATURES)
INDICATORS = ["torque_p95", "thrust_p95", "torque_mean", "thrust_mean", "energy_J_per_mm", "cycle_time_s", "gap_max"]

# ---------------------------------------------------------------------------------------------
# Processor library. kind: "choice" (options: value -> label), "int" / "float" (min, max)
# ---------------------------------------------------------------------------------------------
STEPS = [
    dict(id="short_recordings", phase="samples", icon="▱", category="Filter rows",
         title="Short recordings",
         text="Recordings with too few samples hold no usable curve.",
         params=[
             dict(key="min_samples", label="Minimum samples", kind="int", min=1, max=2000, default=50),
             dict(key="action", label="Then", kind="choice", default="exclude", options={
                 "exclude": "Keep the row, leave it out of indicators",
                 "remove": "Remove the rows"}),
         ]),
    dict(id="negative_currents", phase="samples", icon="⊖", category="Fix values",
         title="Negative currents",
         text="Torque and thrust currents dip below 0 A at idle (sensor offset): about 7 % of samples.",
         params=[
             dict(key="action", label="Fix", kind="choice", default="clip", options={
                 "clip": "Clip to 0 A",
                 "interpolate": "Treat as missing, interpolate from neighbours"}),
         ]),
    dict(id="spikes", phase="samples", icon="⚡", category="Outliers",
         title="Signal spikes",
         text="Hampel filter: a sample further than k robust deviations from its local median is a spike.",
         params=[
             dict(key="signals", label="Signals", kind="choice", default="both", options={
                 "both": "Torque and thrust", "torque": "Torque only", "thrust": "Thrust only"}),
             dict(key="window", label="Window (samples)", kind="int", min=3, max=51, default=9),
             dict(key="k", label="Threshold k", kind="float", min=2, max=12, default=5),
             dict(key="action", label="Then", kind="choice", default="median", options={
                 "median": "Impute with the local median",
                 "interpolate": "Impute by linear interpolation",
                 "flag": "Only count them"}),
         ]),
    dict(id="smoothing", phase="samples", icon="∿", category="Transform",
         title="Smooth signals",
         text="Moving average on torque, thrust and power, to damp sensor noise before indicators.",
         params=[dict(key="window", label="Window (samples)", kind="int", min=3, max=51, default=5)]),
    dict(id="ko_cycles", phase="cycles", icon="×", category="Filter rows",
         title="KO cycles",
         text="Cycles that did not end on the normal code. Kept by default: they are the failures being studied.",
         params=[dict(key="action", label="Then", kind="choice", default="keep", options={
             "keep": "Keep and mark them",
             "remove_stopped": "Remove cycles stopped before the last step",
             "remove_all": "Remove every KO cycle"})]),
    dict(id="program_changes", phase="cycles", icon="⚑", category="Filter rows",
         title="Program changes",
         text="When the set-points (rpm, feed, stroke, peck) change during a test, earlier cycles are not comparable.",
         params=[dict(key="action", label="Then", kind="choice", default="final", options={
             "final": "Keep all, measure drift on the final program",
             "all": "Keep all, measure drift on every cycle",
             "remove_earlier": "Remove cycles before the final program"})]),
    dict(id="missing_values", phase="cycles", icon="∅", category="Impute",
         title="Missing indicator values",
         text="A cycle with an empty indicator (e.g. energy per mm when the drill barely moved).",
         params=[dict(key="action", label="Then", kind="choice", default="leave", options={
             "leave": "Leave empty, skip the cycle in group analysis",
             "median_tool": "Impute with the tool median",
             "mean_tool": "Impute with the tool mean",
             "interpolate": "Interpolate along the hole order",
             "median_diameter": "Impute with the diameter median",
             "remove": "Remove the rows"})]),
    dict(id="outliers", phase="cycles", icon="↕", category="Outliers",
         title="Extreme indicator values",
         text="Per tool, an indicator further than z robust deviations from the tool median.",
         params=[
             dict(key="z", label="Threshold z", kind="float", min=3, max=15, default=6),
             dict(key="action", label="Then", kind="choice", default="clip", options={
                 "clip": "Clip to the threshold (winsorize)",
                 "remove": "Remove the rows",
                 "flag": "Only count them"}),
         ]),
    dict(id="reference", phase="cycles", icon="≈", category="Reference",
         title="Reference cycles",
         text="Medians, envelopes and drift use OK cycles when a tool has enough of them, else all its cycles.",
         params=[dict(key="min_ok", label="Minimum OK cycles", kind="int", min=1, max=50, default=5)]),
]
SPEC = {s["id"]: s for s in STEPS}
ORDER = [s["id"] for s in STEPS]
# Default recipe = the preparation the workbench always applied
DEFAULT_IDS = ["short_recordings", "ko_cycles", "program_changes", "missing_values", "reference"]


def defaults(step_id: str) -> dict:
    return {p["key"]: p["default"] for p in SPEC[step_id]["params"]}


def default_recipe() -> list[dict]:
    return [dict(id=i, enabled=True, params=defaults(i)) for i in DEFAULT_IDS]


def normalize(recipe) -> list[dict]:
    """Validate a recipe from the browser: known steps only, params clamped, fixed order."""
    if recipe is None:
        return default_recipe()
    if not isinstance(recipe, list):
        raise ValueError("A recipe is a list of steps")
    seen = {}
    for st in recipe:
        if not isinstance(st, dict) or st.get("id") not in SPEC or st["id"] in seen:
            continue
        params, given = {}, st.get("params") or {}
        for p in SPEC[st["id"]]["params"]:
            v = given.get(p["key"], p["default"])
            if p["kind"] == "choice":
                v = v if v in p["options"] else p["default"]
            else:
                try:
                    v = float(v)
                except (TypeError, ValueError):
                    v = p["default"]
                v = min(p["max"], max(p["min"], v))
                if p["kind"] == "int":
                    v = int(round(v))
                    if p["key"] == "window" and v % 2 == 0:
                        v += 1  # centred windows need an odd size
            params[p["key"]] = v
        seen[st["id"]] = dict(id=st["id"], enabled=bool(st.get("enabled", True)), params=params)
    return [seen[i] for i in ORDER if i in seen]


def key(recipe: list[dict]) -> str:
    return hashlib.sha1(json.dumps(recipe, sort_keys=True).encode()).hexdigest()[:12]


def step(recipe: list[dict], step_id: str) -> dict | None:
    """Params of an enabled step, or None."""
    for st in recipe:
        if st["id"] == step_id and st["enabled"]:
            return st["params"]
    return None


# ---------------------------------------------------------------------------------------------
# Sample-level processors
# ---------------------------------------------------------------------------------------------
def _interp_missing(x: np.ndarray, bad: np.ndarray, fill: float = 0.0) -> np.ndarray:
    if not bad.any():
        return x
    good = ~bad
    if not good.any():
        x[:] = fill
        return x
    idx = np.arange(len(x))
    x[bad] = np.interp(idx[bad], idx[good], x[good])
    return x


def clean_signals(series: pd.DataFrame, recipe: list[dict]) -> tuple[pd.DataFrame, dict]:
    """Apply the enabled sample-level processors. Returns a copy when anything changes."""
    neg, spk, smo = step(recipe, "negative_currents"), step(recipe, "spikes"), step(recipe, "smoothing")
    log = {}
    if not (neg or spk or smo) or series.empty:
        return series, log
    s = series.copy()
    groups = s.groupby("file_id", sort=False).indices
    if neg:
        n_samples = 0
        for col in (TORQUE, THRUST):
            v = s[col].to_numpy(np.float64)
            bad_all = v < 0
            n_samples += int(bad_all.sum())
            if neg["action"] == "clip":
                v = np.maximum(v, 0)
            else:
                for idx in groups.values():
                    v[idx] = _interp_missing(v[idx].copy(), bad_all[idx])
            s[col] = v.astype(np.float32)
        files = int(s.loc[(series[TORQUE] < 0) | (series[THRUST] < 0), "file_id"].nunique())
        log["negative_currents"] = dict(samples=n_samples, cycles=files)
    if spk:
        cols = [TORQUE, THRUST] if spk["signals"] == "both" else [SIGNAL_COLS[spk["signals"]]]
        w, k = int(spk["window"]), float(spk["k"])
        n_samples, hit = 0, set()
        for col in cols:
            v = s[col].to_numpy(np.float64).copy()
            floor = 0.05 if col == TORQUE else 0.02  # A: below this a deviation is noise, not a spike
            for fid, idx in groups.items():
                x = v[idx]
                if len(x) < w:
                    continue
                med = median_filter(x, size=w, mode="nearest")
                mad = median_filter(np.abs(x - med), size=w, mode="nearest") * 1.4826
                bad = np.abs(x - med) > k * np.maximum(mad, floor)
                nb = int(bad.sum())
                if not nb:
                    continue
                n_samples += nb
                hit.add(fid)
                if spk["action"] == "median":
                    x = np.where(bad, med, x)
                elif spk["action"] == "interpolate":
                    x = _interp_missing(x.copy(), bad)
                v[idx] = x
            s[col] = v.astype(np.float32)
        log["spikes"] = dict(samples=n_samples, cycles=len(hit))
    if smo:
        w = int(smo["window"])
        for col in (TORQUE, THRUST, POWER):
            v = s[col].to_numpy(np.float64).copy()
            for idx in groups.values():
                if len(idx) >= 2:
                    v[idx] = uniform_filter1d(v[idx], size=min(w, len(idx)), mode="nearest")
            s[col] = v.astype(np.float32)
        log["smoothing"] = dict(samples=int(len(s)), cycles=len(groups))
    return s, log


# ---------------------------------------------------------------------------------------------
# Cycle-level processors (one row per hole)
# ---------------------------------------------------------------------------------------------
def _robust(x: pd.Series) -> tuple[float, float]:
    med = x.median()
    dev = (x - med).abs()
    scale = max(dev.median() * 1.4826, dev.mean() * 1.2533)
    if not np.isfinite(scale) or scale < 1e-12:
        scale = x.std() if np.isfinite(x.std()) and x.std() > 1e-12 else 1.0
    return med, scale


def clean_cycles(h: pd.DataFrame, recipe: list[dict]) -> tuple[pd.DataFrame, dict, set]:
    """Cycle-level processors on the hole table. Returns the table, the log and removed file_ids."""
    log, removed = {}, set()
    h = h.copy()
    h["imputed"] = ""
    h["clipped"] = ""

    def drop(mask: pd.Series, step_id: str):
        ids = set(h.loc[mask, "file_id"])
        removed.update(ids)
        log.setdefault(step_id, {})["rows_removed"] = len(ids)
        return h[~mask]

    ko = step(recipe, "ko_cycles")
    if ko:
        if ko["action"] == "remove_stopped":
            h = drop(h["outcome"] == "ko_stop", "ko_cycles")
        elif ko["action"] == "remove_all":
            h = drop(h["outcome"] != "ok", "ko_cycles")
        else:
            log["ko_cycles"] = dict(rows_marked=int((h["outcome"] != "ok").sum()))
    prog = step(recipe, "program_changes")
    if prog:
        if prog["action"] == "remove_earlier":
            h = drop(~h["final_program"], "program_changes")
        else:
            log["program_changes"] = dict(rows_marked=int((~h["final_program"]).sum()))

    cols = [c for c in INDICATORS if c in h.columns]
    miss = step(recipe, "missing_values")
    if miss:
        v = h["valid"]
        empty = h[cols].isna() & v.to_numpy()[:, None]
        n_cells, n_rows = int(empty.to_numpy().sum()), int(empty.any(axis=1).sum())
        act = miss["action"]
        if act == "remove":
            h = drop(empty.any(axis=1) & v, "missing_values")
        elif act != "leave" and n_cells:
            for c in cols:
                m = empty[c]
                if not m.any():
                    continue
                if act in ("median_tool", "mean_tool"):
                    fill = h["tool_ref"].map(h[v].groupby("tool_ref")[c].agg("median" if act == "median_tool" else "mean"))
                elif act == "median_diameter":
                    fill = h["diametre"].map(h[v].groupby("diametre")[c].median())
                else:  # interpolate along the hole order, within each tool
                    fill = (h.sort_values("hole_idx").groupby("tool_ref")[c]
                            .transform(lambda s: s.interpolate(limit_direction="both"))).reindex(h.index)
                h.loc[m, c] = fill[m]
                h.loc[m, "imputed"] = h.loc[m, "imputed"] + c + " "
        filled = int((h["imputed"] != "").sum())
        log.setdefault("missing_values", {}).update(cells=n_cells, rows=n_rows, rows_imputed=filled)

    out = step(recipe, "outliers")
    if out:
        z = float(out["z"])
        flag = pd.DataFrame(False, index=h.index, columns=cols)
        bounds = {}
        for ref, g in h[h["valid"]].groupby("tool_ref"):
            for c in cols:
                x = g[c].dropna()
                if len(x) < 5:
                    continue
                med, scale = _robust(x)
                lo, hi = med - z * scale, med + z * scale
                bounds[(ref, c)] = (lo, hi)
                flag.loc[g.index, c] = (g[c] < lo) | (g[c] > hi)
        n_cells, n_rows = int(flag.to_numpy().sum()), int(flag.any(axis=1).sum())
        if out["action"] == "remove":
            h = drop(flag.any(axis=1), "outliers")
        elif out["action"] == "clip" and n_cells:
            for (ref, c), (lo, hi) in bounds.items():
                m = flag[c] & (h["tool_ref"] == ref)
                if m.any():
                    h.loc[m, c] = h.loc[m, c].clip(lo, hi)
                    h.loc[m, "clipped"] = h.loc[m, "clipped"] + c + " "
        log.setdefault("outliers", {}).update(cells=n_cells, rows=n_rows)
    ref = step(recipe, "reference")
    if ref:
        n_ok = h.groupby("tool_ref")["cycle_ok"].sum()
        log["reference"] = dict(tools_all=int((n_ok < ref["min_ok"]).sum()))
    return h, log, removed


def options(recipe: list[dict]) -> dict:
    """Settings the API reads when it summarises a tool."""
    prog, ref = step(recipe, "program_changes"), step(recipe, "reference")
    # a disabled step means "no special rule": drift on every cycle, OK cycles as soon as there is one
    return dict(drift_all=not prog or prog["action"] == "all",
                min_ok=int(ref["min_ok"]) if ref else 1)
