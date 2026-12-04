// Study workspace: studies list, study shell (sidebar + tabs) and the Overview / Data review /
// Validation tabs. Individual and Group tabs are delegated to tool.js / cycle.js / group.js.
import { esc, fmt, info, confirmButton } from "./ui.js";
import { fleetTiles, matrixHtml } from "./fleet.js";
import { renderTool } from "./tool.js";
import { renderCycle } from "./cycle.js";
import { renderGroup } from "./group.js";
import { state, go, toolHref } from "./app.js";
import { activeServer, serverStatusHtml } from "./settings.js";

const STORE = "setitec.studies";
const DEFAULT_ID = "showcase-study";
const TABS = [
  ["overview", "Overview", "⌂"], ["ingest", "Data review", "⇧"], ["individual", "Individual", "◎"],
  ["group", "Group", "⊞"], ["validate", "Validation", "✓"],
];
const lastReports = new Map();

function studies() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORE) || "null");
    if (Array.isArray(saved) && saved.length) return saved;
  } catch {}
  const initial = [{
    id: DEFAULT_ID, name: "Setitec tool performance review", source: "Local dataset",
    folder: "Data/04 Qualification Outils Coupants", dataValidated: false, created: new Date().toISOString(),
  }];
  saveStudies(initial);
  return initial;
}
function saveStudies(items) { try { localStorage.setItem(STORE, JSON.stringify(items)); } catch {} }
function studyById(id) { return studies().find((s) => s.id === id) || null; }
const setStudy = (id, patch) => saveStudies(studies().map((s) => s.id === id ? { ...s, ...patch } : s));
const safeDate = (iso) => {
  const d = new Date(iso);
  return Number.isNaN(+d) ? "—" : `${d.getDate()} ${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][d.getMonth()]} ${d.getFullYear()}`;
};
function metricTiles(items) {
  return `<div class="tiles">${items.map(([label, value, detail]) => `<div class="tile"><div class="k">${esc(label)}</div><div class="v">${value}</div>${detail ? `<div class="d">${detail}</div>` : ""}</div>`).join("")}</div>`;
}

export function sidebar(active, study = null) {
  const list = studies().slice(0, 8).map((s) => `<a class="side-study ${study?.id === s.id ? "active" : ""}" href="#/study/${encodeURIComponent(s.id)}/overview" title="${esc(s.name)}"><span class="study-dot"></span><span>${esc(s.name)}</span></a>`).join("");
  return `<aside class="side-nav">
    <a class="brand" href="#/studies"><b>SETITEC</b><span>Performance workbench</span></a>
    <a class="side-link ${active === "studies" ? "active" : ""}" href="#/studies"><span class="side-icon">▦</span>Studies</a>
    <div class="side-studies">${list}</div>
    <div class="side-spacer"></div>
    <a class="side-link ${active === "settings" ? "active" : ""}" href="#/settings"><span class="side-icon">⚙</span>Settings</a>
    <div class="side-user"><span class="avatar">N</span><span><b>Nathan</b><small>${serverStatusHtml(activeServer(), true)}</small></span></div>
  </aside>`;
}
export function lastStudy() {
  const all = studies();
  return all.find((s) => s.id === state.study) || null;
}
export function frame(active, study, content) {
  return `<div class="workbench">${sidebar(active, study)}<div class="work-area">${content}</div></div>`;
}

export function renderStudyHome(root, fleet) {
  const all = studies();
  const cards = all.map((s) => `<article class="study-card">
    <h2><a class="study-link" href="#/study/${encodeURIComponent(s.id)}/overview">${esc(s.name)}</a></h2><p>${esc(s.source)}</p>
    <div class="study-card-foot"><span class="review-chip ${s.dataValidated ? "reviewed" : ""}">${s.dataValidated ? "Data reviewed ✓" : "Data not reviewed"}</span><span>${esc(safeDate(s.created))}</span>
      ${all.length > 1 ? `<button class="link-btn danger" data-delete="${esc(s.id)}" aria-label="Delete ${esc(s.name)}">Delete</button>` : ""}</div>
  </article>`).join("");
  root.innerHTML = frame("studies", null, `
    <div class="home-head"><div><h1>Studies</h1><p>${fmt(fleet.tools.length, 0)} tools · ${fmt(fleet.totals.n, 0)} cycles in the current dataset.</p></div></div>
    <div class="study-grid">${cards}<form class="study-card study-create" id="new-study-form"><b>New study</b>
      <input id="new-study-name" placeholder="Study name" autocomplete="off" maxlength="120" required aria-label="Study name">
      <button class="primary-btn" type="submit">Create</button></form></div>`);
  root.querySelector("#new-study-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const name = e.currentTarget.querySelector("#new-study-name").value.trim();
    if (!name) return;
    const id = `study-${Date.now().toString(36)}`;
    saveStudies([{ id, name, source: "Local dataset", folder: "", dataValidated: false, created: new Date().toISOString() }, ...studies()]);
    go(`#/study/${encodeURIComponent(id)}/overview`);
  });
  root.querySelectorAll("[data-delete]").forEach((btn) => confirmButton(btn, () => {
    const id = btn.dataset.delete;
    saveStudies(studies().filter((s) => s.id !== id));
    try { localStorage.removeItem(`setitec.reviews.${id}`); } catch {}
    lastReports.delete(id);
    if (state.study === id) state.study = null;
    dispatchEvent(new HashChangeEvent("hashchange"));
  }, "Confirm"));
}

const notFound = (title, text, href, label) =>
  `<div class="review-empty"><b>${esc(title)}</b><p>${esc(text)}</p><a class="quiet-btn" href="${href}">${esc(label)}</a></div>`;

// Returns the draw callback of the tab, or false when it redirected.
export async function renderStudy(root, fleet, id, tab = "overview", a, b) {
  const study = studyById(id);
  if (!study) {
    root.innerHTML = frame(null, null, notFound("Study not found", "It may have been deleted, or the link is from another browser.", "#/studies", "All studies"));
    return null;
  }
  if (!TABS.some(([key]) => key === tab)) { go(`#/study/${encodeURIComponent(study.id)}/overview`); return false; }
  if (tab === "individual" && !a) {
    const ref = fleet.tools.some((t) => t.tool_ref === state.tool) ? state.tool : fleet.tools[0].tool_ref;
    go(toolHref(ref)); return false;
  }
  const sid = encodeURIComponent(study.id);
  const tabs = TABS.map(([key, label]) => `<a href="#/study/${sid}/${key}" class="study-tab ${tab === key ? "active" : ""}">${label}${key === "ingest" && study.dataValidated ? '<span class="tab-check">✓</span>' : ""}</a>`).join("");
  root.innerHTML = frame(tab, study, `
    <div class="study-heading"><h1 id="study-name">${esc(study.name)}</h1><button class="link-btn" id="rename-study">Rename</button></div>
    <nav class="study-tabs" aria-label="Study sections">${tabs}</nav><div id="study-tab-body"></div>`);
  bindRename(root, study);
  const body = root.querySelector("#study-tab-body");
  try {
    if (tab === "overview") overview(body, fleet, study);
    if (tab === "ingest") return ingestion(body, study);
    if (tab === "individual") {
      if (!fleet.tools.some((t) => t.tool_ref === a)) {
        body.innerHTML = notFound(`Tool ${a} not found`, "This dataset has no tool with that reference.", toolHref(fleet.tools[0].tool_ref), "Open the first tool");
        return null;
      }
      state.tool = a;
      if (b != null) {
        if (!/^\d+$/.test(b)) { go(toolHref(a)); return false; }
        state.cycle = +b;
        return await renderCycle(body, fleet, +b, a);
      }
      return await renderTool(body, fleet, a);
    }
    if (tab === "group") return await renderGroup(body, fleet);
    if (tab === "validate") validation(body, fleet, study);
  } catch (e) {
    if (e.status !== 404) throw e;
    const back = tab === "individual" && a ? [toolHref(a), `Back to ${a}`] : [`#/study/${sid}/overview`, "Back to overview"];
    body.innerHTML = notFound("Not found", b != null ? `No cycle with id ${b} in this dataset.` : e.message, ...back);
  }
  return null;
}

function bindRename(root, study) {
  const btn = root.querySelector("#rename-study");
  btn.addEventListener("click", () => {
    const h1 = btn.parentElement.querySelector("#study-name");
    const form = document.createElement("form");
    form.className = "rename-form";
    form.innerHTML = `<input value="${esc(study.name)}" maxlength="120" aria-label="Study name" required><button class="primary-btn" type="submit">Save</button><button class="quiet-btn" type="button">Cancel</button>`;
    const restore = () => { form.replaceWith(h1); btn.hidden = false; };
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      const name = form.querySelector("input").value.trim();
      if (!name) return;
      setStudy(study.id, { name }); study.name = name;
      h1.textContent = name; restore();
      document.querySelectorAll(".side-study.active span:last-child").forEach((el) => { el.textContent = name; });
    });
    form.querySelector("button[type=button]").addEventListener("click", restore);
    form.addEventListener("keydown", (e) => { if (e.key === "Escape") restore(); });
    h1.replaceWith(form); btn.hidden = true;
    form.querySelector("input").select();
  });
}

function overview(body, fleet, study) {
  const recent = reviewRecords(study.id);
  const sid = encodeURIComponent(study.id);
  body.innerHTML = `
    ${fleetTiles(fleet)}
    <section>
      <div class="section-head"><h2>Tools by maker and diameter</h2><p>Click a tool to open its individual analysis.</p>
        ${info("Bar = share of OK and KO cycles. Trace = specific energy over the tool's life (thin: each cycle, bold: 9-cycle median). Drift = change in specific energy between the first and last 10 % of OK cycles, counted only on cycles run with the tool's final drilling program. ⚑ = the program changed during the test.")}</div>
      ${matrixHtml(fleet)}
    </section>
    <section>
      <div class="journey-grid">
        <a class="journey-card" href="#/study/${sid}/ingest"><span class="journey-num">01</span><div><h3>Review the data</h3><p>Scan a folder and check files, signals and stop codes.${study.dataValidated ? " <b>Done ✓</b>" : ""}</p></div><span class="journey-arrow">→</span></a>
        <a class="journey-card" href="#/study/${sid}/individual"><span class="journey-num">02</span><div><h3>Analyse one tool</h3><p>Wear trend, depth signature, failures and every cycle.</p></div><span class="journey-arrow">→</span></a>
        <a class="journey-card" href="#/study/${sid}/group"><span class="journey-num">03</span><div><h3>Compare a group</h3><p>Tools of one diameter or maker side by side, clusters and outliers.</p></div><span class="journey-arrow">→</span></a>
        <a class="journey-card" href="#/study/${sid}/validate"><span class="journey-num">04</span><div><h3>Record your validation</h3><p>Your conclusion and rationale, per tool or for the study.${recent.length ? ` <b>${recent.length} saved</b>` : ""}</p></div><span class="journey-arrow">→</span></a>
      </div>
    </section>
    ${recent.length ? `<section><div class="section-head home-section-head"><h2>Latest validations</h2><a href="#/study/${sid}/validate">View all →</a></div><div class="review-list">${recent.slice(0, 3).map(reviewRow).join("")}</div></section>` : ""}`;
}

function ingestion(body, study) {
  const report = lastReports.get(study.id);
  const server = activeServer();
  body.innerHTML = `<div class="ingest-layout"><div class="ingest-main">
      <div class="source-options"><label class="source-card selected"><input type="radio" name="source-type" value="folder" checked><span class="source-glyph">▤</span><span><b>Folder</b><small>Setitec XLS exports or CSV files</small></span></label>
        <label class="source-card"><input type="radio" name="source-type" value="server"><span class="source-glyph">⌁</span><span><b>Setitec server</b><small>${esc(server.name)}</small></span></label></div>
      <form class="folder-form" id="scan-form"><label for="folder-path">Folder</label><div class="folder-input-row"><input id="folder-path" name="folder" value="${esc(study.folder || "")}" placeholder="Data/04 Qualification Outils Coupants" autocomplete="off"><button class="primary-btn" type="submit">Scan folder <span>→</span></button></div><p class="field-hint">Read-only: files are inspected, not modified or imported.</p><div id="scan-error" class="inline-error hidden"></div></form>
      <div class="server-form hidden" id="server-form"><div class="server-line">${serverStatusHtml(server)}<span class="muted">${esc(server.kind === "demo" ? "Local dataset" : `${server.host}:${server.port}`)}</span></div><a class="quiet-btn" href="#/settings">Manage connections</a></div>
      <div id="scan-result">${report ? reportHtml(report, study) : placeholderReview()}</div>
    </div><aside class="ingest-aside"><div class="side-card"><h3>What the scan checks</h3><ul><li>Readable files and formats</li><li>Export sections and data rows</li><li>Signal columns found</li><li>Missing values and ranges</li><li>Stop-code counts</li><li>Duplicate file names</li></ul></div></aside></div>`;
  body.querySelector("#scan-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const folder = body.querySelector("#folder-path").value.trim();
    const button = body.querySelector("#scan-form button[type=submit]");
    const error = body.querySelector("#scan-error");
    error.classList.add("hidden"); button.disabled = true; button.textContent = "Scanning…";
    try {
      const response = await fetch("/api/ingest/scan", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ folder }) });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || "Could not scan that folder");
      lastReports.set(study.id, payload);
      setStudy(study.id, { folder, source: `Folder · ${folder}`, dataValidated: false });
      study.dataValidated = false;
      body.querySelector("#scan-result").innerHTML = reportHtml(payload, study);
      bindReportActions(body, payload, study);
    } catch (err) { error.textContent = err.message; error.classList.remove("hidden"); }
    finally { button.disabled = false; button.innerHTML = 'Scan folder <span>→</span>'; }
  });
  body.querySelectorAll(".source-card input").forEach((input) => input.addEventListener("change", () => {
    body.querySelectorAll(".source-card").forEach((card) => card.classList.toggle("selected", card.contains(input) && input.checked));
    const server = input.value === "server";
    body.querySelector("#scan-form").classList.toggle("hidden", server);
    body.querySelector("#server-form").classList.toggle("hidden", !server);
  }));
  if (report) bindReportActions(body, report, study);
  return null;
}

function placeholderReview() {
  return `<div class="review-empty"><div class="empty-icon">⌕</div><b>No folder scanned yet</b><p>The scan lists files, signals and stop codes so you can judge whether the data is usable.</p></div>`;
}
function reportHtml(report, study) {
  const codeRows = report.stop_codes.length ? report.stop_codes.slice(0, 12).map((r) => `<tr><td class="mono">${r.code}</td><td class="num">${fmt(r.count, 0)}</td></tr>`).join("") : `<tr><td colspan="2" class="muted">No stop-code column</td></tr>`;
  const signalRows = ["Position (mm)", "Torque current (A)", "Thrust current (A)", "Spindle power (W)", "Peck gap (mm)", "Step", "Stop code"].map((name) => {
    const count = report.signal_files[name] || 0;
    return `<div class="signal-row"><span>${esc(name)}</span><b>${fmt(count, 0)} files</b><span class="signal-track"><i style="width:${report.files_found ? Math.round(count / report.files_found * 100) : 0}%"></i></span></div>`;
  }).join("");
  const qualityRows = Object.entries(report.signal_quality || {}).filter(([name]) => !["Step", "Stop code"].includes(name)).map(([name, q]) => {
    const missingPct = q.rows ? `${(q.missing / q.rows * 100).toFixed(1)}%` : "—";
    return `<tr><td>${esc(name)}</td><td class="num">${fmt(q.rows, 0)}</td><td class="num">${missingPct}${q.non_numeric ? ` <span class="muted">· ${fmt(q.non_numeric, 0)} non-numeric</span>` : ""}</td><td class="num">${fmt(q.p50, 3)}</td><td class="num">${fmt(q.p95, 3)}</td><td class="num">${fmt(q.min, 3)} – ${fmt(q.max, 3)}</td></tr>`;
  }).join("");
  const files = report.files.map((f) => `<tr><td title="${esc(f.name)}"><span class="mono file-name">${esc(f.name)}</span></td><td>${esc(f.format.toUpperCase())}</td><td class="num">${fmt(f.rows, 0)}</td><td><span class="file-state ${f.status === "error" ? "error" : f.notes.length ? "note" : ""}">${f.status === "error" ? "Read error" : f.notes.length ? "Check" : "Read"}</span></td><td class="muted">${esc(f.notes.join(" · ") || (f.sections.length ? f.sections.join(", ") : f.signals.join(", ")))}</td></tr>`).join("");
  return `<div class="scan-report"><div class="report-head"><div><span class="report-eyebrow">Scan complete</span><h3>${esc(report.folder)}</h3></div><span class="scan-badge">${report.files_with_errors ? `${report.files_with_errors} read issues` : "No read issues"}</span></div>
    ${metricTiles([["Files", fmt(report.files_found, 0), `${report.by_format.xls || 0} XLS · ${report.by_format.csv || 0} CSV`], ["Files read", fmt(report.files_read, 0), `${fmt(report.files_with_errors, 0)} errors`], ["Data rows", fmt(report.data_rows, 0), ""], ["Duplicate names", fmt(report.duplicates, 0), ""]])}
    <div class="grid cols-2 report-grids"><div class="card"><div class="card-head"><h3>Signal coverage<span class="sub">Files containing each signal.</span></h3></div><div class="signal-list">${signalRows}</div></div>
      <div class="card"><div class="card-head"><h3>Stop codes<span class="sub">Occurrences of each recorded code.</span></h3>${info("Counted from step results (XLS) or rows (CSV). Combined codes are shown as recorded, not decoded.")}</div><div class="table-wrap"><table class="t"><thead><tr><th>Code</th><th class="num">Count</th></tr></thead><tbody>${codeRows}</tbody></table></div></div></div>
    <div class="card distribution-card"><div class="card-head"><h3>Signal values<span class="sub">Missing share and value range per signal.</span></h3>${info("P50 and P95 come from a bounded sample of numeric values; the range uses every value read.")}</div><div class="table-wrap"><table class="t"><thead><tr><th>Signal</th><th class="num">Rows</th><th class="num">Missing</th><th class="num">P50</th><th class="num">P95</th><th class="num">Range</th></tr></thead><tbody>${qualityRows || '<tr><td colspan="6" class="muted">No numeric signal columns</td></tr>'}</tbody></table></div></div>
    ${report.sections && Object.keys(report.sections).length ? `<div class="section-head"><h3>Export sections</h3></div><div class="section-pills">${Object.entries(report.sections).map(([name, count]) => `<span class="section-pill">${esc(name)} <b>${count}</b></span>`).join("")}</div>` : ""}
    <div class="card file-table-card"><div class="card-head"><h3>Files<span class="sub">${report.files_truncated ? "First 250 files." : "Per-file result."}</span></h3></div><div class="table-wrap"><table class="t file-table"><thead><tr><th>File</th><th>Type</th><th class="num">Rows</th><th>Status</th><th>Notes</th></tr></thead><tbody>${files || '<tr><td colspan="5" class="muted">No XLS or CSV files found</td></tr>'}</tbody></table></div></div>
    <div class="review-confirm"><div><b>Is this data usable?</b><p>Mark the review as done once you are satisfied with the source.</p></div><button class="primary-btn" id="mark-data-reviewed">${study.dataValidated ? "Data review recorded ✓" : "Mark data as reviewed"}</button></div></div>`;
}
function bindReportActions(root, report, study) {
  root.querySelector("#mark-data-reviewed")?.addEventListener("click", () => {
    setStudy(study.id, { dataValidated: true });
    study.dataValidated = true;
    document.querySelectorAll('a.study-tab[href$="/ingest"]').forEach((a) => {
      if (!a.querySelector(".tab-check")) a.insertAdjacentHTML("beforeend", '<span class="tab-check">✓</span>');
    });
    root.querySelector("#scan-result").innerHTML = reportHtml(report, study);
    bindReportActions(root, report, study);
  });
}

function reviewRecords(id) {
  try { return JSON.parse(localStorage.getItem(`setitec.reviews.${id}`) || "[]"); } catch { return []; }
}
function validation(body, fleet, study) {
  const records = reviewRecords(study.id);
  const preset = "study";
  body.innerHTML = `<div class="validation-grid"><form class="card validation-form" id="validation-form"><div class="card-head"><h3>Record a validation</h3></div>
      <label for="review-subject">Subject</label><select id="review-subject" class="sel"><option value="study">Whole study</option>${fleet.tools.map((t) => `<option value="${esc(t.tool_ref)}"${t.tool_ref === preset ? " selected" : ""}>${esc(t.tool_ref)} · ${esc(t.maker)} Ø${esc(t.diameter.toFixed(1))} mm</option>`).join("")}</select>
      <label>Conclusion</label><div class="decision-options"><label><input type="radio" name="decision" value="adequate" required><span><b>Performs well</b><small>Validated</small></span></label><label><input type="radio" name="decision" value="concerns"><span><b>Concerns</b><small>Needs attention</small></span></label><label><input type="radio" name="decision" value="inconclusive"><span><b>Inconclusive</b><small>Needs more data</small></span></label></div>
      <label for="reviewer-name">Reviewer <span class="muted">optional</span></label><input id="reviewer-name" placeholder="Name">
      <label for="review-notes">Rationale</label><textarea id="review-notes" rows="4" placeholder="Which cycles, trends or outliers informed this decision?"></textarea>
      <div class="form-foot"><span></span><button class="primary-btn" type="submit">Save validation</button></div></form></div>
    <div class="section-head review-history-head"><h2>History</h2><span>${records.length} record${records.length === 1 ? "" : "s"}</span></div>
    <div class="review-list">${records.length ? records.map((r) => reviewRow(r, true)).join("") : `<div class="review-empty compact"><b>No validation yet</b></div>`}</div>`;
  body.querySelectorAll("[data-delete-review]").forEach((btn) => confirmButton(btn, () => {
    const keep = reviewRecords(study.id).filter((r) => r.id !== btn.dataset.deleteReview);
    try { localStorage.setItem(`setitec.reviews.${study.id}`, JSON.stringify(keep)); } catch {}
    validation(body, fleet, study);
  }, "Confirm"));
  body.querySelector("#validation-form").addEventListener("submit", (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const decision = form.querySelector("input[name=decision]:checked")?.value;
    if (!decision) return;
    const subject = form.querySelector("#review-subject");
    const record = { id: `review-${Date.now()}`, subject: subject.value, subjectLabel: subject.selectedOptions[0].textContent,
      decision, reviewer: form.querySelector("#reviewer-name").value.trim(), notes: form.querySelector("#review-notes").value.trim(), date: new Date().toISOString() };
    try { localStorage.setItem(`setitec.reviews.${study.id}`, JSON.stringify([record, ...reviewRecords(study.id)])); } catch {}
    validation(body, fleet, study);
  });
}
function reviewRow(r, deletable = false) {
  const labels = { adequate: "Performs well", concerns: "Concerns", inconclusive: "Inconclusive" };
  return `<article class="review-row"><span class="review-symbol ${r.decision}">${r.decision === "adequate" ? "✓" : r.decision === "concerns" ? "!" : "…"}</span><div class="review-row-main"><div><b>${esc(labels[r.decision] || "Review")}</b><span class="review-subject">${esc(r.subjectLabel || r.subject)}</span></div>${r.notes ? `<p>${esc(r.notes)}</p>` : ""}</div><div class="review-meta">${r.reviewer ? `${esc(r.reviewer)}<br>` : ""}${esc(safeDate(r.date))}${deletable ? `<br><button class="link-btn danger" data-delete-review="${esc(r.id)}">Delete</button>` : ""}</div></article>`;
}
