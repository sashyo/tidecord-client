import "server-only";

import {
  jwtVerify,
  createLocalJWKSet,
  decodeProtectedHeader,
  importJWK,
  calculateJwkThumbprint,
  type JWTPayload,
  type JSONWebKeySet,
} from "jose";
import adapter from "../../public/adapter.json";

/**
 * Server-side TideCloak auth with DPoP (RFC 9449) support.
 *
 * Tokens are verified ONLY against the JWKS embedded in the adapter export
 * (canon I-04). There is NO remote-JWKS fallback: if the adapter has no keys we
 * throw at startup rather than fail open.
 *
 * DPoP: requests from the client come as `Authorization: DPoP <token>` plus a
 * `DPoP: <proof-jwt>` header. We verify the proof (typ/alg/htm/htu/iat/jti),
 * that it's bound to the token (`ath`), and that the token is bound to the proof
 * key (`cnf.jkt`). Sender-constrained: a stolen token alone is useless.
 *
 * DPoP is REQUIRED by default: protected routes reject plain bearer. This needs
 * the TideCloak client to issue DPoP-bound tokens (`npm run enable:dpop`). Set
 * DPOP_REQUIRED=false to fall back to bearer. The SSE stream always allows
 * bearer (EventSource can't send headers).
 */

type Adapter = {
  realm?: string;
  "auth-server-url"?: string;
  resource?: string;
  jwk?: JSONWebKeySet;
};

const cfg = adapter as Adapter;
const keys = cfg.jwk?.keys ?? [];
if (keys.length === 0) {
  // Fail fast — no embedded JWKS means we cannot verify anything. Do not fall
  // back to a remote JWKS. Replace public/adapter.json with the real export.
  throw new Error(
    "[auth] adapter.json has no jwk keys — cannot verify tokens. Run `npm run adapter`.",
  );
}
const JWKS = createLocalJWKSet({ keys });
const ISSUER =
  cfg["auth-server-url"] && cfg.realm
    ? `${cfg["auth-server-url"].replace(/\/$/, "")}/realms/${cfg.realm}`
    : undefined;

const DPOP_REQUIRED = process.env.DPOP_REQUIRED !== "false";

export interface DokenClaims extends JWTPayload {
  azp?: string;
  preferred_username?: string;
  realm_access?: { roles?: string[] };
  resource_access?: Record<string, { roles?: string[] }>;
  cnf?: { jkt?: string };
}

// ── helpers ───────────────────────────────────────────────────────────────────

function b64url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function sha256b64url(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return b64url(new Uint8Array(digest));
}

/** Public request URL, honouring reverse-proxy forwarded headers (for htu). */
function publicUrl(req: Request): URL {
  const u = new URL(req.url);
  const xfHost = req.headers.get("x-forwarded-host");
  const xfProto = req.headers.get("x-forwarded-proto");
  if (xfHost) u.host = xfHost;
  if (xfProto) {
    u.protocol = `${xfProto}:`;
    // Behind a TLS-terminating proxy (e.g. Azure Container Apps ingress) the
    // public URL is on the default port; the internal container port (:3000)
    // must not leak into the htu, or the client's DPoP proof won't match.
    u.port = "";
  }
  u.search = "";
  u.hash = "";
  return u;
}

async function verifyAccessToken(token: string): Promise<DokenClaims | null> {
  try {
    const { payload } = await jwtVerify(token, JWKS, { issuer: ISSUER });
    return payload as DokenClaims;
  } catch (e) {
    console.warn("[auth] token verify failed:", (e as Error).message);
    return null;
  }
}

// jti replay cache (in-memory; single instance — use Redis for multi-instance).
const seenJti = new Map<string, number>();
const JTI_TTL_MS = 120_000;
function jtiUnused(jti: string): boolean {
  const now = Date.now();
  for (const [k, t] of seenJti) if (now - t > JTI_TTL_MS) seenJti.delete(k);
  if (seenJti.has(jti)) return false;
  seenJti.set(jti, now);
  return true;
}

/** Verify a DPoP proof against the request and bind it to the access token. */
async function verifyDpopProof(req: Request, proof: string, accessToken: string): Promise<boolean> {
  try {
    const header = decodeProtectedHeader(proof);
    if (header.typ !== "dpop+jwt" || !header.jwk || !header.alg) return false;
    const jwk = header.jwk;
    const key = await importJWK(jwk, header.alg);
    const { payload } = await jwtVerify(proof, key);

    const p = payload as Record<string, unknown>;
    if (p.htm !== req.method) return false;
    if (String(p.htu ?? "").replace(/[?#].*$/, "") !== publicUrl(req).toString()) {
      console.warn("[dpop] htu mismatch:", p.htu, "vs", publicUrl(req).toString());
      return false;
    }
    const iat = Number(p.iat ?? 0);
    if (!iat || Math.abs(Date.now() / 1000 - iat) > 120) return false;
    const jti = String(p.jti ?? "");
    if (!jti || !jtiUnused(jti)) return false;

    // ath binds this proof to this specific access token.
    if (p.ath && p.ath !== (await sha256b64url(accessToken))) return false;

    return true;
  } catch (e) {
    console.warn("[dpop] proof verify failed:", (e as Error).message);
    return false;
  }
}

// ── public API ────────────────────────────────────────────────────────────────

export interface VerifyOptions {
  /** Allow plain bearer / ?token= (for the SSE stream). Default false. */
  allowBearer?: boolean;
}

/**
 * Verify the caller. Pass the Request (needed for DPoP htm/htu + the proof
 * header). Returns claims or null.
 */
export async function verifyDoken(
  req: Request,
  opts: VerifyOptions = {},
): Promise<DokenClaims | null> {
  const auth = req.headers.get("authorization") ?? "";
  const proof = req.headers.get("dpop");

  // DPoP path
  if (auth.startsWith("DPoP ") && proof) {
    const token = auth.slice(5).trim();
    const claims = await verifyAccessToken(token);
    if (!claims) return null;
    if (!(await verifyDpopProof(req, proof, token))) return null;
    // Token must be bound to the proof key (sender-constrained).
    const jkt = claims.cnf?.jkt;
    if (jkt) {
      const thumb = await calculateJwkThumbprint(decodeProtectedHeader(proof).jwk!, "sha256");
      if (thumb !== jkt) return null;
    } else if (DPOP_REQUIRED) {
      console.warn("[dpop] token has no cnf.jkt — enable dpop.bound.access.tokens on the client");
      return null;
    }
    return claims;
  }

  // Bearer / query-token path
  const allowBearer = opts.allowBearer || !DPOP_REQUIRED;
  if (!allowBearer) return null;
  let token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : null;
  if (!token) {
    try {
      token = new URL(req.url).searchParams.get("token");
    } catch {
      /* ignore */
    }
  }
  if (!token) return null;
  return verifyAccessToken(token);
}
