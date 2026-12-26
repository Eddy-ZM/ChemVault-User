import { apiRequest, ApiClientError } from "./api";
import type { UsageResponse, User } from "./types";

export async function requestUsage(): Promise<UsageResponse> {
  const usage = await apiRequest<UsageResponse>("/api/user/usage", { signal: AbortSignal.timeout(15_000) });
  const { summary, limits } = usage ?? {};
  if (![summary?.aiExtractionCreditsUsed, summary?.storageUsedMb, summary?.apiRequestsThisMonth,
         limits?.aiCredits, limits?.apiRequests].every(Number.isFinite)) {
    throw new Error("Usage could not be verified. Check your connection and try again.");
  }
  return usage;
}

export async function requestSession(path: "/api/auth/me" | "/api/auth/login" | "/api/auth/register", init?: RequestInit) {
  const response = await apiRequest<{ user: User }>(path, { ...init, signal: AbortSignal.timeout(15_000) });
  // A 200 HTML fallback or incomplete JSON cannot establish a session.
  if (!response?.user?.id || !response.user.email) throw new Error("Missing account response.");
  return response.user;
}

export function accountError(error: unknown, action: "login" | "register") {
  if (error instanceof ApiClientError && error.status >= 400 && error.status < 500) {
    if (error.status === 429) return "Too many attempts. Wait a moment and try again.";
    if (error.code === "INVALID_CREDENTIALS") {
      return "Check your email and password or choose Password help.";
    }
    if (error.code !== "INTERNAL_ERROR") return error.message;
  }
  return action === "login"
    ? "We couldn’t confirm sign-in. Your entries are still here. Check your connection and try again."
    : "We couldn’t confirm registration. Your entries are still here. Check your connection and try signing in before registering again.";
}
