import { describe, expect, it, vi } from "vitest";
import { onRequest } from "../functions/api/_middleware";
import { onRequestGet as session } from "../functions/api/auth/me";
import { onRequestGet as logout } from "../functions/api/auth/logout/redirect";

const origin = "https://file.chemvault.science";
const api = "https://user.chemvault.science/api";

async function through(request: Request, next: () => Response | Promise<Response>) {
  return await onRequest({ request, next } as never) as Response;
}

describe("User API response caching", () => {
  it("protects account data while preserving CORS and the response body", async () => {
    const request = new Request(api + "/auth/me", { headers: { origin } });
    const body = { user: { email: "fixture@example.invalid" } };
    const response = await through(request, () => Response.json(body));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("access-control-allow-origin")).toBe(origin);
    expect(response.headers.get("access-control-allow-credentials")).toBe("true");
    expect(response.headers.get("vary")).toBe("Origin");
    await expect(response.json()).resolves.toEqual(body);
  });

  it("does not store an anonymous session error or grant an unlisted origin", async () => {
    const request = new Request(api + "/auth/me", { headers: { origin: "https://example.invalid" } });
    const response = await through(request, async () => await session({ request, env: {} } as never) as Response);
    expect(response.status).toBe(401);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.has("access-control-allow-origin")).toBe(false);
    await expect(response.json()).resolves.toMatchObject({ error: { code: "UNAUTHORIZED" } });
  });

  it("preserves the existing logout redirect, cookie expiry and stricter policy", async () => {
    const request = new Request(api + "/auth/logout/redirect");
    const response = await through(request, async () => await logout({ request, env: {} } as never) as Response);
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/login");
    expect(response.headers.get("cache-control")).toBe("private, no-store, max-age=0");
    expect(response.headers.get("pragma")).toBe("no-cache");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    expect(response.headers.get("set-cookie")).toMatch(/^chemvault_session=; Max-Age=0;/);
    expect(response.body).toBeNull();
  });

  it("keeps multiple cookies separate and removes cache-enabling directives", async () => {
    const request = new Request(api + "/auth/register", { method: "POST" });
    const cookies = [
      "first=; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Path=/; HttpOnly",
      "second=fixture; Secure; Path=/; HttpOnly",
    ];
    const headers = new Headers({ "cache-control": "public, max-age=600, must-revalidate, no-transform" });
    for (const cookie of cookies) headers.append("set-cookie", cookie);
    const response = await through(request, () => new Response("registered", { status: 201, statusText: "Created", headers }));
    expect(response.status).toBe(201);
    expect(response.statusText).toBe("Created");
    expect(response.headers.getSetCookie()).toEqual(cookies);
    expect(response.headers.get("cache-control")).toBe("private, no-store, must-revalidate, no-transform");
    await expect(response.text()).resolves.toBe("registered");
  });

  it("leaves preflight handling and the CORS preflight lifetime unchanged", async () => {
    const request = new Request(api + "/user/profile", { method: "OPTIONS", headers: { origin } });
    const next = vi.fn();
    const response = await through(request, next);
    expect(next).not.toHaveBeenCalled();
    expect(response.status).toBe(204);
    expect(response.body).toBeNull();
    expect(response.headers.has("cache-control")).toBe(false);
    expect(response.headers.get("access-control-allow-origin")).toBe(origin);
    expect(response.headers.get("access-control-allow-methods")).toContain("PATCH");
    expect(response.headers.get("access-control-max-age")).toBe("86400");
  });
});
