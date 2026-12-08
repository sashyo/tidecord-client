"use client";

import { TideCloakProvider as TC, useTideCloak } from "@tidecloak/nextjs";
import adapterConfig from "../../../public/adapter.json";
import { registerIAM } from "@/lib/api";

/**
 * Wraps the app in TideCloak auth. Reads the client adapter export from
 * public/adapter.json.
 *
 * DPoP (RFC 9449) is ON by default: the client requests DPoP-bound tokens and
 * attaches a proof to every API call (via secureFetch). Set NEXT_PUBLIC_DPOP=false
 * to disable.
 */
// @tidecloak/js 0.14.x reads DPoP from `dpopConfig` in the adapter JSON (it
// ignores a top-level `useDPoP`), so this must be `dpopConfig`.
const useDPoP =
  process.env.NEXT_PUBLIC_DPOP === "false"
    ? {}
    : { dpopConfig: { mode: "strict", alg: "ES256" } };

/** Publishes the initialized IAMService so apiFetch/secureFetch can use it.
 *  Registers during render (before child effects fire) to avoid a race. */
function IAMRegistrar() {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { IAMService } = useTideCloak() as any;
  if (IAMService) registerIAM(IAMService);
  return null;
}

export function TideCloakProvider({ children }: { children: React.ReactNode }) {
  return (
    <TC config={{ ...adapterConfig, ...useDPoP } as never}>
      <IAMRegistrar />
      {children}
    </TC>
  );
}
