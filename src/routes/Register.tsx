import { FormEvent, useCallback, useEffect, useState } from "react";
import { UserPlus } from "lucide-react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { apiRequest } from "../lib/api";
import { accountError } from "../lib/accountRequest";
import { useAuth } from "../lib/auth";
import { isEmail, passwordError, required } from "../lib/validators";
import { PublicPage } from "../components/Suite";
import { ButtonSpinner } from "../components/UiPrimitives";
import { AgreementModal, type AgreementKind } from "../components/LegalAgreement";
import { TurnstileWidget } from "../components/TurnstileWidget";
import { OAuthButtonGroup } from "../components/OAuthButtonGroup";
import { navigateToReturnTo, signInContext } from "../lib/returnTo";

interface RegisterOptions {
  turnstile: {
    siteKey: string | null;
    required: boolean;
    action: string;
  };
}

const defaultRegisterOptions: RegisterOptions = {
  turnstile: { siteKey: null, required: true, action: "register_email" },
};

function normalizeRegisterOptions(options: RegisterOptions | null | undefined): RegisterOptions {
  const settings = options?.turnstile;
  if (typeof settings?.required !== "boolean" || settings.action !== "register_email") return defaultRegisterOptions;
  return { turnstile: { ...settings, siteKey: typeof settings.siteKey === "string" ? settings.siteKey.trim() : null } };
}

export function Register() {
  const { register, loading, user } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { returnTo, productName } = signInContext(searchParams.get("returnTo"));
  const returnToQuery = `?returnTo=${encodeURIComponent(returnTo)}`;
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [agreementOpen, setAgreementOpen] = useState<AgreementKind | null>(null);
  const [turnstileToken, setTurnstileToken] = useState("");
  const [turnstileResetKey, setTurnstileResetKey] = useState(0);
  const [checkingOptions, setCheckingOptions] = useState(true);
  const [optionsAttempt, setOptionsAttempt] = useState(0);
  const [registerOptions, setRegisterOptions] = useState<RegisterOptions>(defaultRegisterOptions);

  // A verified session drives the redirect for both form and existing sign-ins.
  useEffect(() => {
    if (!loading && user) {
      navigateToReturnTo(returnTo, navigate);
    }
  }, [loading, navigate, returnTo, user]);

  useEffect(() => {
    let current = true;
    void apiRequest<RegisterOptions>("/api/auth/register-options", { signal: AbortSignal.timeout(15_000) })
      .then(normalizeRegisterOptions)
      .catch(() => defaultRegisterOptions)
      .then((options) => {
        if (!current) return;
        setRegisterOptions(options);
        setCheckingOptions(false);
      });
    return () => { current = false; };
  }, [optionsAttempt]);

  const resetTurnstile = useCallback(() => {
    setTurnstileToken("");
    setTurnstileResetKey((value) => value + 1);
  }, []);

  const handleTurnstileVerify = useCallback((token: string) => {
    setTurnstileToken(token);
  }, []);

  const handleTurnstileError = useCallback(() => {
    setTurnstileToken("");
  }, []);

  const emailRegistrationUnavailable = registerOptions.turnstile.required && !registerOptions.turnstile.siteKey;

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (checkingOptions || emailRegistrationUnavailable || busy || loading) return;
    setError("");
    const form = new FormData(event.currentTarget);
    const name = String(form.get("name") || "");
    const email = String(form.get("email") || "");
    const password = String(form.get("password") || "");
    const confirmPassword = String(form.get("confirmPassword") || "");
    const terms = form.get("terms") === "on";

    const nameRequired = required(name, "Name");
    if (nameRequired) return setError(nameRequired);
    if (!isEmail(email)) return setError("Enter a valid email address.");
    const passwordMessage = passwordError(password);
    if (passwordMessage) return setError(passwordMessage);
    if (password !== confirmPassword) return setError("Passwords do not match.");
    if (!terms) return setError("You must agree to the Terms of Service and Privacy Policy.");
    if (registerOptions.turnstile.required && !turnstileToken) {
      return setError("Complete the Cloudflare verification before creating an account.");
    }

    setBusy(true);
    try {
      await register({
        name,
        email,
        password,
        institution: String(form.get("institution") || ""),
        fieldOfInterest: String(form.get("fieldOfInterest") || ""),
        turnstileToken,
      });
    } catch (err) {
      setError(accountError(err, "register"));
      resetTurnstile();
    } finally {
      setBusy(false);
    }
  }

  return (
    <PublicPage className="auth-page" next={returnToQuery}>
      <section className="auth-card auth-card-wide">
        <header className="auth-heading">
          <h1>Create account</h1>
          <p>{productName ? `Create a ChemVault account to continue to ${productName}.` : "Use your email or a sign-in provider to set up your ChemVault profile."}</p>
        </header>
        <div className="auth-grid">
          <form className="auth-fields" onSubmit={handleSubmit} aria-busy={busy}>
            <div className="form-grid">
              <label>
                Name
                <input name="name" autoComplete="name" required />
              </label>
              <label>
                Email
                <input name="email" autoComplete="email" type="email" required />
              </label>
              <label>
                Password
                <input name="password" autoComplete="new-password" minLength={8} type="password" aria-describedby="password-hint" required />
                <span id="password-hint" className="inline-help">At least 8 characters</span>
              </label>
              <label>
                Confirm password
                <input name="confirmPassword" autoComplete="new-password" minLength={8} type="password" required />
              </label>
              <label>
                Institution (optional)
                <input name="institution" autoComplete="organization" />
              </label>
              <label>
                Field of interest (optional)
                <select name="fieldOfInterest">
                  <option value="">Select field</option>
                  <option>Chemistry</option>
                  <option>Computer Science</option>
                  <option>Biology</option>
                  <option>Materials Science</option>
                  <option>Pharmaceutical Science</option>
                </select>
              </label>
            </div>
            <div className="checkbox-label">
              <input id="terms" name="terms" type="checkbox" aria-labelledby="agreement-label" />
              <span id="agreement-label">
                <label htmlFor="terms">I agree to the </label>
                <button className="legal-inline-link" type="button" onClick={() => setAgreementOpen("terms")}>Terms of Service</button>
                {" "}and{" "}
                <button className="legal-inline-link" type="button" onClick={() => setAgreementOpen("privacy")}>Privacy Policy</button>.
              </span>
            </div>
            {checkingOptions ? <p role="status" className="inline-help">Checking registration options…</p> : registerOptions.turnstile.required ? (
              registerOptions.turnstile.siteKey ? (
                <TurnstileWidget
                  key={turnstileResetKey}
                  siteKey={registerOptions.turnstile.siteKey}
                  action={registerOptions.turnstile.action}
                  onVerify={handleTurnstileVerify}
                  onExpire={resetTurnstile}
                  onError={handleTurnstileError}
                />
              ) : (
                <div className="alert-error" role="alert">
                  <p>We couldn’t load email verification. Your entries are still here. Check your connection or choose another sign-in method.</p>
                  <button
                    type="button"
                    className="secondary-button"
                    onClick={() => {
                      setCheckingOptions(true);
                      setOptionsAttempt((value) => value + 1);
                    }}
                  >
                    Retry verification
                  </button>
                </div>
              )
            ) : (
              <p className="inline-help">Local development · Cloudflare verification is not required.</p>
            )}
            {error ? <div className="alert-error" role="alert">{error}</div> : null}
            <button className="primary-button" disabled={busy || checkingOptions || emailRegistrationUnavailable || loading} type="submit">
              {busy ? (
                <ButtonSpinner label="Creating account..." />
              ) : (
                <>
                  <UserPlus className="h-4 w-4" />
                  Create account
                </>
              )}
            </button>
            <p className="auth-alternative">
              Already registered? <Link to={`/login${returnToQuery}`}>Sign in</Link>
            </p>
          </form>
          <fieldset className="provider-options" disabled={busy || loading}>
            <legend>Other ways to join</legend>
            <OAuthButtonGroup returnTo={returnTo} />
            <p className="auth-terms">
              Continuing with a provider creates or signs in to your account. You agree to
              the <Link to="/terms">Terms of Service</Link> and acknowledge the <Link to="/privacy">Privacy Policy</Link>.
            </p>
          </fieldset>
        </div>
      </section>
      {agreementOpen ? (
        <AgreementModal kind={agreementOpen} open={Boolean(agreementOpen)} onClose={() => setAgreementOpen(null)} />
      ) : null}
    </PublicPage>
  );
}
