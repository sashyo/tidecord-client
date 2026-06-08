"use client";

/**
 * useChannelKey — owns the AES-GCM epoch key for one Discord channel.
 *
 *   • load: GET the caller's wrap for the current version, then unwrap it with
 *     the caller's ECDH private key → an in-memory epoch CryptoKey.
 *   • createEpoch(memberSubs): no epoch exists yet — generate one, ECDH-wrap it
 *     for every member (incl. self), publish the wraps.
 *   • addMembers(newSubs): wrap the current epoch for newly-added members.
 *   • rotate(remainingSubs): member left — bump version, fresh epoch, re-wrap for
 *     the remaining members. Old messages keep their version and stay readable.
 *
 * The epoch key is only ever held as a CryptoKey here; raw bytes leave only
 * inside ECDH-ES wraps destined for a specific member's public key.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useTideCloak } from "@tidecloak/nextjs";
import { useKeys } from "@/components/providers/KeysProvider";
import {
  generateEpochKey,
  wrapEpochForRecipient,
  unwrapEpochWithPrivate,
  type WrappedEpoch,
} from "@/lib/crypto";

interface EpochResponse {
  version: number;
  exists: boolean;
  wrap: WrappedEpoch | null;
}

async function fetchPubkeys(
  token: string,
  subs: string[],
): Promise<Record<string, string | null>> {
  const res = await fetch(`/api/directory?subs=${encodeURIComponent(subs.join(","))}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) throw new Error(`directory ${res.status}`);
  return res.json();
}

/** Build wraps of `epoch` for each member that has a published pubkey. Throws if
 *  any requested member hasn't onboarded to Tide (no pubkey) — they can't be in
 *  a secure channel until they do. */
async function wrapForMembers(
  epoch: CryptoKey,
  token: string,
  subs: string[],
): Promise<Array<WrappedEpoch & { tideSub: string }>> {
  const dir = await fetchPubkeys(token, subs);
  const missing = subs.filter((s) => !dir[s]);
  if (missing.length) {
    throw new Error(`members not Tide-onboarded: ${missing.join(", ")}`);
  }
  return Promise.all(
    subs.map(async (s) => ({ tideSub: s, ...(await wrapEpochForRecipient(epoch, dir[s]!)) })),
  );
}

async function publishWraps(
  token: string,
  channelId: string,
  version: number,
  wraps: Array<WrappedEpoch & { tideSub: string }>,
) {
  const res = await fetch(`/api/channels/${channelId}/epoch`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({
      version,
      wraps: wraps.map((w) => ({
        tideSub: w.tideSub,
        ephemeralPub: w.ephemeralPubB64,
        iv: w.ivB64,
        wrappedKey: w.wrappedKeyB64,
      })),
    }),
  });
  if (!res.ok) throw new Error(`epoch POST ${res.status}: ${await res.text().catch(() => "")}`);
}

export function useChannelKey(channelId: string | null) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { token, authenticated } = useTideCloak() as any;
  const { getPrivateKey, ready: keysReady } = useKeys();

  const [epochKey, setEpochKey] = useState<CryptoKey | null>(null);
  const [version, setVersion] = useState<number>(1);
  const [exists, setExists] = useState<boolean>(false);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Cache unwrapped epoch keys by version so history stays readable after a
  // rotation (each message is tagged with the version it was encrypted under).
  const epochCache = useRef<Map<number, CryptoKey>>(new Map());

  const load = useCallback(async () => {
    if (!channelId || !token || !keysReady) return;
    setReady(false);
    setError(null);
    try {
      const res = await fetch(`/api/channels/${channelId}/epoch`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) throw new Error(`epoch GET ${res.status}`);
      const data: EpochResponse = await res.json();
      setVersion(data.version);
      setExists(data.exists);
      if (data.wrap) {
        const priv = await getPrivateKey();
        const key = await unwrapEpochWithPrivate(priv, data.wrap);
        epochCache.current.set(data.version, key);
        setEpochKey(key);
      } else {
        setEpochKey(null); // not a member yet, or channel has no epoch
      }
      setReady(true);
    } catch (e) {
      setError((e as Error).message);
      setReady(true);
    }
  }, [channelId, token, keysReady, getPrivateKey]);

  useEffect(() => {
    if (authenticated && keysReady) void load();
  }, [authenticated, keysReady, load]);

  /** First epoch for a channel — generate + wrap for all members (incl. self). */
  const createEpoch = useCallback(
    async (memberSubs: string[]) => {
      if (!channelId || !token) throw new Error("not ready");
      const epoch = await generateEpochKey();
      const wraps = await wrapForMembers(epoch, token, memberSubs);
      await publishWraps(token, channelId, 1, wraps);
      epochCache.current.set(1, epoch);
      setEpochKey(epoch);
      setVersion(1);
      setExists(true);
      return epoch;
    },
    [channelId, token],
  );

  /** Wrap the current epoch for newly-added members (no rotation). */
  const addMembers = useCallback(
    async (newSubs: string[]) => {
      if (!channelId || !token || !epochKey) throw new Error("no current epoch");
      const wraps = await wrapForMembers(epochKey, token, newSubs);
      await publishWraps(token, channelId, version, wraps);
    },
    [channelId, token, epochKey, version],
  );

  /** Member left — bump version, fresh epoch, re-wrap for the remaining set. */
  const rotate = useCallback(
    async (remainingSubs: string[]) => {
      if (!channelId || !token) throw new Error("not ready");
      const next = version + 1;
      const epoch = await generateEpochKey();
      const wraps = await wrapForMembers(epoch, token, remainingSubs);
      await publishWraps(token, channelId, next, wraps);
      epochCache.current.set(next, epoch);
      setEpochKey(epoch);
      setVersion(next);
      return epoch;
    },
    [channelId, token, version],
  );

  /** Wrap the current epoch for any enrolled member who doesn't have a wrap yet
   *  at the current version. Run by any member that holds the epoch — this is
   *  how members enrolled after epoch creation eventually get their key. */
  const reconcile = useCallback(async () => {
    if (!channelId || !token || !epochKey) return;
    const headers = { Authorization: `Bearer ${token}` };
    const [mRes, wRes] = await Promise.all([
      fetch(`/api/channels/${channelId}/members`, { headers }),
      fetch(`/api/channels/${channelId}/wraps?version=${version}`, { headers }),
    ]);
    if (!mRes.ok || !wRes.ok) return;
    const { members }: { members: string[] } = await mRes.json();
    const { wrapped }: { wrapped: string[] } = await wRes.json();
    const missing = members.filter((m) => !wrapped.includes(m));
    if (missing.length) await addMembers(missing);
  }, [channelId, token, epochKey, version, addMembers]);

  /** Get the epoch key for a specific version (for decrypting older messages),
   *  fetching + unwrapping its wrap on demand and caching it. */
  const getEpoch = useCallback(
    async (v: number): Promise<CryptoKey | null> => {
      const cached = epochCache.current.get(v);
      if (cached) return cached;
      if (!channelId || !token) return null;
      const res = await fetch(`/api/channels/${channelId}/epoch?version=${v}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) return null;
      const data: EpochResponse = await res.json();
      if (!data.wrap) return null;
      const priv = await getPrivateKey();
      const key = await unwrapEpochWithPrivate(priv, data.wrap);
      epochCache.current.set(v, key);
      return key;
    },
    [channelId, token, getPrivateKey],
  );

  return {
    epochKey,
    version,
    exists,
    ready,
    error,
    getEpoch,
    reload: load,
    createEpoch,
    addMembers,
    rotate,
    reconcile,
  };
}
