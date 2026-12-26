import { createPrivateKey, createPublicKey, X509Certificate } from "node:crypto";
import { ApiError } from "./responses";
import type { Env } from "./types";

// Pin the public host. Never derive an issuer or a callback from forwarded headers.
export const samlOrigin = "https://user.chemvault.science";
export const samlBase = "/saml/openai";
export const samlUrls = {
  idpEntityId: samlOrigin + samlBase + "/metadata",
  ssoUrl: samlOrigin + samlBase + "/sso",
};

export interface SamlMetadataConfig {
  idpEntityId: string;
  ssoUrl: string;
  certificate: string;
  spCertificate?: string;
}
export interface SamlConfig extends SamlMetadataConfig {
  spEntityId: string;
  acsUrl: string;
  privateKey: string;
  emailAttribute?: string;
}

function invalid(): never {
  throw new ApiError("SSO_NOT_CONFIGURED", "OpenAI sign-in is unavailable. Contact your administrator.", 503);
}

function pem(value: string | undefined, label: string) {
  const normalized = value?.replace(/\\n/g, "\n").trim();
  const header = "-----BEGIN " + label + "-----";
  const footer = "-----END " + label + "-----";
  if (!normalized?.startsWith(header) || !normalized.endsWith(footer)) invalid();
  const body = normalized.slice(header.length, -footer.length).replace(/\s/g, "");
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(body)) invalid();
  return [header, ...body.match(/.{1,64}/g)!, footer].join("\n");
}

function validCertificate(value: string | undefined, now: number) {
  try {
    const certificate = pem(value, "CERTIFICATE");
    const cert = new X509Certificate(certificate);
    if (!(Date.parse(cert.validFrom) <= now && Date.parse(cert.validTo) > now + 180_000)
        || cert.publicKey.asymmetricKeyType !== "rsa"
        || (cert.publicKey.asymmetricKeyDetails?.modulusLength ?? 0) < 2048) invalid();
    return { certificate, cert };
  } catch {
    invalid();
  }
}

export function samlCertificate(env: Env, now = Date.now()) {
  if (env.SAML_OPENAI_ENABLED !== "true") invalid();
  const idp = validCertificate(env.SAML_IDP_CERTIFICATE, now);
  const spCertificate = env.SAML_OPENAI_SP_CERTIFICATE === undefined
    ? undefined : validCertificate(env.SAML_OPENAI_SP_CERTIFICATE, now).certificate;
  if (spCertificate === idp.certificate) invalid();
  return { ...idp, spCertificate };
}

export function samlConfig(env: Env): SamlConfig {
  const { certificate, cert, spCertificate } = samlCertificate(env);
  const spEntityId = env.SAML_OPENAI_SP_ENTITY_ID;
  const acsUrl = env.SAML_OPENAI_ACS_URL;
  const emailAttribute = env.SAML_OPENAI_EMAIL_ATTRIBUTE ?? "email";
  if (!spEntityId || !acsUrl || !/^[\x21-\x7e]{1,1024}$/.test(spEntityId)
      || !/^[\x21-\x7e]{1,2048}$/.test(acsUrl) || !/^[\w:/.-]{1,256}$/.test(emailAttribute)) invalid();
  try {
    const url = new URL(acsUrl);
    if (url.protocol !== "https:" || url.username || url.password || url.hash
        || url.href !== acsUrl || acsUrl.includes("#") || url.origin === samlOrigin) invalid();
    const privateKey = pem(env.SAML_IDP_PRIVATE_KEY, "PRIVATE KEY");
    // Compare the canonical public SPKI. workerd's checkPrivateKey can
    // report false even for matching keys imported via separate PEMs.
    const derived = createPublicKey(createPrivateKey(privateKey));
    const format = { type: "spki", format: "pem" } as const;
    if (derived.export(format) !== cert.publicKey.export(format)) invalid();
    return { ...samlUrls, certificate, privateKey, spEntityId, acsUrl, emailAttribute, spCertificate };
  } catch {
    // Do not log PEM material, crypto library errors or the tenant's identifiers.
    invalid();
  }
}
