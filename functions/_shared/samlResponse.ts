import { SignedXml } from "xml-crypto";
import type { SamlConfig, SamlMetadataConfig } from "./samlConfig";
import { randomId } from "./security";

const protocol = "urn:oasis:names:tc:SAML:2.0:protocol";
const assertion = "urn:oasis:names:tc:SAML:2.0:assertion";
const emailFormat = "urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress";
const ds = "http://www.w3.org/2000/09/xmldsig#";
const exclusive = "http://www.w3.org/2001/10/xml-exc-c14n#";

export function escapeMarkup(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

export function samlMetadata(config: SamlMetadataConfig): string {
  const certificate = config.certificate.replace(/-----((BEGIN)|(END)) CERTIFICATE-----|\s/g, "");
  const sso = escapeMarkup(config.ssoUrl);
  return `<?xml version="1.0" encoding="UTF-8"?>
<md:EntityDescriptor xmlns:md="urn:oasis:names:tc:SAML:2.0:metadata" entityID="${escapeMarkup(config.idpEntityId)}">
  <md:IDPSSODescriptor protocolSupportEnumeration="${protocol}" WantAuthnRequestsSigned="${Boolean(config.spCertificate)}">
    <md:KeyDescriptor use="signing">
      <ds:KeyInfo xmlns:ds="${ds}"><ds:X509Data><ds:X509Certificate>${certificate}</ds:X509Certificate></ds:X509Data></ds:KeyInfo>
    </md:KeyDescriptor>
    <md:NameIDFormat>${emailFormat}</md:NameIDFormat>
    <md:SingleSignOnService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect" Location="${sso}"/>
    ${config.spCertificate ? "" : `<md:SingleSignOnService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST" Location="${sso}"/>`}
  </md:IDPSSODescriptor>
</md:EntityDescriptor>`;
}

// Only sign documents constructed here. No XML from the browser reaches this library.
function signXml(xml: string, config: SamlConfig) {
  const signature = new SignedXml({
    privateKey: config.privateKey,
    publicCert: config.certificate,
    idAttribute: "ID",
    canonicalizationAlgorithm: exclusive,
    signatureAlgorithm: "http://www.w3.org/2001/04/xmldsig-more#rsa-sha256",
  });
  signature.addReference({
    xpath: "/*",
    transforms: ["http://www.w3.org/2000/09/xmldsig#enveloped-signature", exclusive],
    digestAlgorithm: "http://www.w3.org/2001/04/xmlenc#sha256",
  });
  signature.computeSignature(xml, {
    prefix: "ds",
    location: { reference: "/*/*[local-name()='Issuer']", action: "after" },
  });
  return signature.getSignedXml();
}

export async function createSamlResponse(
  config: SamlConfig,
  input: { id: string; email: string; authTime: number },
  now = Date.now(),
): Promise<string> {
  const issued = new Date(now).toISOString();
  const before = new Date(now - 60_000).toISOString();
  const expires = new Date(now + 180_000).toISOString();
  const issuer = escapeMarkup(config.idpEntityId);
  const acs = escapeMarkup(config.acsUrl);
  const requestId = escapeMarkup(input.id);
  const email = escapeMarkup(input.email);
  // User Center supports several login methods. Never claim password or MFA
  // authentication unless the actual session records that assurance.
  const signedAssertion = signXml(`<saml:Assertion xmlns:saml="${assertion}" ID="_${randomId()}" Version="2.0" IssueInstant="${issued}">
  <saml:Issuer>${issuer}</saml:Issuer>
  <saml:Subject>
    <saml:NameID Format="${emailFormat}">${email}</saml:NameID>
    <saml:SubjectConfirmation Method="urn:oasis:names:tc:SAML:2.0:cm:bearer">
      <saml:SubjectConfirmationData InResponseTo="${requestId}" Recipient="${acs}" NotOnOrAfter="${expires}"/>
    </saml:SubjectConfirmation>
  </saml:Subject>
  <saml:Conditions NotBefore="${before}" NotOnOrAfter="${expires}">
    <saml:AudienceRestriction><saml:Audience>${escapeMarkup(config.spEntityId)}</saml:Audience></saml:AudienceRestriction>
  </saml:Conditions>
  <saml:AuthnStatement AuthnInstant="${new Date(input.authTime).toISOString()}" SessionIndex="_${randomId()}">
    <saml:AuthnContext><saml:AuthnContextClassRef>urn:oasis:names:tc:SAML:2.0:ac:classes:unspecified</saml:AuthnContextClassRef></saml:AuthnContext>
  </saml:AuthnStatement>
  <saml:AttributeStatement>
    <saml:Attribute Name="${escapeMarkup(config.emailAttribute ?? "email")}"><saml:AttributeValue>${email}</saml:AttributeValue></saml:Attribute>
  </saml:AttributeStatement>
</saml:Assertion>`, config);
  return signXml(`<samlp:Response xmlns:samlp="${protocol}" xmlns:saml="${assertion}" ID="_${randomId()}" Version="2.0" IssueInstant="${issued}" Destination="${acs}" InResponseTo="${requestId}">
  <saml:Issuer>${issuer}</saml:Issuer>
  <samlp:Status><samlp:StatusCode Value="urn:oasis:names:tc:SAML:2.0:status:Success"/></samlp:Status>
  ${signedAssertion}
</samlp:Response>`, config);
}
