// Server only. Pin the immutable account as well as its primary address.
// An administrator, recreated email or matching display name is not sufficient.
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";

const subjectDigest = "6f7da27f14b7cddf4040b976102c86ae53c524370e6f4e6a7a87f1857c01527c";
export function isQtmOwnerId(id: string | null | undefined): boolean {
  return !!id && bytesToHex(sha256(new TextEncoder().encode(id))) === subjectDigest;
}

export function isQtmOwner(user: { id: string; email: string }): boolean {
  return user.email?.trim().toLowerCase() === "ziwen.mu@chemvault.science" && isQtmOwnerId(user.id);
}

// An old allow could never grant anyone a workspace. Require a new grant
// written by the dedicated owner-only editor, even for an existing row.
export const qtmGrantPrefix = "qtmv2";
export const qtmIssuerSql = `CASE WHEN id GLOB '${qtmGrantPrefix}_*' THEN granted_by END`;
