import { FormEvent, useEffect, useState } from "react";
import { ArrowRight, ExternalLink } from "lucide-react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { accountError } from "../lib/accountRequest";
import { useAuth } from "../lib/auth";
import { isEmail, required } from "../lib/validators";
import { PublicPage } from "../components/Suite";
import { ButtonSpinner } from "../components/UiPrimitives";
import { MailSsoButton } from "../components/MailSsoButton";
import { Modal } from "../components/Modal";
import { OAuthButtonGroup } from "../components/OAuthButtonGroup";
import { navigateToReturnTo, signInContext } from "../lib/returnTo";

export function Login() {
  const { login, loading, user } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const { returnTo: from, productName, supportPath } = signInContext(
    searchParams.get("returnTo") || (location.state as { from?: string } | null)?.from,
  );
  const returnToQuery = `?returnTo=${encodeURIComponent(from)}`;
  const ssoMessage = getSsoMessage(searchParams.get("sso"));

  // A verified session drives the redirect for both form and existing sign-ins.
  useEffect(() => {
    if (!loading && user) {
      navigateToReturnTo(from, navigate);
    }
  }, [from, loading, navigate, user]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || loading) return;
    setError("");
    const form = new FormData(event.currentTarget);
    const email = String(form.get("email") || "");
    const password = String(form.get("password") || "");

    if (!isEmail(email)) return setError("Enter a valid email address.");
    const passwordRequired = required(password, "Password");
    if (passwordRequired) return setError(passwordRequired);

    setBusy(true);
    try {
      await login({ email, password });
    } catch (err) {
      setError(accountError(err, "login"));
      setBusy(false);
    }
  }

  return (
    <PublicPage className="auth-page" next={returnToQuery}>
      <section className="auth-card">
        <header className="auth-heading">
          <h1>Sign in</h1>
          <p>{productName ? `Sign in to continue to ${productName}.` : "Use your ChemVault account to continue."}</p>
        </header>
        {ssoMessage ? <div className="alert-info" role="status">{ssoMessage}</div> : null}
        <div className="auth-grid">
          <form className="auth-fields" onSubmit={handleSubmit} aria-busy={busy}>
            <label>
              Email
              <input name="email" autoComplete="email" type="email" required />
            </label>
            <div className="password-entry">
              <label htmlFor="login-password">Password</label>
              <input id="login-password" name="password" autoComplete="current-password" type="password" required />
              <button
                type="button"
                className="password-help"
                aria-haspopup="dialog"
                disabled={busy}
                onClick={(event) => {
                  event.currentTarget.focus();
                  setHelpOpen(true);
                }}
              >
                Password help
              </button>
            </div>
            {loading ? <p role="status" className="inline-help">Checking your session…</p> : null}
            {error ? <div className="alert-error" role="alert">{error}</div> : null}
            <button className="primary-button" disabled={busy || loading} type="submit">
              {busy ? <ButtonSpinner label="Signing in…" /> : <>Sign in <ArrowRight size={16} /></>}
            </button>
            <p className="auth-alternative">
              New to ChemVault? <Link to={`/register${returnToQuery}`}>Create account</Link>
            </p>
          </form>
          <fieldset className="provider-options" disabled={busy || loading}>
            <legend>Other ways to sign in</legend>
            <MailSsoButton returnTo={from} />
            <OAuthButtonGroup returnTo={from} />
          </fieldset>
        </div>
        <p className="auth-terms">
          By continuing, you agree to the <Link to="/terms">Terms of Service</Link> and acknowledge
          the <Link to="/privacy">Privacy Policy</Link>.
        </p>
      </section>
      <Modal
        open={helpOpen}
        onClose={() => setHelpOpen(false)}
        size="sm"
        title="Get help signing in"
        description={productName ? `You’re signing in to ${productName}. Reset links aren’t available.` : "Reset links aren’t available. Changing your password requires your current one."}
        footer={
          <>
            <button type="button" className="secondary-button" onClick={() => setHelpOpen(false)}>
              Back to sign in
            </button>
            <a
              className="primary-button"
              href={`https://chemvault.science${supportPath}`}
              data-cv-link="main"
              data-cv-path={supportPath}
              target="_blank"
              rel="noopener noreferrer"
              referrerPolicy="no-referrer"
            >
              Open support form <ExternalLink size={16} aria-hidden="true" />
            </a>
          </>
        }
      >
        <div className="account-access-help">
          <section>
            <h3>Already linked an account?</h3>
            <p>Go back to “Other ways to sign in” and choose that provider.</p>
          </section>
          <section>
            <h3>Forgot your password?</h3>
            <p>The support form opens in a new tab. Describe the problem, use an email you can access and keep your ticket number to check replies.</p>
          </section>
          <p>Never share passwords, verification codes or sign-in links.</p>
        </div>
      </Modal>
    </PublicPage>
  );
}

function getSsoMessage(reason: string | null): string {
  if (!reason) return "";
  if (reason === "mail_not_configured") {
    return "ChemVault Mail sign-in is unavailable. Try another sign-in method.";
  }

  const [provider, ...rest] = reason.split("_");
  const providerName =
    provider === "apple"
      ? "Apple Account"
      : provider === "google"
        ? "Google"
        : provider === "microsoft"
          ? "Microsoft"
          : provider === "github"
            ? "GitHub"
            : "OAuth";
  const code = rest.join("_");

  if (code === "not_configured") return `${providerName} sign-in is unavailable. Try another sign-in method.`;
  if (code === "invalid_state") return `${providerName} login was blocked because the OAuth state was invalid or expired. Please try again.`;
  if (code === "missing_email") return `${providerName} did not provide an email address. Please use another sign-in method.`;
  if (code === "email_not_verified") return `${providerName} did not provide a verified email address. Please verify it with the provider first.`;
  if (code === "account_linked") return `This ${providerName} account is already linked to another ChemVault user.`;
  if (code === "failed") return `${providerName} login could not be completed. Please try again or use email login.`;
  return "Third-party sign-in could not be completed. Please try again or use email login.";
}
