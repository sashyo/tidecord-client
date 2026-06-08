"use client";

/**
 * ChannelView — orchestrates one secure channel.
 *
 * Bootstrap (eventual-consistency membership):
 *   1. enroll self (POST members) once the keypair is ready
 *   2. if I already hold the epoch → reconcile() (wrap it for any newly-enrolled
 *      members) and start chatting
 *   3. else if no epoch exists yet → I'm first: createEpoch() for all enrolled
 *   4. else (epoch exists but not wrapped for me) → wait + poll until an existing
 *      member's reconcile wraps it for me
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useTideCloak } from "@tidecloak/nextjs";
import { useKeys } from "@/components/providers/KeysProvider";
import { useChannelKey } from "@/hooks/useChannelKey";
import { useMessages } from "@/hooks/useMessages";
import { MessageList } from "./MessageList";
import { MessageInput } from "./MessageInput";

type Phase = "init" | "waiting" | "ready" | "error";

export function ChannelView({ channelId }: { channelId: string }) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { token, logout } = useTideCloak() as any;
  const { ready: keysReady, error: keysError } = useKeys();
  const ck = useChannelKey(channelId);
  const { messages, error: msgError, send } = useMessages(channelId, {
    epochKey: ck.epochKey,
    version: ck.version,
    getEpoch: ck.getEpoch,
  });
  const [rotating, setRotating] = useState(false);

  const [phase, setPhase] = useState<Phase>("init");
  const [note, setNote] = useState("setting up your keys…");
  const bootstrapping = useRef(false);

  const enroll = useCallback(async () => {
    const res = await fetch(`/api/channels/${channelId}/members`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) throw new Error(`enroll ${res.status}`);
  }, [channelId, token]);

  const getMembers = useCallback(async (): Promise<string[]> => {
    const res = await fetch(`/api/channels/${channelId}/members`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) throw new Error(`members ${res.status}`);
    return (await res.json()).members;
  }, [channelId, token]);

  // Bootstrap once keys + epoch state are loaded.
  useEffect(() => {
    if (!keysReady || !token || !ck.ready) return;
    if (bootstrapping.current) return;
    bootstrapping.current = true;

    (async () => {
      try {
        await enroll();

        if (ck.epochKey) {
          setNote("granting access to new members…");
          await ck.reconcile().catch(() => {});
          setPhase("ready");
        } else if (!ck.exists) {
          setNote("creating channel key (you're first here)…");
          const members = await getMembers();
          await ck.createEpoch(members);
          setPhase("ready");
        } else {
          setNote("waiting for a member to grant you access…");
          setPhase("waiting");
        }
      } catch (e) {
        setNote((e as Error).message);
        setPhase("error");
      } finally {
        bootstrapping.current = false;
      }
    })();
    // Re-run when epoch availability changes (e.g. a wrap arrives while waiting).
  }, [keysReady, token, ck.ready, ck.epochKey, ck.exists, enroll, getMembers, ck]);

  // While waiting for access, poll for our wrap to appear.
  useEffect(() => {
    if (phase !== "waiting") return;
    const t = setInterval(() => void ck.reload(), 4000);
    return () => clearInterval(t);
  }, [phase, ck]);

  const rotateKey = async () => {
    if (rotating || !ck.epochKey) return;
    setRotating(true);
    try {
      const members = await getMembers(); // re-key for everyone currently enrolled
      await ck.rotate(members);
    } catch (e) {
      console.error("rotate failed", e);
    } finally {
      setRotating(false);
    }
  };

  if (keysError) {
    return <div className="state err">Key setup failed: {keysError}</div>;
  }

  return (
    <div className="channel">
      <header className="channel-head">
        <span className="lock">🔒</span>
        <span className="channel-name">channel {channelId}</span>
        <span className="channel-meta">epoch v{ck.version}</span>
        <button
          className="ghost"
          style={{ marginLeft: 8, padding: "4px 10px", fontSize: 12 }}
          onClick={rotateKey}
          disabled={!ck.epochKey || rotating}
          title="Generate a new channel key and re-wrap it for all current members"
        >
          {rotating ? "Rotating…" : "Rotate key"}
        </button>
        <button
          className="ghost"
          style={{ marginLeft: 8, padding: "4px 10px", fontSize: 12 }}
          onClick={() => logout?.()}
          disabled={!logout}
        >
          Sign out
        </button>
      </header>

      {phase !== "ready" && <div className={`state ${phase}`}>{note}</div>}
      {msgError && <div className="state err">stream: {msgError}</div>}

      <MessageList messages={messages} />
      <MessageInput disabled={!ck.epochKey} onSend={send} />
    </div>
  );
}
