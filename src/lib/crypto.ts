"use client";

/**
 * Browser-side E2EE primitives for Tidecord.
 *
 * Ported from zerolayer's crypto.ts, re-keyed PER CHANNEL (zerolayer used a
 * per-server epoch). Voice SDP HMAC dropped — Discord owns voice.
 *
 *   User keypair  : ECDH P-256 (private wrapped via TideCloak self-encrypt)
 *   Channel epoch : AES-GCM-256, fresh per channel, rotated on member-leave
 *   Wrap          : ECDH-ES — ephemeral keypair, derive AES-GCM-256 from
 *                   ECDH(eph_priv, recipient_pub), encrypt the raw epoch bytes
 *   Message       : AES-GCM(epoch, plaintext)  →  base64( iv(12) ‖ ciphertext )
 *
 * KEY-CHAIN ROOT
 *   TideCloak self-encrypt (identity-bound)
 *     └─► user ECDH private key
 *           └─► per-channel epoch key (ECDH-wrapped per member)
 *                 └─► message ciphertext (this is what lands in a Discord message)
 *
 * Plaintext private/epoch keys never leave this file; callers get opaque
 * CryptoKey handles or already-encrypted ciphertext bytes.
 */

const EC_PARAMS = { name: "ECDH" as const, namedCurve: "P-256" as const };
const AES_PARAMS = { name: "AES-GCM" as const, length: 256 };

// ── encoders ─────────────────────────────────────────────────────────────────

export function bytesToB64(bytes: ArrayBuffer | Uint8Array): string {
  const u = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let bin = "";
  for (let i = 0; i < u.length; i++) bin += String.fromCharCode(u[i]);
  return btoa(bin);
}

export function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

const enc = new TextEncoder();
const dec = new TextDecoder();

// ── User keypair ─────────────────────────────────────────────────────────────

export interface RawUserKeyPair {
  publicKeyB64: string; // SPKI DER, base64
  privateKeyPkcs8: Uint8Array; // raw bytes — caller must wrap immediately
}

/** Generate a fresh ECDH keypair and export it. Caller is responsible for
 *  encrypting `privateKeyPkcs8` (we use TideCloak self-encrypt). */
export async function generateUserKeyPair(): Promise<RawUserKeyPair> {
  const kp = await crypto.subtle.generateKey(EC_PARAMS, true, ["deriveKey"]);
  const pub = await crypto.subtle.exportKey("spki", kp.publicKey);
  const priv = await crypto.subtle.exportKey("pkcs8", kp.privateKey);
  return {
    publicKeyB64: bytesToB64(pub),
    privateKeyPkcs8: new Uint8Array(priv),
  };
}

export async function importPublicKey(spkiB64: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "spki",
    b64ToBytes(spkiB64) as unknown as BufferSource,
    EC_PARAMS,
    true,
    [],
  );
}

export async function importPrivateKey(pkcs8: Uint8Array): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "pkcs8",
    pkcs8 as unknown as BufferSource,
    EC_PARAMS,
    false,
    ["deriveKey"],
  );
}

// ── Channel epoch key ────────────────────────────────────────────────────────

/** Fresh AES-GCM-256 key. Browser keeps the CryptoKey handle; raw bytes only
 *  exposed when wrapping for a recipient. */
export async function generateEpochKey(): Promise<CryptoKey> {
  return crypto.subtle.generateKey(AES_PARAMS, true, ["encrypt", "decrypt"]);
}

export interface WrappedEpoch {
  ephemeralPubB64: string;
  ivB64: string;
  wrappedKeyB64: string;
}

/** Wrap a channel epoch key for a recipient public key (ECDH-ES). */
export async function wrapEpochForRecipient(
  epochKey: CryptoKey,
  recipientPubB64: string,
): Promise<WrappedEpoch> {
  const recipientPub = await importPublicKey(recipientPubB64);
  const eph = await crypto.subtle.generateKey(EC_PARAMS, true, ["deriveKey"]);

  const sharedKey = await crypto.subtle.deriveKey(
    { name: "ECDH", public: recipientPub },
    eph.privateKey,
    AES_PARAMS,
    false,
    ["encrypt"],
  );

  const epochRaw = await crypto.subtle.exportKey("raw", epochKey);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const wrapped = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    sharedKey,
    epochRaw,
  );
  const ephPub = await crypto.subtle.exportKey("spki", eph.publicKey);

  return {
    ephemeralPubB64: bytesToB64(ephPub),
    ivB64: bytesToB64(iv),
    wrappedKeyB64: bytesToB64(wrapped),
  };
}

/** Unwrap a channel epoch key with the caller's private key. extractable:true
 *  so a member can re-wrap this epoch for new members (add-member flow). */
export async function unwrapEpochWithPrivate(
  myPriv: CryptoKey,
  wrap: WrappedEpoch,
): Promise<CryptoKey> {
  const ephPub = await importPublicKey(wrap.ephemeralPubB64);
  const sharedKey = await crypto.subtle.deriveKey(
    { name: "ECDH", public: ephPub },
    myPriv,
    AES_PARAMS,
    false,
    ["decrypt"],
  );
  const epochRaw = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: b64ToBytes(wrap.ivB64) as unknown as BufferSource },
    sharedKey,
    b64ToBytes(wrap.wrappedKeyB64) as unknown as BufferSource,
  );
  return crypto.subtle.importKey("raw", epochRaw, AES_PARAMS, true, [
    "encrypt",
    "decrypt",
  ]);
}

// ── Messages ─────────────────────────────────────────────────────────────────

/** Encrypt UTF-8 text with the channel epoch key. Returns base64(IV‖CT) —
 *  this string is what gets posted as the Discord message body. */
export async function encryptMessage(
  epoch: CryptoKey,
  plaintext: string,
): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    epoch,
    enc.encode(plaintext),
  );
  const out = new Uint8Array(iv.byteLength + ct.byteLength);
  out.set(iv, 0);
  out.set(new Uint8Array(ct), iv.byteLength);
  return bytesToB64(out);
}

/** Inverse of encryptMessage. Throws if ciphertext is corrupt or the wrong key
 *  is supplied (AES-GCM verifies the auth tag internally). */
export async function decryptMessage(
  epoch: CryptoKey,
  ivCtB64: string,
): Promise<string> {
  const buf = b64ToBytes(ivCtB64);
  const iv = buf.slice(0, 12);
  const ct = buf.slice(12);
  const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, epoch, ct);
  return dec.decode(pt);
}
