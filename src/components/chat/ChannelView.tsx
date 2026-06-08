"use client";
import { apiFetch } from "@/lib/api";

/**
 * ChannelView — one secure channel, with EXPLICIT access control.
 *
 * No auto-enrolment and no auto key-granting. Opening a channel never gives you
 * the key. Flow:
 *   • channel not secured yet → a Create button makes you the founder.
 *   • you're a member        → chat, plus a "Requests" panel to grant others.
 *   • you're not a member    → a Request-access button; an existing member must
 *                              explicitly grant you before you can read/send.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useTideCloak } from "@tidecloak/nextjs";
import { useKeys } from "@/components/providers/KeysProvider";
import { useChannelKey } from "@/hooks/useChannelKey";
import { useMessages } from "@/hooks/useMessages";
import { MessageList } from "./MessageList";
import { MessageInput } from "./MessageInput";

/** Read `sub` from the JWT (client-side only). */
function jwtSub(token?: string): string | null {
  if (!token) return null;
  try {
    const part = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    const json = JSON.parse(
      decodeURIComponent(
        atob(part)
          .split("")
          .map((c) => "%" + c.charCodeAt(0).toString(16).padStart(2, "0"))
          .join(""),
      ),
    );
    return json.sub ?? null;
  } catch {
    return null;
  }
}

interface PendingRequest {
  tideSub: string;
  username: string | null;
}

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

  const [busy, setBusy] = useState<string | null>(null); // label of in-flight action
  const [requested, setRequested] = useState(false);
  const [requests, setRequests] = useState<PendingRequest[]>([]);
  const [members, setMembers] = useState<PendingRequest[]>([]);
  const [granting, setGranting] = useState<string | null>(null);
  const authHeader = { Authorization: `Bearer ${token}` };

  const isMember = Boolean(ck.epochKey);

  // ── Members: load + poll pending access requests ──────────────────────────
  const loadRequests = useCallback(async () => {
    if (!token) return;
    const [rRes, mRes] = await Promise.all([
      apiFetch(`/api/channels/${channelId}/requests`, { headers: authHeader }),
      apiFetch(`/api/channels/${channelId}/members`, { headers: authHeader }),
    ]);
    if (rRes.ok) setRequests((await rRes.json()).requests ?? []);
    if (mRes.ok) setMembers((await mRes.json()).members ?? []);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [channelId, token]);

  useEffect(() => {
    if (!isMember) return;
    void loadRequests();
    const t = setInterval(loadRequests, 5000);
    return () => clearInterval(t);
  }, [isMember, loadRequests]);

  // ── Non-members: poll for access being granted ────────────────────────────
  useEffect(() => {
    if (!requested || isMember) return;
    const t = setInterval(() => void ck.reload(), 4000);
    return () => clearInterval(t);
  }, [requested, isMember, ck]);

  // ── Actions ───────────────────────────────────────────────────────────────
  const createSecure = async () => {
    const sub = jwtSub(token);
    if (!sub) return;
    setBusy("create");
    try {
      await ck.createEpoch([sub]); // founder: wrap only for self
    } catch (e) {
      console.error("create failed", e);
    } finally {
      setBusy(null);
    }
  };

  const requestAccess = async () => {
    setBusy("request");
    try {
      const res = await apiFetch(`/api/channels/${channelId}/requests`, {
        method: "POST",
        headers: authHeader,
      });
      if (res.ok) setRequested(true);
      else console.error("request failed", await res.text().catch(() => ""));
    } finally {
      setBusy(null);
    }
  };

  const grant = async (sub: string) => {
    setGranting(sub);
    try {
      await ck.grantAccess(sub);
      await loadRequests();
    } catch (e) {
      console.error("grant failed", e);
    } finally {
      setGranting(null);
    }
  };

  const rotateKey = async () => {
    if (!ck.epochKey) return;
    setBusy("rotate");
    try {
      const res = await apiFetch(`/api/channels/${channelId}/members`, { headers: authHeader });
      const members: PendingRequest[] = res.ok ? (await res.json()).members : [];
      await ck.rotate(members.map((m) => m.tideSub));
    } catch (e) {
      console.error("rotate failed", e);
    } finally {
      setBusy(null);
    }
  };

  if (keysError) return <div className="state err">Key setup failed: {keysError}</div>;
  if (!keysReady || !ck.ready) return <div className="state">setting up your keys…</div>;

  // ── Not a member ──────────────────────────────────────────────────────────
  if (!isMember) {
    return (
      <main className="gate">
        <div className="gate-card">
          <div className="lock-xl">🔒</div>
          {!ck.exists ? (
            <>
              <h1>Secure this channel</h1>
              <p className="sub">No encryption here yet. Create the channel key to start.</p>
              <button onClick={createSecure} disabled={busy === "create"}>
                {busy === "create" ? "Creating…" : "Create secure channel"}
              </button>
            </>
          ) : requested ? (
            <>
              <h1>Access requested</h1>
              <p className="sub">Waiting for a member to grant you access…</p>
              <div className="spinner" style={{ margin: "8px auto 0" }} />
            </>
          ) : (
            <>
              <h1>No access</h1>
              <p className="sub">You need a member to grant you the channel key.</p>
              <button onClick={requestAccess} disabled={busy === "request"}>
                {busy === "request" ? "Requesting…" : "Request access"}
              </button>
            </>
          )}
          <div style={{ marginTop: 14 }}>
            <button
              className="ghost"
              style={{ padding: "6px 12px", fontSize: 12 }}
              onClick={() => logout?.()}
              disabled={!logout}
            >
              Sign out
            </button>
          </div>
        </div>
      </main>
    );
  }

  // ── Member view (Discord-style: chat + right member sidebar) ───────────────
  const initial = (name: string | null, sub: string) =>
    (name || sub).trim().charAt(0).toUpperCase() || "?";

  return (
    <div className="channel-layout">
      <div className="channel">
        <header className="channel-head">
          <span className="lock">🔒</span>
          <span className="channel-name">channel {channelId}</span>
          <span className="channel-meta">epoch v{ck.version}</span>
          <button
            className="ghost"
            style={{ marginLeft: 8, padding: "4px 10px", fontSize: 12 }}
            onClick={rotateKey}
            disabled={busy === "rotate"}
            title="New channel key, re-wrapped for current members"
          >
            {busy === "rotate" ? "Rotating…" : "Rotate key"}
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

        {msgError && <div className="state err">stream: {msgError}</div>}

        <MessageList messages={messages} />
        <MessageInput disabled={!ck.epochKey} onSend={send} />
      </div>

      <aside className="memberbar">
        <div className="memberbar-section">Members — {members.length}</div>
        {members.map((m) => (
          <div key={m.tideSub} className="member-row" title="holds the channel key">
            <span className="avatar">{initial(m.username, m.tideSub)}</span>
            <span className="member-name">{m.username || m.tideSub.slice(0, 12) + "…"}</span>
            <span className="key-badge">🔑</span>
          </div>
        ))}

        {requests.length > 0 && (
          <>
            <div className="memberbar-section">Pending — {requests.length}</div>
            {requests.map((r) => (
              <div key={r.tideSub} className="member-row pending">
                <span className="avatar pending">{initial(r.username, r.tideSub)}</span>
                <span className="member-name">{r.username || r.tideSub.slice(0, 12) + "…"}</span>
                <button
                  className="grant-btn"
                  onClick={() => grant(r.tideSub)}
                  disabled={granting === r.tideSub}
                >
                  {granting === r.tideSub ? "…" : "Grant"}
                </button>
              </div>
            ))}
          </>
        )}
      </aside>
    </div>
  );
}
