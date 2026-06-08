"use client";

/**
 * Landing / login. Signed-out users see "Continue with Tide"; signed-in users
 * are sent to the channel picker (/app).
 */
import { useEffect } from "react";
import { useTideCloak } from "@tidecloak/nextjs";

const RETURN_URL_KEY = "tc:returnUrl";

export default function Home() {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { authenticated, isInitializing, login } = useTideCloak() as any;

  useEffect(() => {
    if (!isInitializing && authenticated) window.location.assign("/app");
  }, [authenticated, isInitializing]);

  const signIn = () => {
    try {
      sessionStorage.setItem(RETURN_URL_KEY, "/app");
    } catch {}
    login?.();
  };

  if (isInitializing || authenticated) {
    return (
      <main className="gate">
        <div className="spinner" />
      </main>
    );
  }

  return (
    <main className="gate">
      <div className="gate-card">
        <div className="lock-xl">🔒</div>
        <h1>Tidecord</h1>
        <p className="sub">End-to-end encrypted chat for Discord, secured by Tide.</p>
        <button onClick={signIn} disabled={!login}>
          Continue with Tide
        </button>
      </div>
    </main>
  );
}
