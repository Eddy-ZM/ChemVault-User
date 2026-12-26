import { DOMParser, XMLSerializer, type Element } from "@xmldom/xmldom";
import { SignedXml } from "xml-crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { createSamlResponse, samlMetadata } from "../functions/_shared/samlResponse";
import { credentials } from "./helpers/samlTestKeys";

const protocol = "urn:oasis:names:tc:SAML:2.0:protocol";
const saml = "urn:oasis:names:tc:SAML:2.0:assertion";
const metadata = "urn:oasis:names:tc:SAML:2.0:metadata";
const ds = "http://www.w3.org/2000/09/xmldsig#";
const emailFormat = "urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress";
const now = Math.floor(Date.now() / 1000) * 1000;
const request = { id: "_test_request", email: "qa+login@example.org", authTime: now - 30_000 };
const config = {
  spEntityId: "urn:example:sp:tenant-1",
  acsUrl: "https://sp.example.org/acs?tenant=1&app=web",
  ssoUrl: "https://idp.example.org/sso",
  idpEntityId: "https://idp.example.org/metadata",
  privateKey: "",
  certificate: "",
};

function parse(xml: string): Element {
  const root = new DOMParser().parseFromString(xml, "application/xml").documentElement;
  if (!root) throw new Error("Missing document element");
  return root;
}

function child(parent: Element, namespace: string, name: string): Element {
  const found = Array.from(parent.children).filter(el => el.namespaceURI === namespace && el.localName === name);
  expect(found, `Expected one direct ${name} child of ${parent.nodeName}`).toHaveLength(1);
  return found[0];
}

// Pin trust out of band. Read claims only from the reference authenticated by this specific signature.
function verify(xml: string, kind: "Response" | "Assertion", certificate = config.certificate) {
  const root = parse(xml);
  const target = kind === "Response" ? root : child(root, saml, "Assertion");
  const signature = child(target, ds, "Signature");
  const info = child(signature, ds, "SignedInfo");
  const reference = child(info, ds, "Reference");
  expect(target.getAttribute("ID")).toBeTruthy();
  expect(reference.getAttribute("URI")).toBe(`#${target.getAttribute("ID")}`);
  expect(child(info, ds, "SignatureMethod").getAttribute("Algorithm")).toBe(
    "http://www.w3.org/2001/04/xmldsig-more#rsa-sha256",
  );
  expect(child(reference, ds, "DigestMethod").getAttribute("Algorithm")).toBe("http://www.w3.org/2001/04/xmlenc#sha256");
  const verifier = new SignedXml({ publicCert: certificate, getCertFromKeyInfo: () => null });
  verifier.loadSignature(new XMLSerializer().serializeToString(signature));
  if (!verifier.checkSignature(xml)) throw new Error("Invalid XML signature");
  const signed = verifier.getSignedReferences();
  expect(signed).toHaveLength(1);
  const element = parse(signed[0]);
  expect(element.localName).toBe(kind);
  expect(element.namespaceURI).toBe(kind === "Response" ? protocol : saml);
  expect(element.getAttribute("ID")).toBe(target.getAttribute("ID"));
  return element;
}

describe("SAML service provider interoperability", () => {
  let xml: string;

  beforeAll(async () => {
    Object.assign(config, await credentials(now));
    xml = await createSamlResponse(config, request, now);
  });

  it("advertises the IdP, Redirect and POST bindings, and expected signing certificate", () => {
    const doc = samlMetadata(config);
    expect(doc.includes("PRIVATE KEY")).toBe(false);
    const root = parse(doc);
    expect(root.localName).toBe("EntityDescriptor");
    expect(root.namespaceURI).toBe(metadata);
    expect(root.getAttribute("entityID")).toBe(config.idpEntityId);
    const idp = child(root, metadata, "IDPSSODescriptor");
    expect(idp.getAttribute("protocolSupportEnumeration")).toBe(protocol);
    expect(child(idp, metadata, "NameIDFormat").textContent).toBe(emailFormat);
    const services = Array.from(idp.getElementsByTagNameNS(metadata, "SingleSignOnService"));
    expect(services.map(service => service.getAttribute("Binding")).sort()).toEqual([
      "urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST",
      "urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect",
    ]);
    for (const service of services) expect(service.getAttribute("Location")).toBe(config.ssoUrl);
    const key = child(idp, metadata, "KeyDescriptor");
    expect(key.getAttribute("use")).toBe("signing");
    const data = child(child(key, ds, "KeyInfo"), ds, "X509Data");
    expect(child(data, ds, "X509Certificate").textContent?.replace(/\s/g, "")).toBe(
      config.certificate.replace(/-----[^-]+-----|\s/g, ""),
    );
  });

  it("binds both signatures to the requesting SP and the same authentication event", () => {
    const response = verify(xml, "Response");
    const assertion = verify(xml, "Assertion");
    for (const element of [response, assertion]) {
      expect(element.getAttribute("Version")).toBe("2.0");
      expect(Date.parse(element.getAttribute("IssueInstant")!)).toBe(now);
      expect(child(element, saml, "Issuer").textContent).toBe(config.idpEntityId);
    }
    expect(response.getAttribute("ID")).not.toBe(assertion.getAttribute("ID"));
    expect(response.getAttribute("Destination")).toBe(config.acsUrl);
    expect(response.getAttribute("InResponseTo")).toBe(request.id);
    const status = child(child(response, protocol, "Status"), protocol, "StatusCode");
    expect(status.getAttribute("Value")).toBe("urn:oasis:names:tc:SAML:2.0:status:Success");
    const subject = child(assertion, saml, "Subject");
    const nameId = child(subject, saml, "NameID");
    expect(nameId.getAttribute("Format")).toBe(emailFormat);
    expect(nameId.textContent).toBe(request.email);
    const confirmation = child(subject, saml, "SubjectConfirmation");
    expect(confirmation.getAttribute("Method")).toBe("urn:oasis:names:tc:SAML:2.0:cm:bearer");
    const data = child(confirmation, saml, "SubjectConfirmationData");
    expect(data.getAttribute("Recipient")).toBe(config.acsUrl);
    expect(data.getAttribute("InResponseTo")).toBe(request.id);
    expect(data.hasAttribute("NotBefore")).toBe(false);
    expect(Date.parse(data.getAttribute("NotOnOrAfter")!)).toBe(now + 180_000);
    const conditions = child(assertion, saml, "Conditions");
    expect(Date.parse(conditions.getAttribute("NotBefore")!)).toBe(now - 60_000);
    expect(Date.parse(conditions.getAttribute("NotOnOrAfter")!)).toBe(now + 180_000);
    const restriction = child(conditions, saml, "AudienceRestriction");
    expect(child(restriction, saml, "Audience").textContent).toBe(config.spEntityId);
    expect(Date.parse(child(assertion, saml, "AuthnStatement").getAttribute("AuthnInstant")!)).toBe(request.authTime);
    const attribute = child(child(assertion, saml, "AttributeStatement"), saml, "Attribute");
    expect(attribute.getAttribute("Name")).toBe("email");
    expect(child(attribute, saml, "AttributeValue").textContent).toBe(request.email);
  });

  it("emits one configured email attribute without changing the NameID", async () => {
    const emailAttribute = "http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress";
    const custom = await createSamlResponse({ ...config, emailAttribute }, request, now);
    verify(custom, "Response");
    const assertion = verify(custom, "Assertion");
    const attribute = child(child(assertion, saml, "AttributeStatement"), saml, "Attribute");
    expect(attribute.getAttribute("Name")).toBe(emailAttribute);
    expect(child(attribute, saml, "AttributeValue").textContent).toBe(request.email);
    expect(child(child(assertion, saml, "Subject"), saml, "NameID").textContent).toBe(request.email);
  });

  it("rejects a modified assertion under both signatures", () => {
    const changed = xml.replaceAll(request.email, "other@example.org");
    expect(changed).not.toBe(xml);
    expect(() => verify(changed, "Response")).toThrow(/signature|digest/i);
    expect(() => verify(changed, "Assertion")).toThrow(/signature|digest/i);
  });

  it("detects a modified outer response even when the inner assertion remains valid", () => {
    const changed = xml.replace(request.id, "_different_request");
    expect(changed).not.toBe(xml);
    expect(() => verify(changed, "Response")).toThrow(/signature|digest/i);
    verify(changed, "Assertion");
  });

  it("does not trust an embedded certificate in place of the configured certificate", async () => {
    const other = await credentials();
    expect(() => verify(xml, "Response", other.certificate)).toThrow(/signature/i);
    expect(() => verify(xml, "Assertion", other.certificate)).toThrow(/signature/i);
  });
});
