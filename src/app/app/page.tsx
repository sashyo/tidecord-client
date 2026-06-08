"use client";

/**
 * Encrypted chat for the Discord channel passed via `?channel=<id>` (or, inside
 * a Discord Activity, from the Embedded SDK). Requires Tide auth; mounts
 * KeysProvider so the keypair bootstraps once for the whole view.
 *
 * Login preserves the return URL (this channel) so after signing in you land
 * straight back in the channel — not on the home page.
 */
import { useEffect, useState } from "react";
import { useTideCloak } from "@tidecloak/nextjs";
import { bootDiscord } from "@/lib/discord";
import { KeysProvider } from "@/components/providers/KeysProvider";
import { ChannelView } from "@/components/chat/ChannelView";

export const RETURN_URL_KEY = "tc:returnUrl";

export default function AppPage() {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { authenticated, isInitializing, login } = useTideCloak() as any;
  const [channelId, setChannelId] = useState<string | null>(null);
  const [resolving, setResolving] = useState(true);

  useEffect(() => {
    (async () => {
      try {
        const boot = await bootDiscord();
        const fromQuery = new URLSearchParams(window.location.search).get("channel");
        setChannelId(boot.sdk?.channelId ?? fromQuery);
      } catch {
        setChannelId(new URLSearchParams(window.location.search).get("channel"));
      } finally {
        setResolving(false);
      }
    })();
  }, []);

  const signIn = () => {
    // Stash where we are so /auth/redirect can return us to this channel.
    try {
      sessionStorage.setItem(RETURN_URL_KEY, window.location.pathname + window.location.search);
    } catch {}
    login?.();
  };

  if (isInitializing || resolving) {
    return (
      <main className="gate">
        <div className="spinner" />
      </main>
    );
  }

  if (!authenticated) {
    return (
      <main className="gate">
        <div className="gate-card">
          <div className="lock-xl">🔒</div>
          <h1>Tidecord</h1>
          <p className="sub">End-to-end encrypted Discord.</p>
          <button onClick={signIn} disabled={!login}>
            Continue with Tide
          </button>
        </div>
      </main>
    );
  }

  if (!channelId) {
    return (
      <main className="gate">
        <div className="gate-card">
          <h1>Tidecord</h1>
          <p className="sub">
            No channel selected — append <code>?channel=&lt;id&gt;</code> to the URL.
          </p>
        </div>
      </main>
    );
  }

  return (
    <KeysProvider>
      <ChannelView channelId={channelId} />
    </KeysProvider>
  );
}
