// Output stage of the study page: findings, ranking per diameter, scorecard, export.
// (The Cleaning stage, a Dataiku-style recipe, lives in recipe.js.)
import { esc, fmt, pct, diam, info, outcomeBar, table, DIAMETERS } from "./ui.js";
import { toolHref, go } from "./app.js";

// ---------------------------------------------------------------------------------------------
// Output
const DECISIONS = { adequate: ["Performs well", "good"], concerns: ["Concerns", "bad"], inconclusive: ["Inconclusive", "mid"] };

// Latest decision per subject (records are stored newest first)
export function latestDecisions(records) {
  const out = new Map();
  records.forEach((r) => { if (!out.has(r.subject)) out.set(r.subject, r); });
  return out;
}
export const decisionChip = (r) => r
  ? `<span class="decision-chip ${DECISIONS[r.decision]?.[1] || ""}">${esc(DECISIONS[r.decision]?.[0] || "Reviewed")}</span>`
  : '<span class="decision-chip pending">Pending</span>';

// Rank inside each diameter: OK rate first, then lower specific energy
function ranked(fleet) {
  const out = new Map();
  for (const d of DIAMETERS) {
    const g = fleet.tools.filter((t) => t.diameter === d)
      .sort((a, b) => (b.ok_rate - a.ok_rate) || ((a.energy_mm_med ?? 1e9) - (b.energy_mm_med ?? 1e9)));
    g.forEach((t, i) => out.set(t.tool_ref, { rank: i + 1, of: g.length }));
  }
  return out;
}

function findings(fleet) {
  const T = fleet.tools, items = [];
  const best = DIAMETERS.map((d) => {
    const g = T.filter((t) => t.diameter === d).sort((a, b) => b.ok_rate - a.ok_rate || a.energy_mm_med - b.energy_mm_med);
    return g[0] && `${diam(d)}: <b class="mono">${esc(g[0].tool_ref)}</b> ${esc(g[0].maker)} (${pct(g[0].ok_rate, 0)} OK)`;
  }).filter(Boolean);
  items.push(`Most reliable tool per diameter: ${best.join(" · ")}.`);
  const makers = [...new Set(T.map((t) => t.maker))].map((m) => {
    const g = T.filter((t) => t.maker === m);
    const n = g.reduce((s, t) => s + t.n, 0), ok = g.reduce((s, t) => s + t.n_ok, 0);
    return { m, rate: ok / n };
  }).sort((a, b) => b.rate - a.rate);
  items.push(`By maker, OK rate over all cycles: ${makers.map((x) => `${esc(x.m)} ${pct(x.rate, 0)}`).join(" · ")}.`);
  const none = T.filter((t) => t.n_ok === 0);
  if (none.length) items.push(`${none.map((t) => `<b class="mono">${esc(t.tool_ref)}</b>`).join(", ")} never completed a cycle normally (${none.map((t) => `0 / ${t.n}`).join(", ")}).`);
  const drift = [...T].filter((t) => t.drift_torque != null && t.n_ok >= 5).sort((a, b) => b.drift_torque - a.drift_torque)[0];
  if (drift) items.push(`Strongest wear signal: <b class="mono">${esc(drift.tool_ref)}</b> ${esc(drift.maker)}, torque P95 ${pct(drift.drift_torque, 0, true)} from first to last OK cycles${drift.program_changes.length ? " of its final program" : ""}.`);
  const changed = T.filter((t) => t.program_changes.length);
  if (changed.length) items.push(`${changed.length} of ${T.length} tools changed drilling program during their test ⚑: their drift is measured on the final program only.`);
  return items;
}

export function renderOutput(body, fleet, study, records) {
  const ranks = ranked(fleet);
  const dec = latestDecisions(records);
  const rows = fleet.tools.map((t) => ({ ...t, rank: ranks.get(t.tool_ref)?.rank, decision: dec.get(t.tool_ref) || null }));
  body.innerHTML = `<h1 class="print-only">${esc(study.name)} · tool qualification report</h1>
    <div class="output-actions reveal"><span class="muted">Generated from the current dataset · ${fleet.tools.length} tools · ${fmt(fleet.totals.n, 0)} cycles</span>
      <button class="quiet-btn" id="export-csv">Download CSV</button><button class="primary-btn" id="print-report">Print / save as PDF</button></div>
    <div class="findings reveal"><h3>Key findings</h3><ul>${findings(fleet).map((f) => `<li>${f}</li>`).join("")}</ul></div>
    <div class="section-head reveal"><h2>Ranking per diameter</h2><p>OK rate first, then lower specific energy.</p>
      ${info("Tools are only ranked against tools of the same diameter, because a bigger drill needs more energy per mm. The ranking does not decide qualification: that is the Validation stage.")}</div>
    <div class="podiums reveal">${DIAMETERS.map((d) => {
      const g = rows.filter((t) => t.diameter === d).sort((a, b) => a.rank - b.rank);
      return `<div class="podium"><div class="podium-head">${diam(d)} mm</div>${g.map((t) => `
        <a class="podium-row" href="${toolHref(t.tool_ref)}"><span class="podium-rank">${t.rank}</span>
          <span class="podium-tool"><b class="mono">${esc(t.tool_ref)}</b><span class="muted">${esc(t.maker)}</span></span>
          <span class="podium-val"><b>${pct(t.ok_rate, 0)}</b><span class="muted">${fmt(t.energy_mm_med, 0)} J/mm</span></span></a>`).join("")}</div>`;
    }).join("")}</div>
    <div class="section-head reveal"><h2>Scorecard</h2><p>Every tool on one line. Click a row to open the tool.</p>
      ${info("OK rate = cycles ending on the normal code. Specific energy = median J per mm on OK cycles. Drift = last 10 % of OK cycles vs first 10 %, on the final program (⚑ = program changed). Decision = latest validation recorded for the tool.")}</div>
    <div class="card reveal"><div class="table-wrap" id="scorecard"></div></div>`;
  const drift = (k) => (t) => t[k] == null ? "–" : `<span class="${t[k] > 0 ? "pos" : "neg"}">${pct(t[k], 0, true)}</span>${k === "drift_energy" && t.program_changes.length ? ' <span class="prog-flag">⚑</span>' : ""}`;
  table(body.querySelector("#scorecard"), rows, [
    { key: "tool_ref", label: "Tool", html: (t) => `<span class="mono">${esc(t.tool_ref)}</span> <span class="muted">${esc(t.maker)}</span>` },
    { key: "diameter", label: "Ø (mm)", num: true, html: (t) => t.diameter.toFixed(1) },
    { key: "rank", label: "Rank in Ø", num: true, html: (t) => `${t.rank} / ${ranks.get(t.tool_ref).of}` },
    { key: "n", label: "Cycles", num: true },
    { key: "ok_rate", label: "OK rate", num: true, html: (t) => `<span class="ok-cell">${pct(t.ok_rate, 1)}<span class="ok-bar">${outcomeBar(t.outcomes, t.n)}</span></span>` },
    { key: "energy_mm_med", label: "J/mm", num: true, html: (t) => fmt(t.energy_mm_med, 0) },
    { key: "drift_energy", label: "Energy drift", num: true, html: drift("drift_energy") },
    { key: "drift_torque", label: "Torque P95 drift", num: true, html: drift("drift_torque") },
    { key: "decision", label: "Decision", nosort: true, html: (t) => decisionChip(t.decision) },
  ], { sortKey: "diameter", sortDir: 1, onRow: (t) => go(toolHref(t.tool_ref)) });

  body.querySelector("#export-csv").addEventListener("click", () => {
    const head = ["tool", "maker", "diameter_mm", "rank_in_diameter", "cycles", "ok", "ko", "ok_rate", "specific_energy_J_per_mm",
      "energy_drift", "torque_p95_drift", "program_changes", "decision", "decision_notes"];
    const q = (v) => (v == null ? "" : /[",\n;]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
    const lines = rows.sort((a, b) => a.diameter - b.diameter || a.rank - b.rank).map((t) => [t.tool_ref, t.maker, t.diameter, t.rank, t.n, t.n_ok, t.n_ko,
      t.ok_rate, t.energy_mm_med, t.drift_energy, t.drift_torque, t.program_changes.length,
      t.decision ? DECISIONS[t.decision.decision]?.[0] : "", t.decision?.notes || ""].map(q).join(","));
    const blob = new Blob([[head.join(","), ...lines].join("\n")], { type: "text/csv" });
    const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(blob), download: `${study.name.replace(/[^\w-]+/g, "_")}_scorecard.csv` });
    a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });
  body.querySelector("#print-report").addEventListener("click", () => {
    document.body.classList.add("print-report");
    window.print();
    setTimeout(() => document.body.classList.remove("print-report"), 500);
  });
}
