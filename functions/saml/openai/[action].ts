import { getAuthContext, parseCookies } from "../../_shared/auth";
import { writeAuditLog } from "../../_shared/permissions";
import { ApiError } from "../../_shared/responses";
import { claimSamlRequest, requireSamlIdentity } from "../../_shared/samlAccess";
import { samlBase, samlCertificate, samlConfig, samlOrigin, samlUrls, type SamlConfig } from "../../_shared/samlConfig";
import { confirmSignIn, flowCookie, postToOpenAI, redirect, samlError, samlHeaders } from "../../_shared/samlPages";
import { parseSamlRequest } from "../../_shared/samlRequest";
import { createSamlResponse, samlMetadata } from "../../_shared/samlResponse";
import { randomId, sha256Hex, timingSafeEqualString } from "../../_shared/security";
import type { Env } from "../../_shared/types";

interface PendingRequest {
  request_id: string;
  relay_state: string | null;
}

// Only the public handle travels through login/OAuth redirects. The matching
// host-only cookie and exact SP configuration must survive the round trip.
function flowHash(config: SamlConfig, flow: string, secret: string) {
  return sha256Hex(JSON.stringify([flow, secret, config.spEntityId, config.acsUrl, config.emailAttribute, config.spCertificate]));
}

async function start(env: Env, request: Request, config: SamlConfig) {
  const { id, relayState, forceAuthn } = await parseSamlRequest(request, config);
  // A current User Center session is not proof of fresh authentication.
  if (forceAuthn) return samlError(400);
  const flow = randomId();
  const secret = randomId();
  const hash = await flowHash(config, flow, secret);
  const now = Date.now();
  const [, inserted] = await env.DB.batch([
    env.DB.prepare("DELETE FROM saml_requests WHERE expires_at <= ?").bind(now),
    env.DB.prepare(
      `INSERT INTO saml_requests (request_id, flow_hash, relay_state, expires_at)
       VALUES (?, ?, ?, ?) ON CONFLICT(request_id) DO NOTHING`,
    ).bind(id, hash, relayState, now + 600_000),
  ]);
  if (inserted.meta.changes !== 1) return samlError(409);
  // A top-level GET also restores Lax session cookies after cross-site POST.
  return redirect(`${samlOrigin}${samlBase}/continue?flow=${flow}`, secret);
}

async function resume(env: Env, request: Request, config: SamlConfig) {
  const url = new URL(request.url);
  const flow = url.searchParams.get("flow") ?? "";
  const secret = parseCookies(request).get(flowCookie) ?? "";
  if (!/^[A-Za-z0-9_-]{22}$/.test(flow) || !/^[A-Za-z0-9_-]{22}$/.test(secret)
      || url.search !== "?flow=" + flow) return samlError(400);
  const confirming = request.method === "POST";
  if (confirming && (request.headers.get("Origin") !== samlOrigin
      || request.headers.get("Content-Type")?.split(";")[0] !== "application/x-www-form-urlencoded"
      || Number(request.headers.get("Content-Length") ?? "Infinity") > 128)) return samlError(403);
  const hash = await flowHash(config, flow, secret);
  const pending = await env.DB.prepare(
    `SELECT request_id, relay_state FROM saml_requests
     WHERE flow_hash = ? AND consumed_at IS NULL AND expires_at > ?`,
  ).bind(hash, Date.now()).first<PendingRequest>();
  if (!pending) return samlError(410);

  const auth = await getAuthContext(env, request);
  if (!auth) {
    if (confirming) return samlError(401);
    const login = new URL("/login", samlOrigin);
    login.searchParams.set("returnTo", url.href);
    return redirect(login.href);
  }

  const audit = (action: string) => writeAuditLog({
    env, request, actorUserId: auth.user.id, action, resourceType: "openai_saml",
  });
  // Resolve again on POST in case the administrator revoked access after GET.
  const { email } = await requireSamlIdentity(env, auth.user).catch(async (error) => {
    if (error instanceof ApiError && error.status === 403) await audit("saml.openai.denied");
    throw error;
  });
  const token = await sha256Hex(JSON.stringify([hash, auth.tokenHash, email]));
  if (!confirming) return confirmSignIn(email, flow, token);
  if (!(await timingSafeEqualString(await request.text(), "confirm=" + token))) return samlError(403);

  const now = Date.now();
  const authTime = await claimSamlRequest(env.DB, auth, email, hash, now);
  const xml = await createSamlResponse(config, {
    id: pending.request_id, email, authTime,
  }, now);
  await audit("saml.openai.issued");
  return postToOpenAI(config, xml, pending.relay_state);
}

// Outside /api: SAML forms and responses must never inherit sibling-site CORS.
export const onRequest: PagesFunction<Env> = async ({ env, request, params }) => {
  try {
    const url = new URL(request.url);
    const action = params.action;
    if (env.SAML_OPENAI_ENABLED !== "true" || url.origin !== samlOrigin
        || url.pathname !== samlBase + "/" + action) return samlError(404);
    if (action === "metadata" && request.method === "GET") {
      const { certificate, spCertificate } = samlCertificate(env);
      const headers = samlHeaders();
      headers.set("Content-Type", "application/samlmetadata+xml; charset=utf-8");
      return new Response(samlMetadata({ ...samlUrls, certificate, spCertificate }), { headers });
    }
    if (!["GET", "POST"].includes(request.method)) return samlError(405);
    if (action === "sso") return await start(env, request, samlConfig(env));
    if (action === "continue") return await resume(env, request, samlConfig(env));
    return samlError(404);
  } catch (error) {
    if (error instanceof ApiError) return samlError(error.status);
    console.error("OpenAI SAML processing failed");
    return samlError(500);
  }
};
