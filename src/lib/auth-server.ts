import "server-only";

import {
  jwtVerify,
  createLocalJWKSet,
  type JSONWebKeySet,
  type JWTPayload,
} from "jose";
import adapter from "../../public/adapter.json";

/**
 * Server-side TideCloak doken verification.
 *
 * Per canon (I-04): TideCloak delegates JWT signing to the Fabric, but
 * verification is still standard JWKS signature checking against the public
 * keys embedded in the adapter export. DO NOT use createRemoteJWKSet / fetch
 * the realm certs endpoint — use the `jwk` block from public/adapter.json.
 *
 * NOTE: the committed adapter.json is a placeholder with an empty key set, so
 * verification will (correctly) fail until you drop in the real export.
 */

type Adapter = {
  realm?: string;
  "auth-server-url"?: string;
  resource?: string;
  jwk?: JSONWebKeySet;
};

const cfg = adapter as Adapter;
const keys = cfg.jwk?.keys ?? [];
const JWKS = createLocalJWKSet({ keys });

const ISSUER =
  cfg["auth-server-url"] && cfg.realm
    ? `${cfg["auth-server-url"].replace(/\/$/, "")}/realms/${cfg.realm}`
    : undefined;

export interface DokenClaims extends JWTPayload {
  azp?: string;
  realm_access?: { roles?: string[] };
  resource_access?: Record<string, { roles?: string[] }>;
  preferred_username?: string;
}

/** Verify a `Bearer <doken>` Authorization header. Returns claims or null. */
export async function verifyDoken(
  authHeader: string | null,
): Promise<DokenClaims | null> {
  if (!authHeader?.startsWith("Bearer ")) return null;
  if (keys.length === 0) {
    console.warn(
      "[auth] adapter.json has no JWKS — replace the placeholder export",
    );
    return null;
  }
  const token = authHeader.slice("Bearer ".length).trim();
  try {
    const { payload } = await jwtVerify(token, JWKS, {
      issuer: ISSUER,
      // azp/aud checks are intentionally lenient here; tighten once the real
      // client id is known: { audience: cfg.resource }.
    });
    return payload as DokenClaims;
  } catch (err) {
    console.warn("[auth] doken verification failed:", (err as Error).message);
    return null;
  }
}

/** Convenience: the TideCloak subject (our identity primary key) or null. */
export async function requireSub(
  authHeader: string | null,
): Promise<string | null> {
  const claims = await verifyDoken(authHeader);
  return claims?.sub ?? null;
}
