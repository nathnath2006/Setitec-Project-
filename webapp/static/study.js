// Studies: the studies list and the study page (stages of the data pipeline, see below), plus the
// Ingestion and Validation stages. Cleaning and Output live in stages.js; Individual / Group analysis
// in tool.js, cycle.js and group.js.
import { get, post, clearCache, esc, fmt, pct, info, purge, confirmButton } from "./ui.js";
import { fleetTiles, matrixHtml } from "./fleet.js";
import { renderTool } from "./tool.js";
import { renderCycle } from "./cycle.js";
import { renderGroup } from "./group.js";
import { renderOutput, latestDecisions, decisionChip } from "./stages.js";
import { renderCleaning } from "./recipe.js";
import { state, go, toolHref, setRefresh, scrollToY, reload, lenis } from "./app.js";
import { activeServer, serverStatusHtml } from "./settings.js";
import { session, signOut } from "./signin.js";

// Sign out from the sidebar (delegated: the sidebar is re-rendered with every page)
document.addEventListener("click", (e) => { if (e.target.closest?.("[data-signout]")) signOut(); });

const STORE = "setitec.studies";
const DEFAULT_ID = "showcase-study";
const lastReports = new Map();
const runMessages = new Map(); // "recipe applied" note shown once after a run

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
  const me = session();
  const list = studies().slice(0, 8).map((s) => `<a class="side-study ${study?.id === s.id ? "active" : ""}" href="#/study/${encodeURIComponent(s.id)}/overview" title="${esc(s.name)}"><span class="study-dot"></span><span>${esc(s.name)}</span></a>`).join("");
  return `<aside class="side-nav">
    <a class="brand" href="#/studies"><b>SETITEC</b><span>Performance workbench</span></a>
    <a class="side-link ${active === "studies" ? "active" : ""}" href="#/studies"><span class="side-icon">▦</span>Studies</a>
    <div class="side-studies">${list}</div>
    <div class="side-spacer"></div>
    <a class="side-link ${active === "settings" ? "active" : ""}" href="#/settings"><span class="side-icon">⚙</span>Settings</a>
    <div class="side-user"><span class="avatar">${esc((me?.name || "?")[0])}</span><span><b>${esc(me?.name || "Guest")}</b><small>${serverStatusHtml(activeServer(), true)}</small></span>
      <button class="sign-out" data-signout title="Sign out ${esc(me?.email || "")}" aria-label="Sign out"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="m16 17 5-5-5-5"/><path d="M21 12H9"/></svg></button></div>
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

// ---------------------------------------------------------------------------------------------
// The study page: one scrolling page that follows the data pipeline.
//   step bar (sticky, fills as you scroll) · Overview (condenses into the bar) · 01 Ingestion ·
//   02 Cleaning · 03 Analysis · 04 Output · 05 Validation. Tool and cycle analyses open as their own page.
export const STAGES = ["overview", "ingestion", "cleaning", "analysis", "output", "validation"];
const STAGE_META = {
  ingestion: ["01", "Ingestion", "Bring the raw Setitec exports in and check that they are readable."],
  cleaning: ["02", "Cleaning", "What the preparation keeps, drops or splits before any analysis."],
  analysis: ["03", "Analysis", "Each tool on its own, then tools compared inside a group."],
  output: ["04", "Output", "The results: key findings, ranking per diameter and scorecard."],
  validation: ["05", "Validation", "Your decision for each tool, with its rationale."],
};
const LEGACY_STAGE = { ingest: "ingestion", validate: "validation", group: "analysis", individual: "analysis" };
let ctx = null; // the study page on screen

const kpiLine = (fleet) => `${fleet.tools.length} tools · ${fmt(fleet.totals.n, 0)} cycles · ${pct(fleet.totals.n_ok / fleet.totals.n, 1)} OK`;

function stepbarHtml(fleet, study, active = null) {
  const sid = encodeURIComponent(study.id);
  const order = STAGES.slice(1);
  const ai = order.indexOf(active);
  return `<div class="stepbar${active ? " condensed" : ""}" id="stepbar"${active ? ' data-deep="1"' : ""}>
    <div class="stepbar-row">
      <a class="stepbar-study" href="#/study/${sid}/overview" title="Back to the overview"><b>${esc(study.name)}</b><span>${kpiLine(fleet)}</span></a>
      <ol class="steps">${order.map((s, i) => `<li><a class="step${s === active ? " active" : ""}${ai > i ? " done" : ""}" data-stage="${s}" href="#/study/${sid}/${s}">
        <span class="step-num">${STAGE_META[s][0]}</span><span class="step-label">${STAGE_META[s][1]}</span></a></li>`).join("")}</ol>
    </div>
    <div class="stepbar-track"><i id="stepbar-fill"${active ? ` style="transform:scaleX(${(ai + 0.5) / order.length})"` : ""}></i></div>
  </div>`;
}

function statusCards(fleet, study, C, records) {
  const sid = encodeURIComponent(study.id);
  const decided = latestDecisions(records);
  const nDecided = fleet.tools.filter((t) => decided.has(t.tool_ref)).length;
  const cards = {
    ingestion: [study.dataValidated ? "Reviewed ✓" : "To review", `${fmt(C.totals.files, 0)} files loaded`, study.dataValidated],
    cleaning: [`${fmt(C.totals.usable, 0)} usable`, [C.recipe_key === C.default_key ? "default recipe" : `${C.recipe.filter((s) => s.enabled).length} steps`,
      C.totals.removed ? `${C.totals.removed} removed` : "", C.totals.imputed ? `${C.totals.imputed} imputed` : "", C.totals.clipped ? `${C.totals.clipped} clipped` : ""].filter(Boolean).join(" · "), true],
    analysis: [`${fleet.tools.length} tools`, "individual and group analysis", true],
    output: ["Report ready", "findings · ranking · scorecard", true],
    validation: [`${nDecided} / ${fleet.tools.length} decided`, decided.has("study") ? "study conclusion recorded" : "no study conclusion yet", nDecided === fleet.tools.length],
  };
  return STAGES.slice(1).map((s) => `<a class="status-card${cards[s][2] ? " ok" : ""}" href="#/study/${sid}/${s}">
    <span class="status-kicker">${STAGE_META[s][0]} ${STAGE_META[s][1]}</span><b>${esc(cards[s][0])}</b><span class="muted">${esc(cards[s][1])}</span></a>`).join("");
}

function stageHtml(stage, inner = "") {
  const [num, title, text] = STAGE_META[stage];
  return `<section class="stage" id="stage-${stage}" data-stage="${stage}">
    <header class="stage-head reveal"><span class="stage-num">${num}</span><div><h2 class="stage-title">${title}</h2><p>${text}</p></div></header>
    <div class="stage-body" id="body-${stage}">${inner}</div></section>`;
}

function pipelineHtml(fleet, study, C) {
  const records = reviewRecords(study.id);
  const start = new Date(fleet.totals.start), end = new Date(fleet.totals.end);
  return `<div class="pipeline">
    ${stepbarHtml(fleet, study)}
    <section class="hero" id="stage-overview" data-stage="overview"><div class="hero-inner">
      <div class="hero-kicker">Study overview</div>
      <div class="study-heading"><h1 id="study-name">${esc(study.name)}</h1><button class="link-btn" id="rename-study">Rename</button></div>
      <p class="hero-sub">${esc(study.source)} · tested ${esc(safeDate(start.toISOString()))} → ${esc(safeDate(end.toISOString()))}</p>
      ${fleetTiles(fleet)}
      <div class="status-cards" id="status-cards">${statusCards(fleet, study, C, records)}</div>
    </div></section>
    ${stageHtml("ingestion")}
    ${stageHtml("cleaning")}
    ${stageHtml("analysis", `
      <div class="sub-block reveal"><div class="section-head"><h2>Individual analysis</h2><p>Click a tool to open its full analysis: wear, depth signature, failures and every cycle.</p>
        ${info("Bar = share of OK and KO cycles. Trace = specific energy over the tool's life (thin: each cycle, bold: 9-cycle median). Drift = change in specific energy between the first and last 10 % of OK cycles, on the tool's final drilling program. ⚑ = the program changed during the test.")}</div>
        ${matrixHtml(fleet)}</div>
      <div class="sub-block" id="group-block"><div class="sub-kicker">Group analysis</div><div id="group-slot"><div class="review-empty compact"><b>Loading the group analysis…</b></div></div></div>`)}
    ${stageHtml("output")}
    ${stageHtml("validation")}
  </div>`;
}

// Returns { kind, after } or false when it redirected.
export async function renderStudy(root, fleet, id, stage = "overview", a, b) {
  const study = studyById(id);
  if (!study) {
    root.innerHTML = frame(null, null, notFound("Study not found", "It may have been deleted, or the link is from another browser.", "#/studies", "All studies"));
    return null;
  }
  const sid = encodeURIComponent(study.id);
  // Each study has its own cleaning recipe: make sure the server serves the data it produces
  const wanted = study.recipeKey || fleet.default_key;
  if (wanted !== fleet.recipe_key) {
    await post("/api/recipe/run", { recipe: study.recipe || null });
    clearCache();
    fleet = await get("/api/fleet");
  }
  if (stage === "individual" && a) return deepDive(root, fleet, study, a, b);
  const target = LEGACY_STAGE[stage] || stage;
  if (!STAGES.includes(target)) { go(`#/study/${sid}/overview`); return false; }
  const C = await get("/api/cleaning");
  root.innerHTML = frame("study", study, pipelineHtml(fleet, study, C));
  return { kind: "pipeline", after: (app) => mountPipeline(app, fleet, study, C, target) };
}

function mountPipeline(app, fleet, study, C, target) {
  const sid = encodeURIComponent(study.id);
  ctx = { study, fleet, C, sid, groupLoaded: false, groupLoading: null, active: null };
  bindRename(app, study);
  ingestion(app.querySelector("#body-ingestion"), study);
  renderCleaning(app.querySelector("#body-cleaning"), C, fleet, {
    draft: study.draft || null,
    message: (() => { const m = runMessages.get(study.id); runMessages.delete(study.id); return m; })(),
    saveDraft: (r) => setStudy(study.id, { draft: r }),
    run: async (r) => {
      const res = await post("/api/recipe/run", { recipe: r });
      const isDefault = res.recipe_key === fleet.default_key;
      setStudy(study.id, { recipe: isDefault ? null : r, recipeKey: isDefault ? null : res.recipe_key, draft: null });
      runMessages.set(study.id, res.unchanged ? "Already applied." : `Applied to the full dataset in ${fmt(res.seconds, 1)} s. Every stage below now uses it.`);
      clearCache();
      history.replaceState(null, "", `#/study/${sid}/cleaning`);
      reload();
    },
  });
  const refreshResults = () => {
    const records = reviewRecords(study.id);
    renderOutput(app.querySelector("#body-output"), fleet, study, records);
    app.querySelector("#status-cards").innerHTML = statusCards(fleet, study, C, records);
    revealAll(app.querySelector("#body-output"));
  };
  ctx.refreshResults = refreshResults;
  refreshResults();
  validation(app.querySelector("#body-validation"), fleet, study);

  // Group block: rendered when it comes near the screen, and re-rendered alone on control changes
  const slot = app.querySelector("#group-slot");
  const loadGroup = async () => {
    const my = (ctx.groupToken = (ctx.groupToken || 0) + 1);
    const tmp = document.createElement("div");
    try {
      const draw = await renderGroup(tmp, fleet);
      if (my !== ctx.groupToken || !slot.isConnected) return;
      purge(slot);
      slot.replaceChildren(...tmp.childNodes);
      draw?.(slot);
    } catch (e) {
      slot.innerHTML = notFound("The group analysis could not run", e.message, "#/settings", "Check the analysis settings");
    }
    ctx.groupLoaded = true;
  };
  ctx.loadGroup = () => (ctx.groupLoading ||= loadGroup());
  setRefresh(loadGroup);
  new IntersectionObserver((entries, obs) => {
    if (entries.some((e) => e.isIntersecting)) { obs.disconnect(); ctx.loadGroup(); }
  }, { rootMargin: "900px 0px" }).observe(app.querySelector("#group-block"));

  observeReveal(app);
  bindScroll();
  ctx.active = null;
  onScroll();
  if (target === "overview") scrollToY(0, true);
  else scrollToStage(target, true);
}

// Fade-and-rise of blocks as they enter the screen
let revealObs = null;
function observeReveal(root) {
  revealObs?.disconnect();
  revealObs = new IntersectionObserver((entries) => entries.forEach((e) => {
    if (e.isIntersecting) { e.target.classList.add("in"); revealObs.unobserve(e.target); }
  }), { rootMargin: "0px 0px -8% 0px" });
  root.querySelectorAll(".reveal:not(.in)").forEach((el) => revealObs.observe(el));
}
const revealAll = (root) => root?.querySelectorAll(".reveal").forEach((el) => el.classList.add("in"));

export async function scrollToStage(stage, immediate = false) {
  const el = document.getElementById(`stage-${stage}`);
  if (!el) return;
  // the group block grows when it loads: load it first when the target is below it
  if (ctx && !ctx.groupLoaded && STAGES.indexOf(stage) > STAGES.indexOf("analysis")) {
    if (immediate) revealAll(document.querySelector(".pipeline"));
    await ctx.loadGroup();
  }
  const bar = document.getElementById("stepbar");
  const y = stage === "overview" ? 0 : el.getBoundingClientRect().top + window.scrollY - (bar?.offsetHeight || 0) + 1;
  scrollToY(Math.max(0, y), immediate);
}

// Scroll spy: progress fill, active step, condensed overview, URL kept in sync without re-rendering
// Scroll-linked effects (progress fill, hero fade, condensed bar, active step). They run in the same
// frame as Lenis moves the page (lenis.on("scroll")), otherwise they trail one frame behind and the
// hero and the bar jitter. All layout reads come first, then the writes, so the browser lays out once.
let urlTimer = null;
function onScroll() {
  const bar = document.getElementById("stepbar");
  if (!bar || bar.dataset.deep || !ctx) return;
  // reads
  const barH = bar.offsetHeight, y = window.scrollY;
  const max = document.documentElement.scrollHeight - innerHeight;
  const hero = document.getElementById("stage-overview");
  const hr = hero.getBoundingClientRect();
  let active = "overview";
  for (const s of STAGES.slice(1)) {
    const el = document.getElementById(`stage-${s}`);
    if (el && el.getBoundingClientRect().top - barH - innerHeight * 0.3 <= 0) active = s;
  }
  if (max - y < 4) active = "validation";
  // writes
  document.getElementById("stepbar-fill").style.transform = `scaleX(${max > 0 ? Math.min(1, y / max).toFixed(4) : 0})`;
  const hp = Math.min(1, Math.max(0, (barH - hr.top) / Math.max(1, hr.height)));
  hero.style.setProperty("--hp", hp.toFixed(3));
  const condensed = hr.bottom < barH + 40;
  if (bar.classList.contains("condensed") !== condensed) bar.classList.toggle("condensed", condensed);
  if (active === ctx.active) return;
  ctx.active = active;
  const order = STAGES.slice(1), ai = order.indexOf(active);
  bar.querySelectorAll(".step").forEach((a, i) => { a.classList.toggle("active", i === ai); a.classList.toggle("done", ai > i); });
  // the address follows the stage, but only once the scroll settles (replaceState mid-scroll stutters in Safari)
  const sid = ctx.sid;
  clearTimeout(urlTimer);
  urlTimer = setTimeout(() => { if (ctx?.sid === sid && ctx.active === active) history.replaceState(null, "", `#/study/${sid}/${active}`); }, 180);
}
let scrollBound = false;
function bindScroll() { // called at mount time, once app.js (which owns Lenis) has finished loading
  if (scrollBound) return;
  scrollBound = true;
  if (lenis) lenis.on("scroll", onScroll);
  else {
    let queued = false;
    addEventListener("scroll", () => { if (!queued) { queued = true; requestAnimationFrame(() => { queued = false; onScroll(); }); } }, { passive: true });
  }
  addEventListener("resize", () => { if (ctx) { ctx.active = null; onScroll(); } });
}

// Tool and cycle analyses: their own page, under the same step bar (Analysis active)
async function deepDive(root, fleet, study, ref, fileId) {
  const sid = encodeURIComponent(study.id);
  ctx = null;
  let crumbs = `<a href="#/study/${sid}/analysis">Analysis</a><span>›</span>`;
  if (fileId != null) {
    if (!/^\d+$/.test(fileId)) { go(toolHref(ref)); return false; }
    const C = await get(`/api/cycle/${+fileId}`).catch(() => null);
    crumbs += `<a href="${toolHref(C?.tool_ref || ref)}" class="mono">${esc(C?.tool_ref || ref)}</a><span>›</span><b>Cycle ${C ? C.hole_idx : esc(fileId)}</b>`;
  } else crumbs += `<b class="mono">${esc(ref)}</b>`;
  root.innerHTML = frame("study", study, `<div class="pipeline deep">${stepbarHtml(fleet, study, "analysis")}
    <nav class="deep-crumbs" aria-label="Breadcrumb">${crumbs}</nav><div id="deep-body"></div></div>`);
  const body = root.querySelector("#deep-body");
  let after = null;
  try {
    if (!fleet.tools.some((t) => t.tool_ref === ref)) {
      body.innerHTML = notFound(`Tool ${ref} not found`, "This dataset has no tool with that reference.", `#/study/${sid}/analysis`, "Back to analysis");
    } else if (fileId != null) {
      state.tool = ref; state.cycle = +fileId;
      after = await renderCycle(body, fleet, +fileId, ref);
      if (after === false) return false;
    } else {
      state.tool = ref;
      after = await renderTool(body, fleet, ref);
    }
  } catch (e) {
    if (e.status !== 404) throw e;
    body.innerHTML = notFound("Not found", fileId != null ? `No cycle with id ${fileId} in this dataset.` : e.message, toolHref(ref), `Back to ${ref}`);
  }
  return { kind: "other", after };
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
    ctx?.refreshResults?.();
    root.querySelector("#scan-result").innerHTML = reportHtml(report, study);
    bindReportActions(root, report, study);
  });
}

function reviewRecords(id) {
  try { return JSON.parse(localStorage.getItem(`setitec.reviews.${id}`) || "[]"); } catch { return []; }
}
function validation(body, fleet, study) {
  const records = reviewRecords(study.id);
  const preset = body.dataset.subject || "study";
  const latest = latestDecisions(records);
  const done = fleet.tools.filter((t) => latest.has(t.tool_ref)).length;
  body.innerHTML = `<div class="section-head reveal in"><h2>Decision per tool</h2><p>${done} of ${fleet.tools.length} tools decided. Click a tool to record its decision.</p></div>
    <div class="decision-grid">${[{ tool_ref: "study", label: "Whole study" }, ...fleet.tools].map((t) => `<button class="decision-card${t.tool_ref === preset ? " selected" : ""}" data-subject="${esc(t.tool_ref)}">
      <span>${t.label ? `<b>${esc(t.label)}</b>` : `<b class="mono">${esc(t.tool_ref)}</b><span class="muted">${esc(t.maker)} Ø${t.diameter.toFixed(1)}</span>`}</span>${decisionChip(latest.get(t.tool_ref))}</button>`).join("")}</div>
    <div class="validation-grid"><form class="card validation-form" id="validation-form"><div class="card-head"><h3>Record a validation</h3></div>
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
    ctx?.refreshResults?.();
  }, "Confirm"));
  body.querySelectorAll(".decision-card").forEach((card) => card.addEventListener("click", () => {
    body.dataset.subject = card.dataset.subject;
    body.querySelectorAll(".decision-card").forEach((c) => c.classList.toggle("selected", c === card));
    body.querySelector("#review-subject").value = card.dataset.subject;
    body.querySelector("input[name=decision]").focus({ preventScroll: true });
  }));
  body.querySelector("#review-subject").addEventListener("change", (e) => {
    body.dataset.subject = e.target.value;
    body.querySelectorAll(".decision-card").forEach((c) => c.classList.toggle("selected", c.dataset.subject === e.target.value));
  });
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
    ctx?.refreshResults?.();
  });
}
function reviewRow(r, deletable = false) {
  const labels = { adequate: "Performs well", concerns: "Concerns", inconclusive: "Inconclusive" };
  return `<article class="review-row"><span class="review-symbol ${r.decision}">${r.decision === "adequate" ? "✓" : r.decision === "concerns" ? "!" : "…"}</span><div class="review-row-main"><div><b>${esc(labels[r.decision] || "Review")}</b><span class="review-subject">${esc(r.subjectLabel || r.subject)}</span></div>${r.notes ? `<p>${esc(r.notes)}</p>` : ""}</div><div class="review-meta">${r.reviewer ? `${esc(r.reviewer)}<br>` : ""}${esc(safeDate(r.date))}${deletable ? `<br><button class="link-btn danger" data-delete-review="${esc(r.id)}">Delete</button>` : ""}</div></article>`;
}
