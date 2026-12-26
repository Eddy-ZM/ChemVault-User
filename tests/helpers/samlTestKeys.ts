import "reflect-metadata";
import { X509CertificateGenerator } from "@peculiar/x509";

export async function credentials(now = Date.now()) {
  const algorithm = {
    name: "RSASSA-PKCS1-v1_5",
    hash: "SHA-256",
    modulusLength: 2048,
    publicExponent: new Uint8Array([1, 0, 1]),
  };
  const keys = await crypto.subtle.generateKey(algorithm, true, ["sign", "verify"]);
  if (!("privateKey" in keys)) throw new Error("Expected an RSA key pair");
  const certificate = await X509CertificateGenerator.createSelfSigned({
    keys,
    name: "CN=Test IdP",
    signingAlgorithm: algorithm,
    notBefore: new Date(now - 60_000),
    notAfter: new Date(now + 3_600_000),
  });
  const pkcs8 = await crypto.subtle.exportKey("pkcs8", keys.privateKey);
  const body = btoa(String.fromCharCode(...new Uint8Array(pkcs8))).match(/.{1,64}/g)!.join("\n");
  return {
    privateKey: `-----BEGIN PRIVATE KEY-----\n${body}\n-----END PRIVATE KEY-----`,
    certificate: certificate.toString("pem"),
  };
}
