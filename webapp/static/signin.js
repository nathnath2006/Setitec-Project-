// Sign-in landing page (#/signin). Front-end only: the demo account is pre-filled and the session
// lives in the browser (localStorage when "Keep me signed in" is ticked, sessionStorage otherwise).
import { esc, fmt } from "./ui.js";

const KEY = "setitec.session";
export const DEMO_ACCOUNT = { email: "admin@setitec.com", password: "setitec-admin", name: "Setitec Admin" };

export function session() {
  try { return JSON.parse(localStorage.getItem(KEY) || sessionStorage.getItem(KEY) || "null"); } catch { return null; }
}
export function signOut() {
  try { localStorage.removeItem(KEY); sessionStorage.removeItem(KEY); } catch {}
  location.hash = "#/signin";
}
function signIn(email, remember, method) {
  const local = email.split("@")[0].replace(/[._-]+/g, " ").trim();
  const name = email === DEMO_ACCOUNT.email ? DEMO_ACCOUNT.name : local.replace(/\b\w/g, (c) => c.toUpperCase()) || "User";
  const s = JSON.stringify({ email, name, method, since: new Date().toISOString() });
  try { (remember ? localStorage : sessionStorage).setItem(KEY, s); } catch {}
}

const EYE = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.06 12.35a1 1 0 0 1 0-.7 10.75 10.75 0 0 1 19.88 0 1 1 0 0 1 0 .7 10.75 10.75 0 0 1-19.88 0"/><circle cx="12" cy="12" r="3"/></svg>';
const EYE_OFF = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c4.84 0 8.4 3.14 9.94 6.65a1 1 0 0 1 0 .7 10.75 10.75 0 0 1-1.44 2.49"/><path d="M14.08 14.16a3 3 0 0 1-4.24-4.24"/><path d="M17.48 17.5A10.75 10.75 0 0 1 2.06 12.35a1 1 0 0 1 0-.7 10.75 10.75 0 0 1 4.45-5.14"/><path d="m2 2 20 20"/></svg>';
const GOOGLE = `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 48 48" aria-hidden="true">
  <path fill="#FFC107" d="M43.611 20.083H42V20H24v8h11.303c-1.649 4.657-6.08 8-11.303 8-6.627 0-12-5.373-12-12s5.373-12 12-12c3.059 0 5.842 1.154 7.961 3.039l5.657-5.657C34.046 6.053 29.268 4 24 4 12.955 4 4 12.955 4 24s8.955 20 20 20 20-8.955 20-20c0-2.641-.21-5.236-.611-7.743z"/>
  <path fill="#FF3D00" d="M6.306 14.691l6.571 4.819C14.655 15.108 18.961 12 24 12c3.059 0 5.842 1.154 7.961 3.039l5.657-5.657C34.046 6.053 29.268 4 24 4 16.318 4 9.656 8.337 6.306 14.691z"/>
  <path fill="#4CAF50" d="M24 44c5.166 0 9.86-1.977 13.409-5.192l-6.19-5.238C29.211 35.091 26.715 36 24 36c-5.202 0-9.619-3.317-11.283-7.946l-6.522 5.025C9.505 39.556 16.227 44 24 44z"/>
  <path fill="#1976D2" d="M43.611 20.083H42V20H24v8h11.303c-.792 2.237-2.231 4.166-4.087 5.571l6.19 5.238C42.022 35.026 44 30.038 44 24c0-2.641-.21-5.236-.611-7.743z"/></svg>`;
const MARK = '<svg viewBox="0 0 16 16" width="18" height="18" aria-hidden="true"><rect x="6" y="1" width="4" height="14" rx="1" fill="currentColor"/><rect x="2" y="6" width="12" height="1.6" rx=".8" fill="var(--accent)"/></svg>';

// What the workbench does, shown over the photo (where the original component shows testimonials)
function highlights(fleet) {
  const n = fleet ? fmt(fleet.totals.n, 0) : "730";
  const t = fleet ? fleet.tools.length : 10;
  return [
    { icon: "01→05", title: "One pipeline per study", sub: "ingestion → validation", text: "From the raw Setitec exports to a signed-off decision for every tool." },
    { icon: "Hz", title: `${n} drilling cycles`, sub: `${t} tools · 3 makers · 4 diameters`, text: "Torque, thrust and power read at 100 samples per second." },
    { icon: "⚑", title: "Program-aware wear", sub: "drift on the final program", text: "Set-point changes are detected so drift compares like with like." },
  ];
}

export function renderSignIn(root, fleet, next) {
  const cards = highlights(fleet);
  root.innerHTML = `<div class="signin">
    <section class="signin-form-col">
      <div class="signin-form-wrap">
        <a class="signin-brand sa d1" href="#/signin">${MARK}<b>SETITEC</b><span>Performance workbench</span></a>
        <h1 class="sa d1"><span>Welcome back</span></h1>
        <p class="signin-desc sa d2">Sign in to review drilling-tool qualification studies, from raw recordings to the final decision.</p>
        <form class="signin-form" id="signin-form" novalidate>
          <div class="sa d3"><label for="si-email">Email address</label>
            <div class="glass-input"><input id="si-email" name="email" type="email" autocomplete="username" value="${esc(DEMO_ACCOUNT.email)}" placeholder="Enter your email address" required></div></div>
          <div class="sa d4"><label for="si-password">Password</label>
            <div class="glass-input has-btn"><input id="si-password" name="password" type="password" autocomplete="current-password" value="${esc(DEMO_ACCOUNT.password)}" placeholder="Enter your password" required>
              <button type="button" class="eye-btn" id="si-eye" aria-label="Show password">${EYE}</button></div></div>
          <div class="signin-row sa d5">
            <label class="check"><input type="checkbox" name="remember" checked><span>Keep me signed in</span></label>
            <a href="#" id="si-reset">Reset password</a></div>
          <p class="signin-note" id="si-note" role="status"></p>
          <button class="signin-submit sa d6" type="submit">Sign in</button>
        </form>
        <div class="signin-divider sa d7"><span>Or continue with</span></div>
        <button class="signin-google sa d8" id="si-google" type="button">${GOOGLE}Continue with Google</button>
        <p class="signin-foot sa d9">New to the workbench? <a href="#" id="si-create">Create account</a></p>
      </div>
    </section>
    <section class="signin-hero-col" aria-hidden="true">
      <div class="signin-hero sr"><span class="signin-credit">Photo · Unsplash</span></div>
      <div class="signin-cards">${cards.map((c, i) => `
        <div class="signin-card st d${10 + i * 2}${i === 1 ? " xl" : i === 2 ? " xxl" : ""}">
          <span class="signin-card-icon">${esc(c.icon)}</span>
          <div><p class="t">${esc(c.title)}</p><p class="s">${esc(c.sub)}</p><p class="x">${esc(c.text)}</p></div>
        </div>`).join("")}</div>
    </section>
  </div>`;

  const form = root.querySelector("#signin-form");
  const note = root.querySelector("#si-note");
  const say = (msg, bad = false) => { note.textContent = msg; note.classList.toggle("bad", bad); };
  const target = next && !next.startsWith("#/signin") ? next : "#/studies";

  root.querySelector("#si-eye").addEventListener("click", (e) => {
    const pw = form.querySelector("#si-password");
    const show = pw.type === "password";
    pw.type = show ? "text" : "password";
    e.currentTarget.innerHTML = show ? EYE_OFF : EYE;
    e.currentTarget.setAttribute("aria-label", show ? "Hide password" : "Show password");
  });
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    const email = String(data.get("email") || "").trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return say("Enter a valid email address.", true);
    if (!String(data.get("password") || "")) return say("Enter your password.", true);
    if (!email.endsWith("@setitec.com")) return say("Use your @setitec.com account.", true);
    signIn(email, data.get("remember") === "on", "password");
    location.hash = target;
  });
  root.querySelector("#si-google").addEventListener("click", () => {
    signIn(DEMO_ACCOUNT.email, form.querySelector("[name=remember]").checked, "google");
    location.hash = target;
  });
  root.querySelector("#si-reset").addEventListener("click", (e) => { e.preventDefault(); say("Passwords are managed by your Setitec administrator."); });
  root.querySelector("#si-create").addEventListener("click", (e) => { e.preventDefault(); say("Accounts are created by your Setitec administrator."); });
}
