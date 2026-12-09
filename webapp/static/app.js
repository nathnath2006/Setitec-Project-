// Router + shared state.
// Routes: #/signin · #/studies · #/settings · #/study/<id>[/<stage>] · #/study/<id>/individual/<tool>[/<file_id>]
//   stages (one scrolling page): overview · ingestion · cleaning · analysis · output · validation
import { get, purge, esc } from "./ui.js";
import { renderStudyHome, renderStudy, STAGES, scrollToStage } from "./study.js";
import { renderSettings } from "./settings.js";
import { renderSignIn, session } from "./signin.js";

const app = document.getElementById("app");
const stored = (() => { try { return JSON.parse(localStorage.getItem("setitec.state") || "{}"); } catch { return {}; } })();
const PERSIST = ["study", "tool", "cycle", "signal", "includeKo", "kpi", "heatMode", "groupBy", "groupKey", "groupCustom", "groupFeatures", "colorBy"];
export const state = {
  study: null, tool: null, cycle: null, signal: "torque", includeKo: true, kpi: "torque_mean", heatMode: "heatmap",
  groupBy: null, groupKey: null, groupCustom: null, groupFeatures: null, colorBy: "cluster",
  ...Object.fromEntries(PERSIST.filter((k) => stored[k] != null).map((k) => [k, stored[k]])),
  logFilter: "all", outlierFilter: "all",
};
function persist() {
  try { localStorage.setItem("setitec.state", JSON.stringify(Object.fromEntries(PERSIST.map((k) => [k, state[k]])))); } catch {}
}

// A page can register a partial refresh (e.g. only the Group block of the study page), so a control
// change does not rebuild the whole scrolling page.
let refresh = null;
export const setRefresh = (fn) => { refresh = fn; };
export function setState(patch, rerender = true) {
  Object.assign(state, patch);
  persist();
  if (rerender) (refresh ? refresh() : route());
}
export const go = (hash) => { location.hash = hash; };

// Smooth scrolling (Lenis), off when the user asks for reduced motion
const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
export const lenis = window.Lenis && !reduced
  ? new window.Lenis({ autoRaf: true, lerp: 0.12, allowNestedScroll: true,
    prevent: (node) => !!node.closest?.(".t-scroll, .table-wrap, .side-studies, .info-pop, .js-plotly-plot, .pv-wrap, .rp-lib, .col-menu") })
  : null;
export function scrollToY(y, immediate = false) {
  if (lenis) { lenis.resize(); lenis.scrollTo(y, { immediate, force: true }); }
  else window.scrollTo({ top: y, behavior: immediate || reduced ? "auto" : "smooth" });
}

// Links inside the current study
const sid = () => encodeURIComponent(state.study || "showcase-study");
const LEGACY = { ingest: "ingestion", validate: "validation", group: "analysis", individual: "analysis" };
export const tabHref = (stage) => `#/study/${sid()}/${LEGACY[stage] || stage}`;
export const toolHref = (ref) => `#/study/${sid()}/individual/${encodeURIComponent(ref)}`;
export const cycleHref = (ref, fileId) => `#/study/${sid()}/individual/${encodeURIComponent(ref)}/${fileId}`;

let token = 0;
let pendingHash = null;
let page = null; // what is on screen: { kind: "pipeline", study } | { kind: "other" }
async function route() {
  const my = ++token;
  const parts = location.hash.replace(/^#\/?/, "").split("/").map(decodeURIComponent);
  const view = parts[0] || "studies";
  // Every page sits behind the sign-in page; it remembers where you were going
  if (view !== "signin" && !session()) { pendingHash = location.hash || "#/studies"; return go("#/signin"); }
  if (view === "signin" && session()) return go("#/studies");
  document.body.classList.toggle("signin-mode", view === "signin");
  // Same study page, other stage: just scroll
  if (view === "study" && page?.kind === "pipeline" && page.study === (parts[1] || "showcase-study")) {
    const stage = LEGACY[parts[2]] && !(parts[2] === "individual" && parts[3]) ? LEGACY[parts[2]] : parts[2] || "overview";
    if (STAGES.includes(stage)) { scrollToStage(stage); return; }
  }
  app.classList.add("loading");
  try {
    if (view === "signin") {
      const fleet = await get("/api/fleet").catch(() => null);
      if (my !== token) return;
      purge(app);
      renderSignIn(app, fleet, pendingHash);
      page = { kind: "signin" };
      scrollToY(0, true);
      return;
    }
    const fleet = await get("/api/fleet");
    // legacy routes from the first version of the dashboard
    if (view === "fleet") return go(tabHref("analysis"));
    if (view === "tool") return go(toolHref(parts[1] || fleet.tools[0].tool_ref));
    if (view === "cycle" && parts[1]) { const C = await get(`/api/cycle/${+parts[1]}`); return go(cycleHref(C.tool_ref, C.file_id)); }
    if (view === "preferences") return go("#/settings");
    if (!["studies", "study", "settings"].includes(view)) return go("#/studies");

    const html = document.createElement("div");
    let after, kind = "other";
    refresh = null;
    if (view === "studies") renderStudyHome(html, fleet);
    else if (view === "settings") after = renderSettings(html, fleet);
    else {
      state.study = parts[1] || "showcase-study";
      const res = await renderStudy(html, fleet, state.study, parts[2] || "overview", parts[3], parts[4]);
      if (res === false) return; // redirected
      ({ after, kind } = res || {});
    }
    if (my !== token) return;
    purge(app);
    app.replaceChildren(...html.childNodes);
    page = { kind, study: state.study };
    if (kind !== "pipeline") scrollToY(0, true);
    after?.(app);
    persist();
  } catch (e) {
    console.error(e);
    page = null;
    app.innerHTML = `<div class="startup-error"><h1>The workbench could not load</h1><p>${esc(e.message)}</p><p>Check that the server is running and that <code>Data/Output Data</code> exists, then reload.</p><p><a href="#/studies">Back to studies</a></p></div>`;
  } finally { if (my === token) app.classList.remove("loading"); }
}

// Rebuild the page on screen (e.g. after a cleaning recipe changed the dataset)
export function reload() { page = null; route(); }

matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => { page = null; route(); });
window.addEventListener("hashchange", () => route());
route();
