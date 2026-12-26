import { AppleSignInButton } from "./AppleSignInButton";
import { OAuthSignInButton } from "./OAuthSignInButton";

export function OAuthButtonGroup({ returnTo = "/dashboard" }: { returnTo?: string }) {
  return (
    <div className="oauth-provider-grid">
      <AppleSignInButton returnTo={returnTo} label="Continue with Apple Account" />
      <OAuthSignInButton provider="google" returnTo={returnTo} />
      <OAuthSignInButton provider="github" returnTo={returnTo} />
      <OAuthSignInButton provider="microsoft" returnTo={returnTo} />
    </div>
  );
}
