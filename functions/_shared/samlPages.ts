import { Buffer } from "node:buffer";
import { samlBase, samlOrigin, type SamlConfig } from "./samlConfig";
import { escapeMarkup as escape } from "./samlResponse";
import { randomId } from "./security";

export const flowCookie = "__Host-cv-openai-flow";

export function samlHeaders() {
  return new Headers({
    "Cache-Control": "private, no-store",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Content-Security-Policy": "default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
  });
}

export function redirect(location: string, flowSecret?: string) {
  const headers = samlHeaders();
  headers.set("Location", location);
  if (flowSecret) headers.set("Set-Cookie", cookie(flowSecret));
  return new Response(null, { status: 303, headers });
}

function cookie(value: string) {
  return `${flowCookie}=${value}; Max-Age=${value ? 600 : 0}; Path=/; Secure; HttpOnly; SameSite=Lax`;
}

function page(heading: string, content: string, options: { status?: number; destination?: string } = {}) {
  const nonce = randomId();
  const headers = samlHeaders();
  const destination = options.destination;
  const formOrigin = destination ? new URL(destination).origin : samlOrigin;
  // Chromium checks form-action again on the ACS redirect to ChatGPT.
  // The form itself always posts to the configured ACS, never to RelayState.
  const formTargets = formOrigin === "https://auth.openai.com"
    ? formOrigin + " https://chatgpt.com"
    : formOrigin;
  // no-referrer makes a cross-site form POST send Origin: null. Share only
  // the HTTPS origin, never the confirmation URL or its flow handle.
  headers.set("Referrer-Policy", destination ? "strict-origin" : "same-origin");
  headers.set("Content-Type", "text/html; charset=utf-8");
  headers.set("Content-Security-Policy",
    `default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action ${formTargets}; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'`);
  if (destination) headers.set("Set-Cookie", cookie(""));
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(heading)} · ChemVault</title>
<style nonce="${nonce}">
*{box-sizing:border-box}body{margin:0;background:#f5f7fb;color:#14233d;font:15px/1.55 system-ui,sans-serif;display:grid;min-height:100svh;place-items:center;padding:16px}
main{max-width:28rem;width:100%;padding:clamp(22px,6vw,36px);background:white;border:1px solid #d3dcea;border-radius:10px;box-shadow:0 12px 40px #1c376609}
header{display:flex;align-items:center;gap:8px;font-weight:650}header span{font-size:14px;border-left:1px solid #ccd5e4;padding-left:12px;margin-left:4px;font-weight:500}
h1{font-size:26px;line-height:1.2;letter-spacing:-.025em;margin:26px 0 12px}
p{color:#475976;overflow-wrap:anywhere}strong{color:#14233d}button{font:inherit;font-weight:600;cursor:pointer;background:#244bc4;color:white;width:100%;padding:10px;border:0;border-radius:5px;margin:10px 0 14px}
button:hover{background:#193b9f}a{color:#244bc4}button:focus-visible,a:focus-visible{outline:3px solid #7598ff;outline-offset:3px}
</style></head><body><main><header>
<svg width="22" height="24" viewBox="0 0 88 96" aria-hidden="true" fill="#244bc4"><path d="M41 1 82 24 71 30 41 13 11 30v36l30 17 30-17 11 6-41 23L0 72V24Z"/><path d="m71 40 11-6v28l-11-6Z"/></svg>
ChemVault<span>User Center</span></header>
<h1>${escape(heading)}</h1>${content}</main>
${destination ? `<script nonce="${nonce}">
const form = document.getElementById("openai-return");
const button = form.querySelector("button");
form.addEventListener("submit", event => {
  if (button.disabled) {
    event.preventDefault();
    return;
  }
  button.disabled = true;
  button.textContent = "Returning to OpenAI…";
  document.getElementById("return-status").textContent =
    "If you stay on this page, start a new sign-in from OpenAI.";
});
form.requestSubmit();
</script>` : ""}
</body></html>`, { headers, status: options.status ?? 200 });
}

export function confirmSignIn(email: string, flow: string, token: string) {
  return page("Sign in to OpenAI", `<p>Continue to your workspace with <strong>${escape(email)}</strong>.</p>
<p>ChemVault will share this email address with OpenAI. Only continue if you started this sign-in.</p>
<form method="post" action="${samlBase}/continue?flow=${flow}">
<input type="hidden" name="confirm" value="${token}">
<button type="submit">Continue to OpenAI</button></form><a href="/dashboard">Cancel</a>`);
}

export function postToOpenAI(config: SamlConfig, xml: string, relay: string | null) {
  const payload = Buffer.from(xml, "utf8").toString("base64");
  return page("Returning to OpenAI", `<p id="return-status" role="status">Select Continue to return to OpenAI.</p>
<form id="openai-return" method="post" action="${escape(config.acsUrl)}">
<input type="hidden" name="SAMLResponse" value="${payload}">
${relay === null ? "" : `<input type="hidden" name="RelayState" value="${escape(relay)}">`}
<button type="submit">Continue</button></form>`, { destination: config.acsUrl });
}

export function samlError(status: number) {
  const message = status === 403
    ? "Check your verified ChemVault mailbox and ask an administrator to confirm your OpenAI access."
    : status >= 500 ? "OpenAI sign-in is unavailable. Contact your ChemVault administrator."
    : "Start a new sign-in from OpenAI. If this continues, ask your administrator to check the SSO connection.";
  const verify = status === 403 ? '<p><a href="/onboarding/mail?verify=1">Verify your ChemVault mailbox</a></p>' : "";
  return page("Unable to sign in", `<p>${message}</p>${verify}<a href="/dashboard">Return to ChemVault</a>`, { status });
}
