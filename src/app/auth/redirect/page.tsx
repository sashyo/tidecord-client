"use client";

/**
 * OIDC / DPoP callback handler.
 *
 * TideCloak (and the DPoP verification popup) redirect the browser to the
 * client's configured `redirectUri` — `/auth/redirect` — with `?code=…&state=…`.
 * The SDK's `useAuthCallback` reads those params, completes the token exchange
 * (and DPoP proof), then we send the user on.
 *
 * Without this route the popup lands on Next's 404 and you get
 * "Popup DPoP verification failed to load". (canon: redirect-handler, AP-REDIR-01)
 */
import { useAuthCallback } from "@tidecloak/nextjs";
import { useEffect, useState } from "react";

function center(children: React.ReactNode) {
  return (
    <main style={{ display: "flex", minHeight: "100vh", alignItems: "center", justifyContent: "center" }}>
      <p className="sub">{children}</p>
    </main>
  );
}

const RETURN_URL_KEY = "tc:returnUrl";

/** Prefer the URL we stashed before login (the channel) so we return there. */
function pickDestination(sdkReturnUrl?: string | null): string {
  try {
    const stashed = sessionStorage.getItem(RETURN_URL_KEY);
    if (stashed) {
      sessionStorage.removeItem(RETURN_URL_KEY);
      return stashed;
    }
  } catch {}
  return sdkReturnUrl || "/";
}

function RedirectHandler() {
  const { isProcessing, isSuccess, error } = useAuthCallback({
    onSuccess: (returnUrl) => {
      window.location.assign(pickDestination(returnUrl));
    },
    onError: () => {
      window.location.assign("/");
    },
    onMissingVerifierRedirectTo: "/",
  });

  useEffect(() => {
    // Direct hit with no OIDC params (e.g. manual navigation) — bounce home.
    const params = new URLSearchParams(window.location.search);
    if (!params.has("code") && !params.has("error")) {
      window.location.assign("/");
    }
  }, []);

  if (error) return center(`Authentication failed: ${error.message}`);
  return center(isProcessing ? "Completing login…" : isSuccess ? "Redirecting…" : "Loading…");
}

export default function AuthRedirectPage() {
  // Defer to client so useAuthCallback never runs during SSR (no window).
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  if (!mounted) return center("Loading…");
  return <RedirectHandler />;
}
