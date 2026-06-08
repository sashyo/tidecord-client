"use client";
import { apiFetch } from "@/lib/api";

/**
 * useMessages — load + live-stream + decrypt a channel's messages, and send.
 *
 * Wire format posted to Discord:  "<version>|<base64(iv‖ct)>"
 *   - version  → which channel epoch the message was encrypted under, so it stays
 *                decryptable after a key rotation.
 *   - ciphertext → AES-GCM of {a: senderTideName, t: text}. The author rides
 *                inside the ciphertext, so Discord only sees the bot name; the
 *                real sender name is shown only in the client.
 * Legacy messages with no "version|" prefix are decrypted with the current epoch.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useTideCloak } from "@tidecloak/nextjs";
import { encryptMessage, decryptMessage } from "@/lib/crypto";

export interface ChatMessage {
  id: string;
  author: string;
  body: string; // decrypted, or a placeholder
  timestamp: string;
  decrypted: boolean;
}

interface RawMessage {
  id: string;
  author: string;
  content: string; // "version|ct" or legacy "ct"
  timestamp: string;
}

export interface ChannelKey {
  epochKey: CryptoKey | null;
  version: number;
  getEpoch: (version: number) => Promise<CryptoKey | null>;
}

const LOCKED = "🔒 can't decrypt";

/** Read a claim from the JWT payload without verifying (client-side display only). */
function jwtClaim(token: string | undefined, key: string): string | undefined {
  if (!token) return undefined;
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
    return json[key];
  } catch {
    return undefined;
  }
}

/** Split "version|ct" → [version, ct]; legacy "ct" → [null, ct]. */
function parseWire(content: string): { version: number | null; ct: string } {
  const bar = content.indexOf("|");
  if (bar > 0 && /^\d+$/.test(content.slice(0, bar))) {
    return { version: Number(content.slice(0, bar)), ct: content.slice(bar + 1) };
  }
  return { version: null, ct: content };
}

export function useMessages(
  channelId: string | null,
  key: ChannelKey,
  profile?: { username?: string },
) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { token } = useTideCloak() as any;
  const { epochKey, version, getEpoch } = key;
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const seen = useRef<Set<string>>(new Set());

  const decrypt = useCallback(
    async (m: RawMessage): Promise<ChatMessage> => {
      const { version: v, ct } = parseWire(m.content);

      // Versions to try: the tagged one first, then every version from current
      // down to 1 (covers untagged legacy messages and any mismatch). AES-GCM
      // auth-tag failure throws, so a wrong key just falls through to the next.
      const versions: number[] = [];
      if (v != null) versions.push(v);
      for (let i = version; i >= 1; i--) if (!versions.includes(i)) versions.push(i);

      for (const ver of versions) {
        const ek = ver === version ? epochKey : await getEpoch(ver);
        if (!ek) continue;
        try {
          const pt = await decryptMessage(ek, ct);
          let author = m.author;
          let body = pt;
          try {
            const o = JSON.parse(pt);
            if (o && typeof o === "object" && typeof o.t === "string") {
              author = o.a || m.author;
              body = o.t;
            }
          } catch {
            /* legacy plain-text message */
          }
          return { id: m.id, author, body, timestamp: m.timestamp, decrypted: true };
        } catch {
          /* wrong epoch for this message — try the next version */
        }
      }
      return { id: m.id, author: m.author, body: LOCKED, timestamp: m.timestamp, decrypted: false };
    },
    [epochKey, version, getEpoch],
  );

  // History
  useEffect(() => {
    if (!channelId || !token || !epochKey) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    (async () => {
      try {
        const res = await apiFetch(`/api/channels/${channelId}/messages?limit=50`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!res.ok) throw new Error(`messages GET ${res.status}`);
        const { messages: raw }: { messages: RawMessage[] } = await res.json();
        const decoded = await Promise.all(raw.map(decrypt));
        if (cancelled) return;
        seen.current = new Set(decoded.map((m) => m.id));
        setMessages(decoded);
      } catch (e) {
        if (!cancelled) setError((e as Error).message);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [channelId, token, epochKey, decrypt]);

  // Live stream
  useEffect(() => {
    if (!channelId || !token || !epochKey) return;
    const es = new EventSource(
      `/api/channels/${channelId}/stream?token=${encodeURIComponent(token)}`,
    );
    es.addEventListener("message", (ev) => {
      const raw: RawMessage = JSON.parse((ev as MessageEvent).data);
      if (seen.current.has(raw.id)) return;
      seen.current.add(raw.id);
      decrypt(raw).then((m) =>
        setMessages((prev) => [...prev, m].sort((a, b) => a.timestamp.localeCompare(b.timestamp))),
      );
    });
    es.onerror = () => {
      /* EventSource auto-reconnects */
    };
    return () => es.close();
  }, [channelId, token, epochKey, decrypt]);

  const send = useCallback(
    async (text: string) => {
      if (!channelId || !token || !epochKey) throw new Error("not ready to send");
      const me =
        profile?.username ||
        jwtClaim(token, "preferred_username") ||
        jwtClaim(token, "name") ||
        "anon";
      const ct = await encryptMessage(epochKey, JSON.stringify({ a: me, t: text }));
      const res = await apiFetch(`/api/channels/${channelId}/messages`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ ciphertext: `${version}|${ct}` }),
      });
      if (!res.ok) throw new Error(`send ${res.status}: ${await res.text().catch(() => "")}`);
    },
    [channelId, token, epochKey, version, profile?.username],
  );

  return { messages, loading, error, send };
}
