import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";

declare global {
  interface Window {
    turnstile?: {
      render: (
        container: HTMLElement,
        options: {
          sitekey: string;
          action?: string;
          appearance?: "always" | "execute" | "interaction-only";
          execution?: "render" | "execute";
          theme?: "light" | "dark" | "auto";
          callback?: (token: string) => void;
          "expired-callback"?: () => void;
          "error-callback"?: () => void;
        },
      ) => string;
      remove: (widgetId: string) => void;
      reset: (widgetId?: string) => void;
      execute: (container: HTMLElement | string) => void;
    };
  }
}

const turnstileScriptId = "cloudflare-turnstile-script";
const turnstileScriptSrc = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";

let scriptRequest: Promise<void> | undefined;

function loadTurnstileScript(): Promise<void> {
  if (window.turnstile) return Promise.resolve();
  if (scriptRequest) return scriptRequest;

  scriptRequest = new Promise<void>((resolve, reject) => {
    const script = document.createElement("script");
    script.id = turnstileScriptId;
    script.src = turnstileScriptSrc;
    script.async = true;
    script.defer = true;
    const fail = () => {
      clearTimeout(deadline);
      script.onload = script.onerror = null;
      script.remove();
      scriptRequest = undefined;
      reject(new Error("Turnstile failed to load."));
    };
    const deadline = window.setTimeout(fail, 15_000);
    script.onload = () => {
      if (!window.turnstile) return fail();
      clearTimeout(deadline);
      resolve();
    };
    script.onerror = fail;
    document.head.appendChild(script);
  });
  return scriptRequest;
}

export interface TurnstileWidgetHandle {
  execute: () => void;
  reset: () => void;
}

interface TurnstileWidgetProps {
  siteKey: string;
  action?: string;
  appearance?: "always" | "execute" | "interaction-only";
  execution?: "render" | "execute";
  className?: string;
  showStatus?: boolean;
  onVerify: (token: string) => void;
  onExpire: () => void;
  onError: () => void;
  onReady?: () => void;
}

export const TurnstileWidget = forwardRef<TurnstileWidgetHandle, TurnstileWidgetProps>(function TurnstileWidget(
  {
    siteKey,
    action,
    appearance = "always",
    execution = "render",
    className = "turnstile-panel",
    showStatus = true,
    onVerify,
    onExpire,
    onError,
    onReady,
  },
  ref,
) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const widgetIdRef = useRef<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useImperativeHandle(
    ref,
    () => ({
      execute: () => {
        if (!containerRef.current || !window.turnstile) {
          setFailed(true);
          onError();
          return;
        }
        window.turnstile.execute(containerRef.current);
      },
      reset: () => {
        if (widgetIdRef.current && window.turnstile) {
          window.turnstile.reset(widgetIdRef.current);
        }
      },
    }),
    [onError],
  );

  useEffect(() => {
    let cancelled = false;

    void loadTurnstileScript()
      .then(() => {
        if (cancelled || !containerRef.current || !window.turnstile) return;
        widgetIdRef.current = window.turnstile.render(containerRef.current, {
          sitekey: siteKey,
          action,
          appearance,
          execution,
          theme: "light",
          callback: (token) => {
            if (cancelled) return;
            setFailed(false);
            setLoading(false);
            onVerify(token);
          },
          "expired-callback": () => {
            if (!cancelled) onExpire();
          },
          "error-callback": () => {
            if (cancelled) return;
            setFailed(true);
            setLoading(false);
            onError();
          },
        });
        setLoading(false);
        onReady?.();
      })
      .catch(() => {
        if (cancelled) return;
        setFailed(true);
        setLoading(false);
        onError();
      });

    return () => {
      cancelled = true;
      if (widgetIdRef.current && window.turnstile) {
        window.turnstile.remove(widgetIdRef.current);
      }
      widgetIdRef.current = null;
    };
  }, [action, appearance, attempt, execution, onError, onExpire, onReady, onVerify, siteKey]);

  return (
    <div className={className}>
      <div ref={containerRef} className="turnstile-widget" />
      {showStatus && loading ? <p role="status">Loading verification…</p> : null}
      {failed ? (
        <>
          {showStatus ? <p className="turnstile-error" role="alert">Verification failed. Check your connection and retry here.</p> : null}
          <button
            className="secondary-button"
            type="button"
            onClick={() => {
              setLoading(true);
              setFailed(false);
              setAttempt((value) => value + 1);
            }}
          >
            Retry verification
          </button>
        </>
      ) : null}
    </div>
  );
});
