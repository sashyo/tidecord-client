"use client";
import { apiFetch } from "@/lib/api";

/**
 * useMyKeys — owns the caller's ECDH keypair lifecycle. Ported from zerolayer
 * (the /api/users/me/keys contract is identical).
 *
 *   1. On first authenticated render, GET /api/users/me/keys.
 *   2. If no keypair exists, generate one; the private bytes are wrapped via
 *      TideCloak self-encrypt (tag "x") so only this identity can decrypt them.
 *   3. Expose `publicKeyB64` and a `getPrivateKey()` thunk that lazily
 *      self-decrypts on demand and caches the imported CryptoKey for the session.
 *
 * The plaintext private key never leaves this hook's closure.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useTideCloak } from "@tidecloak/nextjs";
import {
  bytesToB64,
  b64ToBytes,
  generateUserKeyPair,
  importPrivateKey,
} from "@/lib/crypto";

interface State {
  publicKeyB64: string | null;
  ready: boolean;
  error: string | null;
}

const PRIVATE_KEY_TTL_MS = 5 * 60 * 1000;

export function useMyKeys() {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { token, IAMService, doEncrypt, doDecrypt, authenticated, isInitializing } = useTideCloak() as any;
  const [state, setState] = useState<State>({
    publicKeyB64: null,
    ready: false,
    error: null,
  });

  const cipherRef = useRef<string | null>(null);
  const privateKeyRef = useRef<CryptoKey | null>(null);
  const inflightRef = useRef<Promise<CryptoKey> | null>(null);
  const keyExpiryRef = useRef<number>(0);
  const bootstrapping = useRef(false);

  useEffect(() => {
    if (isInitializing || !authenticated || !token) return;
    // IAMService can be undefined for a tick after `authenticated` flips true.
    if (!IAMService || !doEncrypt) return;
    if (bootstrapping.current) return;
    bootstrapping.current = true;

    (async () => {
      try {
        const res = await apiFetch("/api/users/me/keys", {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!res.ok) throw new Error(`keys GET ${res.status}`);
        const { publicKey, encryptedPrivateKey } = await res.json();

        if (publicKey && encryptedPrivateKey) {
          cipherRef.current = encryptedPrivateKey;
          setState({ publicKeyB64: publicKey, ready: true, error: null });
          return;
        }

        // First-login bootstrap: generate, self-encrypt, store.
        const { publicKeyB64, privateKeyPkcs8 } = await generateUserKeyPair();
        const encrypted = await doEncrypt([
          { data: privateKeyPkcs8, tags: ["x"] },
        ]);
        if (!encrypted) throw new Error("Encryption unavailable (TideCloak still initialising)");
        const cipher =
          typeof encrypted[0] === "string" ? encrypted[0] : bytesToB64(encrypted[0]);

        const post = await apiFetch("/api/users/me/keys", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ publicKey: publicKeyB64, encryptedPrivateKey: cipher }),
        });
        if (!post.ok) {
          const body = await post.text().catch(() => "");
          throw new Error(`keys POST ${post.status}: ${body}`);
        }

        cipherRef.current = cipher;
        setState({ publicKeyB64, ready: true, error: null });
      } catch (err) {
        console.error("[useMyKeys] bootstrap failed", err);
        bootstrapping.current = false; // release latch so next render retries
        setState({
          publicKeyB64: null,
          ready: false,
          error: (err as Error).message || "Failed to set up keys",
        });
      }
    })();
  }, [authenticated, token, isInitializing, IAMService, doEncrypt]);

  /** Lazily unwrap (self-decrypt) the private key, caching the CryptoKey. */
  const getPrivateKey = useCallback(async (): Promise<CryptoKey> => {
    if (privateKeyRef.current && Date.now() < keyExpiryRef.current) {
      keyExpiryRef.current = Date.now() + PRIVATE_KEY_TTL_MS;
      return privateKeyRef.current;
    }
    if (inflightRef.current) return inflightRef.current;
    if (!cipherRef.current) throw new Error("Private key not bootstrapped yet");
    if (!doDecrypt) throw new Error("Decryption not available");

    const promise = (async () => {
      // We encrypted bytes, so doEncrypt produced Uint8Array ciphertext that we
      // base64'd for transport. Reverse that before doDecrypt (passing the b64
      // string would trip the SDK's string-input path).
      const cipherBytes = b64ToBytes(cipherRef.current!);
      const result = await doDecrypt([{ encrypted: cipherBytes, tags: ["x"] }]);
      if (!result) throw new Error("Decryption unavailable (TideCloak still initialising)");
      const raw = result[0];
      const pkcs8 =
        raw instanceof Uint8Array
          ? raw
          : typeof raw === "string"
            ? b64ToBytes(raw)
            : new Uint8Array(raw);

      const key = await importPrivateKey(pkcs8);
      privateKeyRef.current = key;
      keyExpiryRef.current = Date.now() + PRIVATE_KEY_TTL_MS;
      try {
        pkcs8.fill(0);
      } catch {}
      return key;
    })();

    inflightRef.current = promise;
    try {
      return await promise;
    } finally {
      inflightRef.current = null;
    }
  }, [doDecrypt]);

  // One-shot eviction of the cached private key after the TTL.
  useEffect(() => {
    if (!privateKeyRef.current) return;
    const ms = Math.max(0, keyExpiryRef.current - Date.now());
    const t = setTimeout(() => {
      if (Date.now() >= keyExpiryRef.current) privateKeyRef.current = null;
    }, ms);
    return () => clearTimeout(t);
  }, [state.ready]);

  return {
    publicKeyB64: state.publicKeyB64,
    ready: state.ready,
    error: state.error,
    getPrivateKey,
  };
}
