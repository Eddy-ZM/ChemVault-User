import { afterEach, describe, expect, it, vi } from "vitest";
import { accountError, requestSession, requestUsage } from "../src/lib/accountRequest";
import { ApiClientError } from "../src/lib/api";
import { sanitizeReturnTo } from "../functions/_shared/returnTo";
import { getSafeReturnTo, signInContext } from "../src/lib/returnTo";

it("names the exact QTM handoff without disclosing the callback to support", () => {
  const state = "a".repeat(43);
  const path = "https://user.chemvault.science/api/auth/handoff/start?returnTo=" +
    encodeURIComponent("https://qtm.ziwenmu.com/auth/callback?state=" + state);
  expect(signInContext(path).productName).toBe("QTM");
  expect(signInContext(path).supportPath).not.toContain(state);
  expect(signInContext(path + "&other=x").productName).not.toBe("QTM");
});

describe("account usage", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("retains zeroes while rejecting incomplete counters before rendering", async () => {
    const usage = {
      summary: { aiExtractionCreditsUsed: 0, storageUsedMb: 0, apiRequestsThisMonth: 0 },
      limits: { aiCredits: 100, apiRequests: 1000, storageMb: 512 },
    };
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce(Response.json(usage))
      .mockResolvedValueOnce(Response.json({ ...usage, summary: {} }))
      .mockResolvedValueOnce(Response.json({ ...usage, limits: null })));
    await expect(requestUsage()).resolves.toEqual(usage);
    await expect(requestUsage()).rejects.toThrow("Usage could not be verified");
    await expect(requestUsage()).rejects.toThrow("Usage could not be verified");
  });
});

describe("returnTo validation", () => {
  it("allows internal paths and ChemVault production HTTPS URLs", () => {
    expect(getSafeReturnTo("/dashboard")).toBe("/dashboard");
    expect(sanitizeReturnTo("https://file.chemvault.science/?project=spectra")).toBe(
      "https://file.chemvault.science/?project=spectra",
    );
    expect(getSafeReturnTo("https://501bcba2.chemvault-files.pages.dev/")).toBe(
      "https://501bcba2.chemvault-files.pages.dev/",
    );
    expect(getSafeReturnTo("https://files-staging.chemvault.science/")).toBe(
      "https://files-staging.chemvault.science/",
    );
    expect(sanitizeReturnTo("https://files-staging.chemvault.science/library")).toBe(
      "https://files-staging.chemvault.science/library",
    );
    expect(getSafeReturnTo("https://lab.chemvault.science/auth/callback")).toBe(
      "https://lab.chemvault.science/auth/callback",
    );
    expect(sanitizeReturnTo("https://preview.chemvault-lab.pages.dev/auth/callback")).toBe(
      "https://preview.chemvault-lab.pages.dev/auth/callback",
    );
    expect(getSafeReturnTo("https://mailsys.uomsu.chemvault.science/announcement/42")).toBe(
      "https://mailsys.uomsu.chemvault.science/announcement/42",
    );
    expect(sanitizeReturnTo("https://uom-su-mail-system.pages.dev/")).toBe(
      "https://uom-su-mail-system.pages.dev/",
    );
  });

  it("allows localhost development URLs", () => {
    expect(getSafeReturnTo("http://localhost:3000/dashboard")).toBe("http://localhost:3000/dashboard");
    expect(getSafeReturnTo("http://127.0.0.1:3000/dashboard")).toBe("http://127.0.0.1:3000/dashboard");
  });

  it("rejects protocol-relative, non-HTTPS production, and external URLs", () => {
    expect(getSafeReturnTo("//evil.example/dashboard")).toBe("/dashboard");
    expect(getSafeReturnTo("http://lab.chemvault.science/dashboard")).toBe("/dashboard");
    expect(getSafeReturnTo("https://evil.example/dashboard")).toBe("/dashboard");
    expect(sanitizeReturnTo("https://evil.example/dashboard")).toBe("/dashboard");
  });
});

afterEach(() => vi.unstubAllGlobals());

describe("account confirmation before a sign-in redirect", () => {
  it("sets a deadline, keeps the session cookie policy and accepts a returned account", async () => {
    const user = { id: "one", email: "local@example.invalid" };
    const fetch = vi.fn().mockResolvedValue(Response.json({ user }));
    vi.stubGlobal("fetch", fetch);
    await expect(requestSession("/api/auth/login", { method: "POST" })).resolves.toEqual(user);
    expect(fetch).toHaveBeenCalledWith("/api/auth/login", expect.objectContaining({
      method: "POST", credentials: "include", signal: expect.any(AbortSignal),
    }));
  });

  it.each([{}, { user: {} }, { user: { email: "local@example.invalid" } }, null])(
    "does not enter the signed-in state on an incomplete response %j",
    async payload => {
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json(payload)));
      await expect(requestSession("/api/auth/register")).rejects.toThrow("Missing account response");
    },
  );

  it("offers a retry without leaking network or server errors or promising registration", () => {
    expect(accountError(new Error("private network error"), "login")).toMatch(/connection and try again/);
    expect(accountError(new ApiClientError("SERVER_ERROR", "internal", 503), "register")).toMatch(/try signing in/);
    expect(accountError(new ApiClientError("INVALID_CREDENTIALS", "internal", 401), "login")).toMatch(/Password help/);
    expect(accountError(new ApiClientError("RATE_LIMITED", "internal", 429), "login")).toMatch(/Wait/);
  });
});

describe("sign-in context", () => {
  const support = "/pages/feedback?type=account&source=user-login";

  it("returns to the SAML worker after login without leaking the flow to support", () => {
    const url = "https://user.chemvault.science/saml/openai/continue?flow=abcdefghijklmnopqrstuv";
    expect(signInContext(url)).toEqual({ returnTo: url, productName: "OpenAI", supportPath: support });
    expect(signInContext(url.replace("user.", "app.")).productName).not.toBe("OpenAI");
  });

  it("keeps a trusted return target on the login page but sends only a product key to support", () => {
    const target = "https://file.chemvault.science/files/folder-7?view=list&sort=name#private";
    expect(signInContext(target)).toEqual({ returnTo: target, productName: "Files", supportPath: support + "&product=files" });
    expect(signInContext("https://files.chemvault.science/").productName).toBe("Files");
    expect(signInContext("https://preview.chemvault-files.pages.dev/").productName).toBe("Files");
    expect(signInContext("https://model.chemvault.science/molecule/").productName).toBe("Molecule Studio");
  });

  it.each(["/", "/notifications", "/updates", "/settings/notifications", "/conversations"])(
    "recognizes the public Notifications destination %s without forwarding its path",
    path => {
      const target = "https://notify.chemvault.science" + path;
      expect(sanitizeReturnTo(target)).toBe(target);
      expect(signInContext(target)).toEqual({
        returnTo: target, productName: "Notifications", supportPath: support + "&product=notify",
      });
    },
  );

  it("keeps the legacy Notifications destination working", () => {
    const url = "https://notif.chemvault.science/notifications";
    expect(getSafeReturnTo(url)).toBe(url);
    expect(signInContext(url).productName).toBe("Notifications");
  });

  it("identifies a product by its approved host, never by path or query text", () => {
    expect(signInContext("https://file.chemvault.science/?q=uom-su-mail-system").productName).toBe("Files");
    expect(signInContext("https://mailsys.uomsu.chemvault.science/").productName).toBe("the Student Representative Mail System");
    expect(signInContext("/dashboard?next=files.chemvault.science").supportPath).toBe(support);
    expect(signInContext(null)).toEqual({ returnTo: "/dashboard", productName: "", supportPath: support });
  });

  it.each([
    "https://app.chemvault.science/documents",
    "https://chemvault-app.pages.dev/",
    "https://preview.chemvault-app.pages.dev/auth/callback",
    "https://notify.chemvault.science/api/auth/me",
    "https://notify.chemvault.science/conversations/123",
    "https://notify.chemvault.science/updates?filter=test",
    "https://notify.chemvault.science/notifications#section",
    "https://notify.chemvault.science/updates?",
    "https://notify.chemvault.science/updates#",
    "https://notify.chemvault.science/other/../updates",
    "https://notify.chemvault.science:8443/",
    "https://name@notify.chemvault.science/",
    "https://notify.chemvault.science.outside.example/",
    "http://notify.chemvault.science/",
    "//outside.example/",
    "/\\outside.example/",
    "/%2Foutside.example/",
    "/x/..//outside.example/",
    "/\t/outside.example/",
    "https://file.chemvault.science.outside.example/",
    "https://file.chemvault.science:8443/",
    "https://name:secret@file.chemvault.science/",
    "https://files.chemvault.science@outside.example/",
    "https://file.chemvault.science/\nnext",
  ])("rejects malformed and untrusted destinations in both policies (%s)", target => {
    expect(sanitizeReturnTo(target)).toBe("/dashboard");
    expect(getSafeReturnTo(target)).toBe("/dashboard");
    expect(signInContext(target)).toEqual({ returnTo: "/dashboard", productName: "", supportPath: support });
  });
});
