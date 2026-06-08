"use client";

import { TideCloakProvider as TC } from "@tidecloak/nextjs";
import adapterConfig from "../../../public/adapter.json";

/**
 * Wraps the app in TideCloak auth. Reads the client adapter export from
 * public/adapter.json.
 *
 * DPoP (RFC 9449) is ON by default: the client requests DPoP-bound tokens and
 * attaches a proof to every API call (via secureFetch). This REQUIRES the
 * TideCloak client to have `dpop.bound.access.tokens=true`
 * (run `npm run enable:dpop`). Set NEXT_PUBLIC_DPOP=false to disable.
 */
const useDPoP =
  process.env.NEXT_PUBLIC_DPOP === "false"
    ? {}
    : { useDPoP: { mode: "strict", alg: "ES256" } };

export function TideCloakProvider({ children }: { children: React.ReactNode }) {
  return <TC config={{ ...adapterConfig, ...useDPoP } as never}>{children}</TC>;
}
