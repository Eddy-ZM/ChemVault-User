import { ApiError } from "./responses";
import type { Env, UserRow } from "./types";
export { uomMailSystemFullAccessPermission, uomMailSystemPermission } from "./uomMailAccess";

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const labHandoffLifetimeSeconds = 5 * 60;
const uomMailSystemHandoffLifetimeSeconds = 8 * 60 * 60;
const qtmHandoffLifetimeSeconds = 120;
const qtmCallbackPrefix = "https://qtm.ziwenmu.com/auth/callback?state=";

export const uomMailSystemAudience = "uom-su-mail-system" as const;
export const qtmAudience = "chemvault-qtm" as const;
export type UserSystemHandoffAudience = "chemvault-lab" | typeof uomMailSystemAudience | typeof qtmAudience;

function isQtmState(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value);
}

// An exact raw match prevents URL normalization from accepting userinfo, ports,
// alternative paths or additional callback parameters. No host-wide redirects.
export function qtmHandoffState(returnTo: string): string | undefined {
  if (!returnTo.startsWith(qtmCallbackPrefix)) return;
  const state = returnTo.slice(qtmCallbackPrefix.length);
  return isQtmState(state) ? state : undefined;
}

export interface UserSystemHandoffPayload {
  sub: string;
  aud: UserSystemHandoffAudience;
  typ: "chemvault-user-handoff";
  iat: number;
  exp: number;
  state?: string;
  sessionTag?: string;
}

export async function createUserSystemHandoffToken(
  env: Env,
  user: UserRow,
  audience: UserSystemHandoffAudience = "chemvault-lab",
  state?: string,
  sessionId?: string,
) {
  assertSupportedHandoffAudience(audience);
  if (audience === qtmAudience && (!isQtmState(state) || !sessionId)) {
    throw new ApiError("VALIDATION_ERROR", "QTM requires a valid handoff state.", 400);
  }
  const now = Math.floor(Date.now() / 1000);
  const payload: UserSystemHandoffPayload = {
    sub: user.id,
    aud: audience,
    typ: "chemvault-user-handoff",
    iat: now,
    exp: now + getHandoffLifetimeSeconds(audience),
    ...(audience === qtmAudience ? { state, sessionTag: await qtmSessionTag(env, sessionId!) } : {}),
  };
  const header = { alg: "HS256", typ: "JWT" };
  const unsigned = `${base64UrlJson(header)}.${base64UrlJson(payload)}`;
  const signature = await sign(unsigned, getHandoffSecret(env));
  return `${unsigned}.${signature}`;
}

export async function verifyUserSystemHandoffToken(
  env: Env,
  token: string,
  expectedAudience: UserSystemHandoffAudience = "chemvault-lab",
) {
  assertSupportedHandoffAudience(expectedAudience);
  const parts = token.split(".");
  if (parts.length !== 3) {
    throw new ApiError("INVALID_SSO_ASSERTION", "Invalid User System handoff token.", 401);
  }

  const [headerText, payloadText, signatureText] = parts;
  const unsigned = `${headerText}.${payloadText}`;
  const expected = await sign(unsigned, getHandoffSecret(env));
  if (!timingSafeEqual(signatureText, expected)) {
    throw new ApiError("INVALID_SSO_ASSERTION", "Invalid User System handoff signature.", 401);
  }

  let payload: UserSystemHandoffPayload;
  try {
    const header = JSON.parse(decoder.decode(base64UrlDecode(headerText))) as { alg?: string; typ?: string };
    if (header.alg !== "HS256" || header.typ !== "JWT") {
      throw new Error("Unsupported handoff header");
    }
    payload = JSON.parse(decoder.decode(base64UrlDecode(payloadText))) as UserSystemHandoffPayload;
  } catch {
    throw new ApiError("INVALID_SSO_ASSERTION", "Invalid User System handoff payload.", 401);
  }

  if (payload.typ !== "chemvault-user-handoff" || payload.aud !== expectedAudience || !payload.sub) {
    throw new ApiError("INVALID_SSO_ASSERTION", "Invalid User System handoff claims.", 401);
  }
  if (
    expectedAudience === qtmAudience &&
    (!isQtmState(payload.state) || !isQtmState(payload.sessionTag) ||
      !Number.isSafeInteger(payload.iat) || !Number.isSafeInteger(payload.exp) ||
      payload.iat > Math.floor(Date.now() / 1000) || payload.exp - payload.iat !== qtmHandoffLifetimeSeconds)
  ) {
    throw new ApiError("INVALID_SSO_ASSERTION", "Invalid QTM handoff claims.", 401);
  }
  if (payload.exp * 1000 <= Date.now()) {
    throw new ApiError("INVALID_SSO_ASSERTION", "User System handoff token has expired.", 401);
  }
  return payload;
}

export function parseUserSystemHandoffAudience(value: string | null): UserSystemHandoffAudience {
  const audience = value || "chemvault-lab";
  assertSupportedHandoffAudience(audience);
  return audience;
}

export function getUserSystemHandoffAudienceForReturnTo(returnTo: string): UserSystemHandoffAudience {
  if (qtmHandoffState(returnTo)) return qtmAudience;
  let url: URL;
  try {
    url = new URL(returnTo);
  } catch {
    throw new ApiError("VALIDATION_ERROR", "Unsupported User System handoff destination.", 400);
  }

  const hostname = url.hostname.toLowerCase();
  const isHttps = url.protocol === "https:";
  const isUomMailSystemHost =
    hostname === "mailsys.uomsu.chemvault.science" ||
    hostname === "uom-su-mail-system.pages.dev" ||
    hostname.endsWith(".uom-su-mail-system.pages.dev");
  if (isHttps && isUomMailSystemHost) return uomMailSystemAudience;

  const isLabHost =
    hostname === "lab.chemvault.science" ||
    hostname === "chemvault-lab.pages.dev" ||
    hostname.endsWith(".chemvault-lab.pages.dev");
  if (isHttps && isLabHost && url.pathname === "/auth/callback") return "chemvault-lab";

  const isLocalLabCallback =
    (hostname === "localhost" || hostname === "127.0.0.1") &&
    (url.protocol === "http:" || isHttps) &&
    url.pathname === "/auth/callback";
  if (isLocalLabCallback) return "chemvault-lab";

  throw new ApiError("VALIDATION_ERROR", "Unsupported User System handoff destination.", 400);
}

function assertSupportedHandoffAudience(value: string): asserts value is UserSystemHandoffAudience {
  if (value !== "chemvault-lab" && value !== uomMailSystemAudience && value !== qtmAudience) {
    throw new ApiError("VALIDATION_ERROR", "Unsupported User System handoff audience.", 400);
  }
}

function getHandoffLifetimeSeconds(audience: UserSystemHandoffAudience) {
  if (audience === qtmAudience) return qtmHandoffLifetimeSeconds;
  return audience === uomMailSystemAudience ? uomMailSystemHandoffLifetimeSeconds : labHandoffLifetimeSeconds;
}

// A status proof is never a login assertion. Its only purpose is re-checking
// the original User session and access decision from the QTM server.
export function qtmSessionTag(env: Env, sid: string) {
  return sign("qtm-session:" + sid, getHandoffSecret(env));
}

export async function qtmStatusProof(env: Env, payload: UserSystemHandoffPayload) {
  const data = base64UrlJson({ sub: payload.sub, tag: payload.sessionTag, until: payload.iat + 8 * 3600 });
  return data + "." + await sign("qtm-status:" + data, getHandoffSecret(env));
}

export async function readQtmStatusProof(env: Env, proof: string) {
  if (!/^[A-Za-z0-9_-]{1,512}\.[A-Za-z0-9_-]{43}$/.test(proof)) return null;
  const [data, mac] = proof.split(".");
  if (!timingSafeEqual(mac, await sign("qtm-status:" + data, getHandoffSecret(env)))) return null;
  const value = JSON.parse(decoder.decode(base64UrlDecode(data)));
  if (typeof value.sub !== "string" || !isQtmState(value.tag) ||
      !Number.isSafeInteger(value.until) || value.until * 1000 <= Date.now()) return null;
  return { sub: value.sub as string, tag: value.tag };
}

function getHandoffSecret(env: Env) {
  if (!env.JWT_SECRET) {
    throw new ApiError("INTERNAL_ERROR", "JWT_SECRET is not configured.", 500);
  }
  return env.JWT_SECRET;
}

function base64UrlJson(value: unknown) {
  return base64UrlEncode(encoder.encode(JSON.stringify(value)));
}

async function sign(input: string, secret: string) {
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
  ]);
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(input));
  return base64UrlEncode(new Uint8Array(signature));
}

function base64UrlEncode(bytes: Uint8Array) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64UrlDecode(value: string) {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(value.length / 4) * 4, "=");
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

function timingSafeEqual(left: string, right: string) {
  if (left.length !== right.length) return false;
  let result = 0;
  for (let index = 0; index < left.length; index += 1) {
    result |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }
  return result === 0;
}
