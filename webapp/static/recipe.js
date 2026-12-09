// Cleaning stage as a Dataiku-style "Prepare" recipe.
//   left : the script, one card per processor (switch, options, impact on the sample), + Add a step
//   right: live preview on a sample (one tool): every cycle, cells the recipe changes highlighted,
//          removed rows struck through, column headers with a quality bar and a menu of suggestions
//   Run  : applies the recipe to the full dataset (server rebuild, ~6 s); every later stage follows.
import { esc, fmt, info, diam, table } from "./ui.js";
import { toolHref, go } from "./app.js";

const OUTCOME = { ok: ["OK", "ok"], ko_end: ["KO end", "ko"], ko_stop: ["KO stop", "stop"] };
const DEC = { n_samples: 0, torque_p95: 2, thrust_p95: 3, torque_mean: 2, energy_J_per_mm: 1, cycle_time_s: 2, gap_max: 2 };

// canonical form, to compare a draft with the recipe the server applied
const byId = (spec) => new Map(spec.map((s) => [s.id, s]));
export function canon(recipe, spec) {
  const order = spec.map((s) => s.id);
  return JSON.stringify([...(recipe || [])].sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id))
    .map((s) => ({ id: s.id, enabled: !!s.enabled, params: Object.fromEntries(Object.keys(s.params || {}).sort().map((k) => [k, s.params[k]])) })));
}
const defaults = (s) => Object.fromEntries(s.params.map((p) => [p.key, p.default]));

function summaryOf(st, s) {
  const p = st.params;
  const choice = (k) => s.params.find((x) => x.key === k)?.options?.[p[k]];
  switch (st.id) {
    case "short_recordings": return `Below ${p.min_samples} samples · ${choice("action")}`;
    case "spikes": return `${choice("action")} · k ${p.k} · window ${p.window}`;
    case "smoothing": return `Moving average over ${p.window} samples`;
    case "outliers": return `${choice("action")} · z ${p.z}`;
    case "reference": return `OK cycles when at least ${p.min_ok}`;
    default: return choice("action") || "";
  }
}

function impactOf(id, L) {
  if (!L) return "";
  const n = (v, w) => `${fmt(v, 0)} ${w}${v === 1 ? "" : "s"}`;
  if (L.rows_removed != null) return `−${n(L.rows_removed, "row")}`;
  if (id === "negative_currents" || id === "spikes") return `${n(L.samples, "sample")} · ${n(L.cycles, "cycle")}`;
  if (id === "smoothing") return `${n(L.cycles, "cycle")}`;
  if (id === "short_recordings") return n(L.rows, "row");
  if (L.rows_marked != null) return `${n(L.rows_marked, "row")} marked`;
  if (id === "missing_values") return L.rows_imputed ? `${n(L.rows_imputed, "row")} imputed` : `${n(L.cells, "empty cell")}`;
  if (id === "outliers") return `${n(L.cells, "cell")}`;
  if (id === "reference") return L.tools_all ? `${n(L.tools_all, "tool")} on all cycles` : "OK cycles";
  return "";
}

function paramHtml(st, p) {
  const v = st.params[p.key];
  const name = `${st.id}.${p.key}`;
  if (p.kind === "choice") {
    return `<fieldset class="rp-field"><legend>${esc(p.label)}</legend>${Object.entries(p.options).map(([k, label]) =>
      `<label class="rp-radio"><input type="radio" name="${name}" value="${esc(k)}"${k === v ? " checked" : ""} data-step="${st.id}" data-key="${p.key}"><span>${esc(label)}</span></label>`).join("")}</fieldset>`;
  }
  const stepv = p.kind === "int" ? (p.key === "window" ? 2 : 1) : 0.5;
  return `<label class="rp-field rp-num"><span>${esc(p.label)}</span>
    <input type="range" min="${p.min}" max="${p.max}" step="${stepv}" value="${v}" data-step="${st.id}" data-key="${p.key}" data-kind="${p.kind}" aria-label="${esc(p.label)}">
    <input type="number" min="${p.min}" max="${p.max}" step="${stepv}" value="${v}" data-step="${st.id}" data-key="${p.key}" data-kind="${p.kind}" aria-label="${esc(p.label)} value"></label>`;
}

function stepHtml(st, spec, open, log, n) {
  const s = spec.get(st.id);
  return `<div class="rp-step${st.enabled ? "" : " off"}${open ? " open" : ""}" data-id="${st.id}">
    <div class="rp-step-row">
      <span class="rp-num-badge">${n}</span>
      <label class="switch" title="${st.enabled ? "Disable" : "Enable"} this step"><input type="checkbox" data-toggle="${st.id}"${st.enabled ? " checked" : ""}><i></i></label>
      <button class="rp-step-sum" type="button" data-open="${st.id}" aria-expanded="${open}"><span class="rp-icon">${esc(s.icon)}</span>
        <span class="rp-text"><b>${esc(s.title)}<span class="rp-impact" title="Effect on the preview sample">${st.enabled ? esc(impactOf(st.id, log?.[st.id])) : "off"}</span></b><small>${esc(summaryOf(st, s))}</small></span></button>
      <button class="rp-del" type="button" data-del="${st.id}" title="Remove this step" aria-label="Remove ${esc(s.title)}">×</button>
    </div>
    ${open ? `<div class="rp-step-body"><p>${esc(s.text)}</p>${s.params.map((p) => paramHtml(st, p)).join("")}</div>` : ""}
  </div>`;
}

// Suggestions offered by a column header (Dataiku-style), as recipe edits
function suggestions(col) {
  const out = [];
  if (col.key === "n_samples") out.push(["short_recordings", { action: "remove" }, "Remove short recordings"]);
  if (col.missing) {
    out.push(["missing_values", { action: "median_tool" }, "Impute empty values with the tool median"]);
    out.push(["missing_values", { action: "interpolate" }, "Interpolate empty values along the hole order"]);
    out.push(["missing_values", { action: "remove" }, "Remove rows with empty values"]);
  }
  if (["torque_p95", "torque_mean", "thrust_p95"].includes(col.key)) {
    out.push(["spikes", { action: "median" }, "Remove spikes in the raw signal"]);
    out.push(["negative_currents", { action: "clip" }, "Clip negative currents to 0 A"]);
    out.push(["smoothing", {}, "Smooth the raw signal"]);
  }
  if (col.key !== "n_samples") {
    out.push(["outliers", { action: "clip" }, "Clip extreme values (winsorize)"]);
    out.push(["outliers", { action: "remove" }, "Remove rows with extreme values"]);
  }
  return out;
}
const OUTCOME_SUGG = [["ko_cycles", { action: "keep" }, "Keep KO cycles and mark them"], ["ko_cycles", { action: "remove_stopped" }, "Remove cycles stopped before the last step"], ["ko_cycles", { action: "remove_all" }, "Remove every KO cycle"]];
const PROGRAM_SUGG = [["program_changes", { action: "final" }, "Measure drift on the final program"], ["program_changes", { action: "remove_earlier" }, "Remove cycles before the final program"]];

function qualityBar(col, n) {
  if (!n) return "";
  const kept = col.kept, removed = n - kept;
  const seg = (v, cls) => v > 0 ? `<i class="${cls}" style="flex:${v}"></i>` : "";
  const clean = kept - col.missing - col.modified;
  return `<span class="qbar" title="${fmt(clean, 0)} unchanged · ${fmt(col.modified, 0)} modified · ${fmt(col.missing, 0)} empty · ${fmt(removed, 0)} removed">${seg(clean, "q-ok")}${seg(col.modified, "q-mod")}${seg(col.missing, "q-miss")}${seg(removed, "q-del")}</span>`;
}

function previewHtml(P) {
  const cols = P.columns;
  const head = `<tr><th class="pv-idx">#</th>
    <th><button class="pv-col" data-colmenu="outcome" type="button">Outcome<small>text</small></button></th>
    <th><button class="pv-col" data-colmenu="program" type="button">Program<small>text</small></button></th>
    ${cols.map((c, i) => `<th class="num"><button class="pv-col" data-colmenu="${i}" type="button">${esc(c.label)}<small>${esc(c.unit || "count")}</small>${qualityBar(c, P.n)}</button></th>`).join("")}</tr>`;
  const body = P.rows.map((r) => {
    const o = OUTCOME[r.outcome] || [r.outcome, ""];
    return `<tr class="pv-${r.status}" title="${r.status === "removed" ? "Removed by the recipe" : r.status === "excluded" ? "Kept, left out of indicators" : ""}">
      <td class="pv-idx">${r.hole_idx}</td><td><span class="pv-out ${o[1]}">${o[0]}</span></td>
      <td>P${r.program}${r.final ? "" : ' <span class="muted">· earlier</span>'}</td>
      ${r.values.map((v, i) => {
        const k = cols[i].key, j = r.changed.indexOf(k);
        const before = j >= 0 ? r.before[j] : null;
        return `<td class="num${j >= 0 ? " pv-mod" : ""}${v == null ? " pv-empty" : ""}"${j >= 0 ? ` title="Before: ${before == null ? "empty" : fmt(before, DEC[k])}"` : ""}>${v == null ? "empty" : fmt(v, DEC[k])}</td>`;
      }).join("")}</tr>`;
  }).join("");
  return `<table class="pv-table"><thead>${head}</thead><tbody>${body}</tbody></table>`;
}

function colMenuHtml(P, key) {
  let title, stats = "", items;
  if (key === "outcome") { title = "Outcome"; items = OUTCOME_SUGG; }
  else if (key === "program") { title = "Program"; items = PROGRAM_SUGG; }
  else {
    const c = P.columns[+key];
    title = `${c.label}${c.unit ? ` (${c.unit})` : ""}`;
    const mx = Math.max(1, ...c.hist);
    stats = `<div class="cm-hist">${c.hist.map((h) => `<i style="height:${Math.max(2, (h / mx) * 100)}%"></i>`).join("")}</div>
      <dl class="cm-stats"><div><dt>Min</dt><dd>${fmt(c.min, DEC[c.key])}</dd></div><div><dt>Median</dt><dd>${fmt(c.median, DEC[c.key])}</dd></div><div><dt>Max</dt><dd>${fmt(c.max, DEC[c.key])}</dd></div>
      <div><dt>Modified</dt><dd>${fmt(c.modified, 0)}</dd></div><div><dt>Empty</dt><dd>${fmt(c.missing, 0)}</dd></div><div><dt>Removed rows</dt><dd>${fmt(P.removed, 0)}</dd></div></dl>`;
    items = suggestions(c);
  }
  return `<div class="cm-head"><b>${esc(title)}</b><button type="button" class="cm-close" aria-label="Close">×</button></div>${stats}
    <div class="cm-kicker">Suggested steps</div>${items.map(([id, params, label], i) => `<button type="button" class="cm-item" data-sugg="${i}" data-sid="${id}" data-params='${esc(JSON.stringify(params))}'>${esc(label)}</button>`).join("")}`;
}

// ---------------------------------------------------------------------------------------------
let listeners = null; // document listeners of the recipe on screen
export function renderRecipe(root, C, fleet, { draft, saveDraft, run, message }) {
  listeners?.abort();
  listeners = new AbortController();
  const { signal } = listeners;
  const spec = byId(C.spec);
  const applied = C.recipe;
  let recipe = draft ? JSON.parse(JSON.stringify(draft)) : JSON.parse(JSON.stringify(applied));
  let open = null, P = null, plog = null, token = 0, timer = null;
  const tools = C.tools.filter((t) => t.files);
  let sample = tools.find((t) => t.tool_ref === "DT00043")?.tool_ref || tools[0]?.tool_ref;
  const modified = () => canon(recipe, C.spec) !== canon(applied, C.spec);
  const isDefault = () => canon(recipe, C.spec) === canon(C.default_recipe, C.spec);

  root.innerHTML = `<div class="recipe card reveal">
    <div class="recipe-bar">
      <div class="recipe-title"><b>Prepare recipe</b><span id="rp-state"></span></div>
      <span class="recipe-msg" id="rp-msg">${esc(message || "")}</span>
      <button class="quiet-btn" id="rp-reset" type="button">Reset to default</button>
      <button class="primary-btn" id="rp-run" type="button">Run recipe</button>
    </div>
    <div class="recipe-grid">
      <div class="recipe-script" id="rp-script"></div>
      <div class="recipe-preview">
        <div class="pv-head">
          <div><b>Preview on a sample</b> <select class="sel" id="rp-sample" aria-label="Sample tool">${tools.map((t) => {
            const f = fleet.tools.find((x) => x.tool_ref === t.tool_ref);
            return `<option value="${esc(t.tool_ref)}"${t.tool_ref === sample ? " selected" : ""}>${esc(t.tool_ref)}${f ? ` · ${esc(f.maker)} ${diam(f.diameter)}` : ""} · ${t.files} cycles</option>`;
          }).join("")}</select>
            ${info("The preview runs the draft recipe on one tool, like a Dataiku sample. Highlighted cells were changed by the recipe (hover for the value before), struck rows are removed, grey rows are kept but left out of indicators. Click a column header for its profile and suggested steps. <b>Run recipe</b> applies it to the full dataset.")}</div>
          <div class="pv-legend"><span><i class="q-mod"></i>Modified</span><span><i class="q-miss"></i>Empty</span><span><i class="q-del"></i>Removed</span></div>
        </div>
        <div class="pv-sum" id="rp-sum">Loading the preview…</div>
        <div class="pv-wrap" id="rp-preview"></div>
        <div class="col-menu" id="rp-colmenu" hidden></div>
      </div>
    </div>
  </div>`;
  const $ = (s) => root.querySelector(s);

  function drawScript() {
    const inRecipe = new Set(recipe.map((s) => s.id));
    const missing = C.spec.filter((s) => !inRecipe.has(s.id));
    const phase = (ph, label) => {
      const steps = recipe.filter((s) => spec.get(s.id).phase === ph);
      return `<div class="rp-phase">${label}</div>${steps.length ? steps.map((s) => stepHtml(s, spec, open === s.id, plog, recipe.indexOf(s) + 1)).join("") : '<div class="rp-none">No step</div>'}`;
    };
    $("#rp-script").innerHTML = `${phase("samples", "On the 100 Hz samples")}${phase("cycles", "On the cycles · one row per hole")}
      <details class="rp-add"${missing.length ? "" : " hidden"}><summary class="quiet-btn">+ Add a step</summary>
        <div class="rp-lib">${missing.map((s) => `<button type="button" class="rp-lib-item" data-add="${s.id}"><span class="rp-icon">${esc(s.icon)}</span>
          <span><b>${esc(s.title)}</b><small>${esc(s.category)} · ${esc(s.text)}</small></span></button>`).join("")}</div></details>
      <p class="rp-always">Always applied: depth profiles keep only the samples where the drill advances, averaged every ${C.depth_bin_mm} mm.</p>`;
    const m = modified();
    $("#rp-state").innerHTML = m ? '<span class="rp-badge draft">Draft · not run</span>' : `<span class="rp-badge live">Applied</span>${isDefault() ? '<span class="muted">default recipe</span>' : ""}`;
    $("#rp-run").disabled = !m;
    $("#rp-reset").disabled = isDefault();
  }

  async function preview() {
    const my = ++token;
    $("#rp-sum").textContent = "Updating the preview…";
    root.querySelector(".recipe-preview").classList.add("busy");
    try {
      const r = await fetch("/api/recipe/preview", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ tool: sample, recipe }) });
      const body = await r.json();
      if (!r.ok) throw new Error(body.error || r.status);
      if (my !== token) return;
      P = body; plog = body.log;
      const cells = P.columns.reduce((s, c) => s + c.modified, 0);
      $("#rp-sum").innerHTML = `<b>${fmt(P.kept, 0)}</b> of ${fmt(P.n, 0)} rows kept${P.removed ? ` · <b class="neg-ink">${fmt(P.removed, 0)} removed</b>` : ""}${P.excluded ? ` · ${fmt(P.excluded, 0)} left out of indicators` : ""} · <b>${fmt(cells, 0)}</b> cells modified`;
      $("#rp-preview").innerHTML = previewHtml(P);
      drawScript();
    } catch (e) {
      if (my === token) $("#rp-sum").textContent = `The preview could not run: ${e.message}`;
    } finally { if (my === token) root.querySelector(".recipe-preview").classList.remove("busy"); }
  }
  const changed = (now = false) => {
    saveDraft(modified() ? recipe : null);
    drawScript();
    clearTimeout(timer);
    timer = setTimeout(preview, now ? 0 : 350);
  };
  const setParam = (id, k, v) => { const st = recipe.find((s) => s.id === id); if (st) st.params[k] = v; };
  const apply = (id, params) => {
    let st = recipe.find((s) => s.id === id);
    if (!st) { st = { id, enabled: true, params: defaults(spec.get(id)) }; recipe.push(st); recipe.sort((a, b) => C.spec.findIndex((s) => s.id === a.id) - C.spec.findIndex((s) => s.id === b.id)); }
    st.enabled = true;
    Object.assign(st.params, params);
    open = id;
    changed(true);
    requestAnimationFrame(() => { const el = root.querySelector(`.rp-step[data-id="${id}"]`); el?.classList.add("flash"); el?.scrollIntoView({ block: "nearest" }); });
  };

  // script events
  const script = $("#rp-script");
  script.addEventListener("click", (e) => {
    const t = e.target.closest("[data-open],[data-del],[data-add]");
    if (!t) return;
    if (t.dataset.open) { open = open === t.dataset.open ? null : t.dataset.open; drawScript(); }
    else if (t.dataset.del) { recipe = recipe.filter((s) => s.id !== t.dataset.del); if (open === t.dataset.del) open = null; changed(); }
    else if (t.dataset.add) apply(t.dataset.add, {});
  });
  script.addEventListener("change", (e) => {
    const t = e.target;
    if (t.dataset.toggle) { const st = recipe.find((s) => s.id === t.dataset.toggle); st.enabled = t.checked; return changed(); }
    if (t.type === "radio") { setParam(t.dataset.step, t.dataset.key, t.value); return changed(); }
    if (t.dataset.kind) {
      const p = spec.get(t.dataset.step).params.find((x) => x.key === t.dataset.key);
      let v = Math.min(p.max, Math.max(p.min, Number(t.value)));
      if (!Number.isFinite(v)) v = p.default;
      if (p.kind === "int") { v = Math.round(v); if (p.key === "window" && v % 2 === 0) v += 1; }
      setParam(t.dataset.step, t.dataset.key, v);
      changed();
    }
  });
  script.addEventListener("input", (e) => { // keep the slider and the number box in step while dragging
    const t = e.target;
    if (!t.dataset.kind) return;
    t.closest(".rp-num").querySelectorAll("input").forEach((x) => { if (x !== t) x.value = t.value; });
  });

  // column menu
  const menu = $("#rp-colmenu");
  const closeMenu = () => { menu.hidden = true; };
  $("#rp-preview").addEventListener("click", (e) => {
    const b = e.target.closest("[data-colmenu]");
    if (!b || !P) return;
    menu.innerHTML = colMenuHtml(P, b.dataset.colmenu);
    const box = root.querySelector(".recipe-preview").getBoundingClientRect(), r = b.getBoundingClientRect();
    menu.style.left = `${Math.max(8, Math.min(r.left - box.left, box.width - 300))}px`;
    menu.style.top = `${r.bottom - box.top + 6}px`;
    menu.hidden = false;
  });
  menu.addEventListener("click", (e) => {
    if (e.target.closest(".cm-close")) return closeMenu();
    const it = e.target.closest("[data-sid]");
    if (it) { closeMenu(); apply(it.dataset.sid, JSON.parse(it.dataset.params)); }
  });
  document.addEventListener("click", (e) => { if (!menu.hidden && !menu.contains(e.target) && !e.target.closest("[data-colmenu]")) closeMenu(); }, { signal });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeMenu(); }, { signal });

  $("#rp-sample").addEventListener("change", (e) => { sample = e.target.value; closeMenu(); preview(); });
  $("#rp-reset").addEventListener("click", () => { recipe = JSON.parse(JSON.stringify(C.default_recipe)); open = null; changed(true); });
  $("#rp-run").addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = "Running on the full dataset…";
    $("#rp-msg").textContent = "";
    try { await run(recipe); }
    catch (err) { $("#rp-msg").textContent = err.message; $("#rp-msg").classList.add("bad"); btn.textContent = "Run recipe"; btn.disabled = false; }
  });

  drawScript();
  preview();
}

// ---------------------------------------------------------------------------------------------
// Whole Cleaning stage: funnel of the applied recipe, the recipe, then the per-tool table
export function renderCleaning(body, C, fleet, opts) {
  const T = C.totals;
  const funnel = [
    ["Files in the dataset", T.files, "One export per drilled hole"],
    ["Rows kept", T.kept, T.removed ? `${T.removed} removed by the recipe` : "No row removed"],
    ["Usable recordings", T.usable, T.short ? `${T.short} short recording${T.short === 1 ? "" : "s"} left out of indicators` : "Every kept row has a usable curve"],
    ["Complete indicators", T.usable - T.incomplete, T.imputed ? `${T.imputed} rows imputed` : T.incomplete ? `${T.incomplete} with an empty value` : "No empty value"],
    ["OK cycles (reference)", T.ok, `${T.ko_end + T.ko_stop} KO cycles kept and marked`],
  ];
  body.innerHTML = `
    <div class="funnel reveal">${funnel.map(([label, n, sub], i) => `
      <div class="funnel-step"><div class="funnel-bar"><i style="width:${(n / T.files * 100).toFixed(1)}%"></i></div>
        <div class="funnel-num">${fmt(n, 0)}</div><div class="funnel-label">${esc(label)}</div><div class="funnel-sub">${esc(sub)}</div>${i < funnel.length - 1 ? '<span class="funnel-arrow">→</span>' : ""}</div>`).join("")}
    </div>
    <div id="recipe-slot"></div>
    <div class="card reveal" style="margin-top:14px"><div class="card-head"><h3>Per tool<span class="sub">What each tool keeps after the applied recipe. Click a row to open the tool.</span></h3>
      ${info("Kept = rows left after the recipe removed some. Usable = recordings with enough samples. Imputed / clipped = rows where the recipe filled or capped an indicator. Programs = distinct set-point combinations seen during the test. Reference = the cycles medians, envelopes and drift are computed on.")}</div>
      <div class="table-wrap" id="clean-table"></div></div>`;
  renderRecipe(body.querySelector("#recipe-slot"), C, fleet, opts);
  const byRef = new Map(fleet.tools.map((t) => [t.tool_ref, t]));
  const rows = C.tools.map((r) => ({ ...r, maker: byRef.get(r.tool_ref)?.maker, diameter: byRef.get(r.tool_ref)?.diameter }));
  table(body.querySelector("#clean-table"), rows, [
    { key: "tool_ref", label: "Tool", html: (r) => `<span class="mono">${esc(r.tool_ref)}</span>${r.maker ? ` <span class="muted">${esc(r.maker)} ${diam(r.diameter)}</span>` : ' <span class="muted">every row removed</span>'}` },
    { key: "files", label: "Files", num: true },
    { key: "removed", label: "Removed", num: true, html: (r) => r.removed ? `<b class="neg-ink">−${r.removed}</b>` : "0" },
    { key: "usable", label: "Usable", num: true },
    { key: "imputed", label: "Imputed", num: true },
    { key: "clipped", label: "Clipped", num: true },
    { key: "ok", label: "OK", num: true },
    { key: "ko_end", label: "KO end", num: true, title: "All steps ran, abnormal end code" },
    { key: "ko_stop", label: "KO stopped", num: true, title: "Stopped before the last step" },
    { key: "programs", label: "Programs", num: true, html: (r) => `${r.programs}${r.changes ? ' <span class="prog-flag">⚑</span>' : ""}` },
    { key: "reference", label: "Reference", html: (r) => r.reference === "ok" ? "OK cycles" : r.reference === "all" ? "<b>All cycles</b>" : "–" },
  ], { onRow: (r) => r.maker && go(toolHref(r.tool_ref)) });
}
