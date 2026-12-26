import { FormEvent, useEffect, useState } from "react";
import { Eye, EyeOff, Fingerprint, KeyRound, Laptop, LogOut, Trash2, Unlink } from "lucide-react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { ApiClientError, apiRequest } from "../lib/api";
import { useAuth } from "../lib/auth";
import { passwordError } from "../lib/validators";
import { ConfirmDialog } from "../components/Modal";
import { useToast } from "../components/Toast";
import { ButtonSpinner, LoadingBlock, StatusBadge } from "../components/UiPrimitives";
import { AppleSignInButton } from "../components/AppleSignInButton";
import { OAuthSignInButton, type OAuthProvider } from "../components/OAuthSignInButton";

interface ExternalIdentity {
  provider: string;
  email: string;
  createdAt: string;
  updatedAt: string;
  canUnlink?: boolean;
}

const accountProviders: Array<{
  key: "apple" | OAuthProvider;
  label: string;
  description: string;
}> = [
  {
    key: "apple",
    label: "Apple Account",
    description: "Use Apple Account sign-in with the existing ChemVault account.",
  },
  {
    key: "google",
    label: "Google",
    description: "Use Google OAuth with only openid, email, and profile scopes.",
  },
  {
    key: "github",
    label: "GitHub",
    description: "Use GitHub OAuth without repository permissions.",
  },
  {
    key: "microsoft",
    label: "Microsoft",
    description: "Use Microsoft identity platform sign-in with openid, email, profile, and User.Read scopes.",
  },
];

export function SecuritySettings() {
  const { notify } = useToast();
  const { user, logout, setUser } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [deleteText, setDeleteText] = useState("");
  const [savingPassword, setSavingPassword] = useState(false);
  const [showPasswords, setShowPasswords] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [identities, setIdentities] = useState<ExternalIdentity[]>([]);
  const [unlinkingProvider, setUnlinkingProvider] = useState("");

  const [loadingIdentities, setLoadingIdentities] = useState(true);
  const [identityError, setIdentityError] = useState("");
  const [signingOut, setSigningOut] = useState(false);

  useEffect(() => {
    const sso = searchParams.get("sso");
    const provider = searchParams.get("apple") === "linked" ? "apple" : sso?.endsWith("_linked") ? sso.slice(0, -7) : undefined;
    void loadExternalIdentities(provider);
  }, [searchParams]);

  async function loadExternalIdentities(callbackProvider?: string) {
    setLoadingIdentities(true);
    setIdentityError("");
    try {
      const body = await apiRequest<{ identities: ExternalIdentity[] }>("/api/user/external-identities");
      setIdentities(body.identities);
      // A callback parameter alone does not establish a linked identity.
      const provider = accountProviders.find((item) => item.key === callbackProvider);
      if (provider && body.identities.some((item) => item.provider === callbackProvider)) {
        notify({ title: `${provider.label} linked`, tone: "success" });
      }
    } catch {
      setIdentityError("We could not verify your linked accounts. Check your connection and retry.");
    } finally {
      setLoadingIdentities(false);
    }
  }

  async function handleUnlink(provider: string) {
    setError("");
    setMessage("");
    try {
      setUnlinkingProvider(provider);
      await apiRequest<{ ok: true }>(`/api/user/external-identities/${provider}`, { method: "DELETE" });
      await loadExternalIdentities();
      const label = accountProviders.find((item) => item.key === provider)?.label || "External account";
      setMessage(`${label} unlinked.`);
      notify({ title: `${label} unlinked`, tone: "success" });
    } catch (err) {
      const message = err instanceof ApiClientError ? err.message : "External account unlink failed.";
      setError(message);
      notify({ title: "Unlink failed", description: message, tone: "error" });
    } finally {
      setUnlinkingProvider("");
    }
  }

  async function handlePassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setMessage("");
    setError("");
    const element = event.currentTarget;
    const form = new FormData(element);
    const currentPassword = String(form.get("currentPassword") || "");
    const newPassword = String(form.get("newPassword") || "");
    const confirmPassword = String(form.get("confirmPassword") || "");
    const strength = passwordError(newPassword);

    if (strength) return setError(strength);
    if (newPassword !== confirmPassword) return setError("New passwords do not match.");

    try {
      setSavingPassword(true);
      await apiRequest<{ ok: true }>("/api/user/password", {
        method: "PATCH",
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      element.reset();
      setShowPasswords(false);
      setMessage("Password updated.");
      notify({ title: "Password updated", tone: "success" });
    } catch (err) {
      const message = err instanceof ApiClientError ? err.message : "Password update failed.";
      setError(message);
      notify({ title: "Password update failed", description: message, tone: "error" });
    } finally {
      setSavingPassword(false);
    }
  }

  async function handleDelete() {
    if (deleteText !== "DELETE") return setError('Type "DELETE" before deleting the account.');

    try {
      setDeleting(true);
      const result = await apiRequest<{ ok: boolean; pending: boolean }>("/api/user/account", { method: "DELETE" });
      if (!result?.ok && !result?.pending) throw new Error("Unconfirmed deletion");
      notify({
        title: result.ok ? "Account deleted" : "Account deletion requested",
        description: result.pending ? "Some services have not confirmed deletion. This browser is signed out." : undefined,
        tone: "warning",
      });
      setUser(null);
      navigate("/", { replace: true });
    } catch (err) {
      const message = err instanceof ApiClientError ? err.message : "Account delete failed.";
      setError(message);
      notify({ title: "Account delete failed", description: message, tone: "error" });
    } finally {
      setDeleting(false);
      setConfirmDelete(false);
    }
  }

  async function handleSessionLogout() {
    setSigningOut(true);
    try {
      await logout();
      navigate("/login", { replace: true });
    } catch {
      setSigningOut(false);
      notify({ title: "Could not sign out", description: "Check your connection and try again.", tone: "error" });
    }
  }

  const identityByProvider = new Map(identities.map((identity) => [identity.provider, identity]));

  return (
    <section className="page-section">
      <div className="section-heading">
        <div>
          <h1>Security</h1>
          <p className="mt-2 text-slate-600">Manage your password, current session and linked sign-in methods.</p>
        </div>
      </div>
      {message ? <div role="status" className="alert-success">{message}</div> : null}
      {error ? <div role="alert" className="alert-error">{error}</div> : null}
      <div className="grid items-start gap-5 xl:grid-cols-[1.1fr_0.9fr]">
        <form className="settings-panel" onSubmit={handlePassword}>
          <div className="flex items-center gap-3">
            <div className="icon-tile">
              <KeyRound className="h-5 w-5" />
            </div>
            <h2 className="text-lg font-semibold text-slate-950">Change password</h2>
          </div>
          <label>
            Current password
            <input name="currentPassword" autoComplete="current-password" type={showPasswords ? "text" : "password"} required />
          </label>
          <label>
            New password
            <input name="newPassword" aria-describedby="password-help" autoComplete="new-password" minLength={8} type={showPasswords ? "text" : "password"} required />
            <span id="password-help" className="inline-help">At least 8 characters</span>
          </label>
          <label>
            Confirm new password
            <input name="confirmPassword" autoComplete="new-password" minLength={8} type={showPasswords ? "text" : "password"} required />
          </label>
          <div className="flex flex-wrap gap-2">
            <button className="secondary-button" type="button" aria-pressed={showPasswords} onClick={() => setShowPasswords((value) => !value)}>
              {showPasswords ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              {showPasswords ? "Hide passwords" : "Show passwords"}
            </button>
            <button className="primary-button" type="submit" disabled={savingPassword}>
              {savingPassword ? <ButtonSpinner label="Updating..." /> : "Update password"}
            </button>
          </div>
        </form>

        <div className="settings-panel">
          <div className="flex items-center gap-3">
            <div className="icon-tile">
              <Laptop className="h-5 w-5" />
            </div>
            <h2 className="text-lg font-semibold text-slate-950">Current session</h2>
          </div>
          <div>
            <p>Signed in on this browser as <strong>{user?.email}</strong>.</p>
            <p className="mt-2 text-slate-600">Signing out here does not end sessions on your other devices.</p>
          </div>
          <div>
            <button className="secondary-button" type="button" onClick={() => void handleSessionLogout()} disabled={signingOut}>
              {signingOut ? <ButtonSpinner label="Signing out…" /> : <><LogOut size={16} /> Sign out of this browser</>}
            </button>
          </div>
        </div>
      </div>

      <div className="settings-panel">
        <div className="flex items-center gap-3">
          <div className="icon-tile">
            <Fingerprint className="h-5 w-5" />
          </div>
          <div>
            <h2 className="text-lg font-semibold text-slate-950">Connected accounts</h2>
            <p className="text-sm text-slate-500">
              Bind third-party sign-in providers without changing ChemVault roles, permissions, or administrator status.
            </p>
          </div>
        </div>
        <div className="external-accounts-grid">
          {loadingIdentities ? <LoadingBlock label="Checking linked accounts…" /> : identityError ? (
            <div className="grid gap-3">
              <p className="alert-error" role="alert">{identityError}</p>
              <button type="button" className="secondary-button w-fit" onClick={() => void loadExternalIdentities()}>Retry</button>
            </div>
          ) : accountProviders.map((provider) => {
            const identity = identityByProvider.get(provider.key);
            return (
              <div className="external-identity-card" key={provider.key}>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="font-semibold text-slate-950">{provider.label}</p>
                    <StatusBadge value={identity ? "connected" : "not connected"} />
                  </div>
                  <p className="mt-1 text-sm text-slate-500">
                    {identity ? `Linked as ${identity.email}` : provider.description}
                  </p>
                  {identity?.canUnlink === false && <p className="inline-help mt-2">Add another sign-in method before unlinking this account.</p>}
                </div>
                {identity ? (
                  <button
                    className="secondary-button w-full sm:w-auto"
                    type="button"
                    onClick={() => void handleUnlink(provider.key)}
                    disabled={unlinkingProvider === provider.key || identity.canUnlink === false}
                    title={
                      identity.canUnlink === false
                        ? "Add a password or another provider before unlinking the last login method."
                        : `Unlink ${provider.label}`
                    }
                  >
                    {unlinkingProvider === provider.key ? (
                      <ButtonSpinner label="Unlinking..." />
                    ) : (
                      <>
                        <Unlink className="h-4 w-4" />
                        Unlink
                      </>
                    )}
                  </button>
                ) : (
                  <div className="w-full sm:w-72">
                    {provider.key === "apple" ? (
                      <AppleSignInButton mode="link" returnTo="/settings/security?sso=apple_linked" label="Bind Apple Account" />
                    ) : (
                      <OAuthSignInButton
                        provider={provider.key}
                        mode="link"
                        returnTo={`/settings/security?sso=${provider.key}_linked`}
                        label={`Bind ${provider.label}`}
                      />
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      <div className="danger-panel">
        <div>
          <h2>Delete account</h2>
          <p>Request permanent deletion of your account and linked service data. A deletion audit record is retained. This action cannot be undone.</p>
        </div>
        <div className="flex flex-col gap-3 sm:min-w-[280px]">
          <label>Type DELETE to confirm
            <input value={deleteText} autoComplete="off" onChange={(event) => setDeleteText(event.target.value)} />
          </label>
          <button className="danger-button justify-center" type="button" onClick={() => setConfirmDelete(true)} disabled={deleteText !== "DELETE"}>
            <Trash2 className="h-4 w-4" />
            Delete account
          </button>
        </div>
      </div>
      <ConfirmDialog
        open={confirmDelete}
        title="Delete this ChemVault account?"
        description="This signs you out and starts permanent deletion. Your account is deleted after the required services confirm completion."
        confirmLabel="Delete account"
        tone="danger"
        busy={deleting}
        onCancel={() => setConfirmDelete(false)}
        onConfirm={() => void handleDelete()}
      />
    </section>
  );
}
