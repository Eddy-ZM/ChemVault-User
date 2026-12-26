import { useEffect, useState } from "react";
import { isMailRecord } from "../../functions/_shared/adminMailValidation";
import { ApiClientError, apiRequest } from "./api";

export function mailRequestError(error: unknown, fallback: string) {
  if (!(error instanceof ApiClientError)) return fallback;
  if (error.status === 401) return "Your session expired. Sign in again before retrying.";
  if (error.status === 403) return "You no longer have access to this action. Check your administrator role.";
  if (error.status === 404) return "This record is unavailable. Close the editor and refresh the list.";
  return error.status >= 500 ? fallback : error.message;
}

/** Only expose a response for the current filter. Keep the same rows in place during a refresh. */
export function useAdminMailQuery<T>(path: string, field: "accounts" | "users" | "lastRun", delay = 0) {
  const [version, setVersion] = useState(0);
  const [result, setResult] = useState<{ path: string; version: number; data?: T; error?: string }>();
  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const data = await apiRequest<T>(path, { signal: controller.signal, cache: "no-store" });
        if (!isMailRecord(data) || (field === "lastRun"
          ? data.lastRun !== null && (!isMailRecord(data.lastRun) || !data.lastRun.id)
          : !Array.isArray(data[field]))) throw new Error("Unrecognized mail response");
        if (!controller.signal.aborted) setResult({ path, version, data });
      } catch (err) {
        if (!controller.signal.aborted) setResult({
          path, version, error: mailRequestError(err, "Could not load the records. Check your connection and retry."),
        });
      }
    }, delay);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [path, field, delay, version]);

  const current = result?.path === path ? result : undefined;
  return {
    data: current?.data,
    error: current?.version === version ? current.error : undefined,
    loading: current?.version !== version,
    reload: () => setVersion((n) => n + 1),
  };
}
