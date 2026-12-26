// Server only. Pin the immutable account as well as its primary address.
// An administrator, recreated email or matching display name is not sufficient.
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";

const subjectDigest = "6f7da27f14b7cddf4040b976102c86ae53c524370e6f4e6a7a87f1857c01527c";
export function isQtmOwner(user: { id: string; email: string }): boolean {
  return !!user.id && user.email?.trim().toLowerCase() === "ziwen.mu@chemvault.science" &&
    bytesToHex(sha256(new TextEncoder().encode(user.id))) === subjectDigest;
}
