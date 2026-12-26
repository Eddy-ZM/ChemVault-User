import { sign } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { parseSamlRequest } from "../functions/_shared/samlRequest";
import { credentials } from "./helpers/samlTestKeys";

const config = {
  ssoUrl: "https://idp.example.org/api/saml/sso",
  spEntityId: "urn:example:openai",
  acsUrl: "https://sp.example.org/saml/callback?connection=workspace",
};
const now = Date.parse("2026-12-22T11:50:00.123Z");
const assertion = "urn:oasis:names:tc:SAML:2.0:assertion";
const protocol = "urn:oasis:names:tc:SAML:2.0:protocol";
const issuer = `<s:Issuer>${config.spEntityId}</s:Issuer>`;
const xml = `<?xml version="1.0" encoding="UTF-8"?>
<p:AuthnRequest xmlns:p="${protocol}" xmlns:s="${assertion}"
 ID="_req-001" Version="2.0" IssueInstant="${new Date(now).toISOString()}"
 Destination="${config.ssoUrl}" AssertionConsumerServiceURL="${config.acsUrl}"
 ProtocolBinding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST">
 ${issuer}
 <p:NameIDPolicy Format="urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress" AllowCreate="true" />
</p:AuthnRequest>`;
const context = `<p:RequestedAuthnContext Comparison="exact">
  <s:AuthnContextClassRef>urn:oasis:names:tc:SAML:2.0:ac:classes:unspecified</s:AuthnContextClassRef>
</p:RequestedAuthnContext>`;
const invalid = { code: "VALIDATION_ERROR", status: 400 };

function post(message = xml, fields?: Record<string, string>) {
  const body = new URLSearchParams({ SAMLRequest: btoa(message), ...fields });
  return new Request(config.ssoUrl, { method: "POST", body });
}

async function redirect(message = xml, fields?: Record<string, string>) {
  const compressed = new Response(message).body!.pipeThrough(new CompressionStream("deflate-raw"));
  const bytes = new Uint8Array(await new Response(compressed).arrayBuffer());
  const query = new URLSearchParams({ SAMLRequest: btoa(String.fromCharCode(...bytes)), ...fields });
  return new Request(config.ssoUrl + "?" + query);
}

describe("SAML AuthnRequest", () => {
  it("accepts raw deflate, preserves RelayState verbatim, and surfaces ForceAuthn", async () => {
    const relayState = 'a+b/c=&"<>#%3F ?' + "z".repeat(80);
    const request = await redirect(xml.replace('ID="', 'ForceAuthn="1" ID="'), {
      RelayState: relayState,
      SAMLEncoding: "urn:oasis:names:tc:SAML:2.0:bindings:URL-Encoding:DEFLATE",
    });
    await expect(parseSamlRequest(request, config, now)).resolves.toEqual({ id: "_req-001", relayState, forceAuthn: true });
  });

  it("accepts form POST, empty RelayState, and matching authentication context", async () => {
    const request = post(xml.replace("</p:AuthnRequest>", context + "</p:AuthnRequest>"), { RelayState: "" });
    await expect(parseSamlRequest(request, config, now)).resolves.toEqual({ id: "_req-001", relayState: "", forceAuthn: false });
  });

  it("accepts a minimal request with the only registered ACS and a default XML namespace", async () => {
    const request = post(`<AuthnRequest xmlns="${protocol}" Version="2.0" ID="_2" IssueInstant="2026-12-22T11:50:00Z">
      <Issuer xmlns="${assertion}" Format="urn:oasis:names:tc:SAML:2.0:nameid-format:entity">${config.spEntityId}</Issuer>
    </AuthnRequest>`);
    await expect(parseSamlRequest(request, config, now)).resolves.toEqual({ id: "_2", relayState: null, forceAuthn: false });
  });

  it.each([
    ["wrong issuer", xml.replace(config.spEntityId, "urn:unknown")],
    ["missing issuer", xml.replace(issuer, "")],
    ["wrong issuer namespace", xml.replace(assertion, "urn:other")],
    ["duplicate issuer", xml.replace(issuer, issuer + issuer)],
    ["wrapped issuer", xml.replace(issuer, "<s:Issuer>" + issuer + "</s:Issuer>")],
    ["namespace changed on child", xml.replace("<s:Issuer>", '<s:Issuer xmlns:s="urn:wrong">')],
    ["bad root", xml.replaceAll("AuthnRequest", "Response")],
    ["wrong root namespace", xml.replace(protocol, "urn:other")],
    ["multiple roots", xml + xml],
    ["invalid XML", xml.slice(0, -1)],
    ["DTD", xml.replace("<p:AuthnRequest", '<!DOCTYPE p:AuthnRequest [<!ENTITY x "value">]><p:AuthnRequest')],
    ["bad encoding", xml.replace("UTF-8", "UTF-16")],
    ["version", xml.replace('Version="2.0"', 'Version="1.1"')],
    ["missing ID", xml.replace('ID="_req-001"', "")],
    ["malformed ID", xml.replace("_req-001", "invalid id")],
    ["same ID twice", xml.replace('ID="', 'ID="_2" ID="')],
    ["wrong destination", xml.replace(config.ssoUrl, config.ssoUrl + "/other")],
    ["different ACS query", xml.replace("connection=workspace", "connection=other")],
    ["different ACS host", xml.replace("sp.example.org", "sp.example.org.example.net")],
    ["ambiguous ACS", xml.replace('ID="', 'AssertionConsumerServiceIndex="0" ID="')],
    ["wrong response binding", xml.replace("HTTP-POST", "HTTP-Redirect")],
    ["missing instant", xml.replace(/IssueInstant="[^"]+"/, "")],
    ["invalid instant", xml.replace("2026-12-22", "2026-13-22")],
    ["timezone omitted", xml.replace(".123Z", ".123")],
    ["unknown NameID", xml.replace("emailAddress", "persistent")],
    ["invalid flag", xml.replace('ID="', 'ForceAuthn="maybe" ID="')],
    ["passive login", xml.replace('ID="', 'IsPassive="true" ID="')],
    ["unverified XML signature", xml.replace(issuer, issuer + '<ds:Signature xmlns:ds="http://www.w3.org/2000/09/xmldsig#"/>')],
    ["stronger context", xml.replace("</p:AuthnRequest>", context.replace("unspecified", "Password") + "</p:AuthnRequest>")],
  ])("rejects %s", async (_name, message) => {
    await expect(parseSamlRequest(post(message), config, now)).rejects.toMatchObject(invalid);
  });

  it.each([300_001, -120_001])("rejects request age %i ms", async (age) => {
    await expect(parseSamlRequest(post(), config, now + age)).rejects.toMatchObject(invalid);
  });

  it("rejects signed, duplicated, ambiguous and malformed binding parameters", async () => {
    const request = await redirect();
    const query = new URL(request.url).search;
    for (const suffix of ["&SigAlg=x&Signature=y", "&SAMLRequest=x", "&RelayState=a&%52elayState=b", "&RelayState=%ZZ"]) {
      await expect(parseSamlRequest(new Request(request.url + suffix), config, now)).rejects.toMatchObject(invalid);
    }
    await expect(parseSamlRequest(new Request(config.ssoUrl + "/other" + query), config, now)).rejects.toMatchObject(invalid);
    await expect(parseSamlRequest(new Request(config.ssoUrl + "?SAMLRequest=" + btoa("bad")), config, now)).rejects.toMatchObject(invalid);
    await expect(parseSamlRequest(post(xml, { Signature: "unsigned" }), config, now)).rejects.toMatchObject(invalid);
    await expect(parseSamlRequest(post(xml, { RelayState: "invalid\nvalue" }), config, now)).rejects.toMatchObject(invalid);
    await expect(parseSamlRequest(post(xml, { RelayState: "中".repeat(700) }), config, now)).rejects.toMatchObject(invalid);
    const wrongMediaType = new Request(config.ssoUrl, { method: "POST", body: "SAMLRequest=" + btoa(xml) });
    await expect(parseSamlRequest(wrongMediaType, config, now)).rejects.toMatchObject(invalid);
  });

  it("bounds streamed POST bodies, decoded XML and raw-deflate output", async () => {
    const large = xml.replace(issuer, " ".repeat(25 * 1024) + issuer);
    for (const request of [post(" ".repeat(70_000)), post(large), await redirect(large)]) {
      await expect(parseSamlRequest(request, config, now)).rejects.toMatchObject(invalid);
    }
  });
});

describe("certificate-pinned SAML Redirect requests", () => {
  const algorithm = "http://www.w3.org/2001/04/xmldsig-more#rsa-sha256";
  let key: string;
  let pinned: typeof config & { spCertificate: string };

  beforeAll(async () => {
    const { privateKey, certificate } = await credentials(now);
    key = privateKey;
    pinned = { ...config, spCertificate: certificate };
  });

  async function signed(relay?: string, message = xml, sigAlg = algorithm) {
    const query = new URL((await redirect(message)).url).search.slice(1);
    const state = relay === undefined ? "" : "&RelayState=" + relay;
    const algorithmParam = "SigAlg=" + encodeURIComponent(sigAlg);
    const data = query + state + "&" + algorithmParam;
    const signature = sign("RSA-SHA256", new TextEncoder().encode(data), key).toString("base64");
    // The wire order can differ from the signature input order.
    return new Request(config.ssoUrl + "?" + algorithmParam + state + "&" + query + "&Signature=" + encodeURIComponent(signature));
  }

  it.each([undefined, "", "return%2fhome%20%2B%26x"])("checks the original encoded fields including optional RelayState %s", async (relay) => {
    const result = await parseSamlRequest(await signed(relay), pinned, now);
    expect(result).toEqual({ id: "_req-001", relayState: relay === undefined ? null : decodeURIComponent(relay), forceAuthn: false });
  });

  it("rejects mismatched certificates, unsigned requests, and signatures without a configured certificate", async () => {
    const other = await credentials(now);
    const request = await signed();
    await expect(parseSamlRequest(request, { ...config, spCertificate: other.certificate }, now)).rejects.toMatchObject(invalid);
    await expect(parseSamlRequest(request, config, now)).rejects.toMatchObject(invalid);
    await expect(parseSamlRequest(await redirect(), pinned, now)).rejects.toMatchObject(invalid);
    await expect(parseSamlRequest(post(), pinned, now)).rejects.toMatchObject(invalid);
  });

  it("rejects changed, omitted or duplicate fields, re-encoding, and client-supplied keys", async () => {
    const { url } = await signed("return%2fhome");
    for (const altered of [
      url.replace("return%2fhome", "return%2fwork"),
      url.replace("return%2fhome", "return%2Fhome"),
      url.replace("&RelayState=return%2fhome", ""),
      url.replace(/&Signature=.*/, ""),
      url.replace(/\?SigAlg=[^&]+&/, "?"),
      url.replace("SAMLRequest=", "SAMLRequest=x"),
      url + "&Signature=xyz",
      url + "&X509Certificate=xyz",
    ]) {
      await expect(parseSamlRequest(new Request(altered), pinned, now)).rejects.toMatchObject(invalid);
    }
  });

  it("requires RSA-SHA256 and the registered Destination even when signed", async () => {
    const otherAlgorithm = await signed(undefined, xml, "http://www.w3.org/2000/09/xmldsig#rsa-sha1");
    const missingDestination = await signed(undefined, xml.replace(/Destination="[^"]+"/, ""));
    await expect(parseSamlRequest(otherAlgorithm, pinned, now)).rejects.toMatchObject(invalid);
    await expect(parseSamlRequest(missingDestination, pinned, now)).rejects.toMatchObject(invalid);
  });
});
