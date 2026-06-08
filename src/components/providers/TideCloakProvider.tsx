"use client";

import { TideCloakProvider as TC } from "@tidecloak/nextjs";
import adapterConfig from "../../../public/adapter.json";

/**
 * Wraps the app in TideCloak auth. Reads the client adapter export from
 * public/adapter.json (replace the committed placeholder with the real export).
 *
 * The provider mounts the SWE iframe under the hood — the Phase 0 spike exists
 * to confirm that iframe survives being nested inside a Discord Activity.
 */
export function TideCloakProvider({ children }: { children: React.ReactNode }) {
  return <TC config={adapterConfig as never}>{children}</TC>;
}
