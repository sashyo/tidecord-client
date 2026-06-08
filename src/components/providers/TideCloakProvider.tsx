"use client";

import { TideCloakProvider as TC } from "@tidecloak/nextjs";
import adapterConfig from "../../../public/adapter.json";

/**
 * Wraps the app in TideCloak auth. Reads the client adapter export from
 * public/adapter.json.
 *
 * DPoP (RFC 9449): set NEXT_PUBLIC_DPOP=true to make the client request
 * DPoP-bound tokens and attach a proof to every API call (via secureFetch).
 * Requires the TideCloak client to have `dpop.bound.access.tokens=true`. Pair
 * with DPOP_REQUIRED=true on the server to reject plain bearer. Off by default
 * so the app works before that's configured.
 */
const useDPoP =
  process.env.NEXT_PUBLIC_DPOP === "true"
    ? { useDPoP: { mode: "strict", alg: "ES256" } }
    : {};

export function TideCloakProvider({ children }: { children: React.ReactNode }) {
  return <TC config={{ ...adapterConfig, ...useDPoP } as never}>{children}</TC>;
}
