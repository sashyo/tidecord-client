"use client";

/**
 * OIDC / DPoP callback landing page.
 *
 * TideCloak redirects the browser to `/auth/redirect?code=…&state=…`. The
 * TideCloakProvider (@tidecloak/nextjs 0.14.x) completes the token exchange
 * (and DPoP proof) on mount; this page waits for it to finish, then sends the
 * user back to where they were (the channel stashed before login).
 *
 * Without this route the popup lands on Next's 404 and you get
 * "Popup DPoP verification failed to load". (canon: redirect-handler, AP-REDIR-01)
 */
import { useTideCloak } from "@tidecloak/nextjs";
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
function pickDestination(): string {
  try {
    const stashed = sessionStorage.getItem(RETURN_URL_KEY);
    if (stashed) {
      sessionStorage.removeItem(RETURN_URL_KEY);
      return stashed;
    }
  } catch {}
  return "/";
}

function RedirectHandler() {
  const { authenticated, isInitializing } = useTideCloak();

  useEffect(() => {
    if (isInitializing) return;
    const params = new URLSearchParams(window.location.search);
    // Direct hit with no OIDC params (e.g. manual navigation) — bounce home.
    if (!params.has("code") && !params.has("error")) {
      window.location.assign("/");
      return;
    }
    window.location.assign(authenticated ? pickDestination() : "/");
  }, [authenticated, isInitializing]);

  return center(isInitializing ? "Completing login…" : "Redirecting…");
}

export default function AuthRedirectPage() {
  // Defer to client so the TideCloak hook never runs during SSR (no window).
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  if (!mounted) return center("Loading…");
  return <RedirectHandler />;
}
