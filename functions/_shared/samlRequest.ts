import { verify, X509Certificate } from "node:crypto";
import { SaxesParser, type SaxesTagNS } from "saxes";
import { ApiError } from "./responses";

interface SamlRequestConfig {
  spEntityId: string;
  acsUrl: string;
  ssoUrl: string;
  spCertificate?: string;
}

const protocol = "urn:oasis:names:tc:SAML:2.0:protocol";
const assertion = "urn:oasis:names:tc:SAML:2.0:assertion";
const postBinding = "urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST";
const deflateEncoding = "urn:oasis:names:tc:SAML:2.0:bindings:URL-Encoding:DEFLATE";
const rsaSha256 = "http://www.w3.org/2001/04/xmldsig-more#rsa-sha256";
const contextClass = "urn:oasis:names:tc:SAML:2.0:ac:classes:unspecified";
const maxFormBytes = 64 * 1024;
const maxXmlBytes = 24 * 1024;
const maxDeflatedBytes = 8 * 1024;

function invalid(): never {
  throw new ApiError("VALIDATION_ERROR", "Invalid or unsupported SAML authentication request.", 400);
}

// Bound both the form and the inflated message before buffering or parsing them.
async function readUtf8(stream: ReadableStream<Uint8Array> | null, limit: number): Promise<string> {
  if (!stream) invalid();
  const reader = stream.getReader();
  const bytes = new Uint8Array(limit);
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (size + value.byteLength > limit) {
        void reader.cancel().catch(() => {});
        invalid();
      }
      bytes.set(value, size);
      size += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, size));
}

// SAML Bindings §3.4.4.1 signs each original encoded value in a fixed order,
// even when the actual URL orders fields differently or uses lowercase escapes.
function verifyRedirect(raw: Map<string, string>, certificate: string) {
  const signature = decode(raw.get("Signature") ?? "");
  if (decode(raw.get("SigAlg") ?? "") !== rsaSha256 || !raw.has("SAMLRequest")) invalid();
  if (signature.length > 2048 || !/^[a-zA-Z0-9+/]+={0,2}$/.test(signature)) invalid();
  const signed = ["SAMLRequest", "RelayState", "SigAlg"]
    .filter((key) => raw.has(key))
    .map((key) => key + "=" + raw.get(key))
    .join("&");
  const key = new X509Certificate(certificate).publicKey;
  const bytes = Uint8Array.from(atob(signature), (c) => c.charCodeAt(0));
  if (key.asymmetricKeyType !== "rsa" || !verify("RSA-SHA256", new TextEncoder().encode(signed), key, bytes)) invalid();
}

function decode(value: string): string {
  return decodeURIComponent(value.replace(/\+/g, " "));
}

async function readBinding(request: Request, config: SamlRequestConfig) {
  const url = new URL(request.url);
  if (url.origin + url.pathname !== config.ssoUrl || url.hash || url.username || url.password) invalid();
  const redirect = request.method === "GET";
  let encoded: string;
  if (redirect) {
    if (url.search.length > maxFormBytes) invalid();
    encoded = url.search.slice(1);
  } else {
    const mediaType = request.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
    if (config.spCertificate !== undefined || request.method !== "POST" || url.search
      || mediaType !== "application/x-www-form-urlencoded") invalid();
    encoded = await readUtf8(request.body, maxFormBytes);
  }

  const raw = new Map<string, string>();
  const allowed = ["SAMLRequest", "RelayState", "SAMLEncoding"];
  if (config.spCertificate !== undefined) allowed.push("Signature", "SigAlg");
  for (const pair of encoded.split("&")) {
    const separator = pair.indexOf("=");
    if (separator < 1) invalid();
    const name = pair.slice(0, separator);
    if (raw.has(name) || !allowed.includes(name)) invalid();
    raw.set(name, pair.slice(separator + 1));
  }
  if (raw.has("SAMLEncoding") && (!redirect || decode(raw.get("SAMLEncoding")!) !== deflateEncoding)) invalid();
  if (config.spCertificate !== undefined) verifyRedirect(raw, config.spCertificate);

  // Tolerate SPs that exceed the 80-byte binding limit. RelayState is opaque and never a destination.
  const relayState = raw.has("RelayState") ? decode(raw.get("RelayState")!) : null;
  if (relayState !== null && (/[\u0000-\u001f\u007f]/.test(relayState)
    || new TextEncoder().encode(relayState).length > 2048)) invalid();
  const base64 = decode(raw.get("SAMLRequest") ?? "").replace(/[\r\n]/g, "");
  if (!base64 || !/^[a-zA-Z0-9+/]+={0,2}$/.test(base64)) invalid();
  const binary = atob(base64);
  if (binary.length > (redirect ? maxDeflatedBytes : maxXmlBytes)) invalid();
  const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
  const xml = redirect
    ? await readUtf8(new Response(bytes).body!.pipeThrough(new DecompressionStream("deflate-raw")), maxXmlBytes)
    : new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  return { xml, relayState };
}

interface Element {
  tag: SaxesTagNS;
  text: string;
  children: Element[];
}

function parseXml(xml: string): Element {
  const parser = new SaxesParser({ xmlns: true });
  const stack: Element[] = [];
  let root: Element | undefined;
  let count = 0;
  parser.on("doctype", invalid);
  parser.on("processinginstruction", invalid);
  parser.on("xmldecl", ({ version, encoding }) => {
    if (version !== "1.0" || (encoding && encoding.toLowerCase() !== "utf-8")) invalid();
  });
  parser.on("opentag", (tag) => {
    if (stack.length >= 3 || ++count > 20 || Object.keys(tag.attributes).length > 24) invalid();
    const node: Element = { tag, text: "", children: [] };
    if (stack.length) stack[stack.length - 1].children.push(node);
    else if (root) invalid();
    else root = node;
    stack.push(node);
  });
  parser.on("closetag", () => stack.pop());
  const append = (s: string) => {
    if (stack.length) stack[stack.length - 1].text += s;
  };
  parser.on("text", append);
  parser.on("cdata", append);
  parser.write(xml).close();
  return root ?? invalid();
}

// Only unqualified, explicitly supported attributes can influence the request.
function attributes(node: Element, uri: string, local: string, allowed: string[]) {
  if (node.tag.uri !== uri || node.tag.local !== local) invalid();
  const result: Record<string, string> = Object.create(null);
  for (const attr of Object.values(node.tag.attributes)) {
    if (attr.uri === "http://www.w3.org/2000/xmlns/") continue;
    if (attr.uri || !allowed.includes(attr.name)) invalid();
    result[attr.name] = attr.value;
  }
  return result;
}

function flag(value?: string): boolean {
  if (value === undefined || value === "false" || value === "0") return false;
  if (value === "true" || value === "1") return true;
  invalid();
}

function checkInstant(value: string, now: number) {
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z$/.test(value)) invalid();
  const time = Date.parse(value);
  if (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 19) !== value.slice(0, 19)) invalid();
  if (now - time > 300_000 || time - now > 120_000) invalid();
}

function checkChildren(nodes: Element[], spEntityId: string) {
  const [issuer, ...optional] = nodes;
  if (!issuer || issuer.children.length || issuer.text !== spEntityId) invalid();
  const { Format } = attributes(issuer, assertion, "Issuer", ["Format"]);
  if (Format !== undefined && Format !== "urn:oasis:names:tc:SAML:2.0:nameid-format:entity") invalid();

  if (optional[0]?.tag.local === "NameIDPolicy") {
    const policy = optional.shift()!;
    const attrs = attributes(policy, protocol, "NameIDPolicy", ["Format", "AllowCreate", "SPNameQualifier"]);
    if (policy.children.length || policy.text.trim()) invalid();
    if (attrs.SPNameQualifier !== undefined && attrs.SPNameQualifier !== spEntityId) invalid();
    if (attrs.Format !== undefined && ![
      "urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress",
      "urn:oasis:names:tc:SAML:1.1:nameid-format:unspecified",
    ].includes(attrs.Format)) invalid();
    flag(attrs.AllowCreate);
  }
  if (optional.length) {
    const [context] = optional;
    const { Comparison } = attributes(context, protocol, "RequestedAuthnContext", ["Comparison"]);
    if (optional.length > 1 || context.text.trim() || (Comparison ?? "exact") !== "exact") invalid();
    for (const ref of context.children) {
      attributes(ref, assertion, "AuthnContextClassRef", []);
      if (ref.children.length || !ref.text.trim()) invalid();
    }
    if (!context.children.some((ref) => ref.text.trim() === contextClass)) invalid();
  }
}

export async function parseSamlRequest(request: Request, config: SamlRequestConfig, now = Date.now()) {
  try {
    const { xml, relayState } = await readBinding(request, config);
    const root = parseXml(xml);
    const attrs = attributes(root, protocol, "AuthnRequest", [
      "ID", "Version", "IssueInstant", "Destination", "AssertionConsumerServiceURL",
      "ProtocolBinding", "ForceAuthn", "IsPassive", "ProviderName", "Consent",
    ]);
    if (root.text.trim() || attrs.Version !== "2.0" || !attrs.ID || !/^[a-zA-Z_][a-zA-Z0-9_.-]{0,255}$/.test(attrs.ID)) invalid();
    if ((attrs.Destination !== undefined || config.spCertificate !== undefined) && attrs.Destination !== config.ssoUrl) invalid();
    if ((attrs.AssertionConsumerServiceURL ?? config.acsUrl) !== config.acsUrl
      || (attrs.ProtocolBinding ?? postBinding) !== postBinding || flag(attrs.IsPassive)) invalid();
    checkInstant(attrs.IssueInstant, now);
    checkChildren(root.children, config.spEntityId);
    return { id: attrs.ID, relayState, forceAuthn: flag(attrs.ForceAuthn) };
  } catch {
    // Do not reflect XML decoder errors (which can quote request contents) to the browser or logs.
    invalid();
  }
}
