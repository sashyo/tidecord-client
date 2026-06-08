"use client";

import { IAMService } from "@tidecloak/js";

/**
 * Authenticated fetch. Drop-in for fetch on our own API: TideCloak's
 * `secureFetch` reads the `Authorization: Bearer` header and, when DPoP is
 * enabled (NEXT_PUBLIC_DPOP=true + the client's useDPoP config), swaps it for a
 * DPoP authorization + proof. With DPoP off it behaves exactly like a bearer
 * fetch, so this is safe to use everywhere.
 */
export function apiFetch(url: string, init?: RequestInit): Promise<Response> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const sf = (IAMService as any)?.secureFetch;
  if (typeof sf === "function") return sf.call(IAMService, url, init);
  return fetch(url, init);
}
