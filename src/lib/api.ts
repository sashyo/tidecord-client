"use client";

import { IAMService as ImportedIAM } from "@tidecloak/js";

/**
 * Authenticated fetch. Uses TideCloak's `secureFetch` (adds Bearer, or DPoP +
 * proof when DPoP is enabled). We must use the IAMService instance the provider
 * actually initialized — the bare import isn't initialized and throws
 * "call initIAM() first". The provider registers the live instance here.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let liveIAM: any = null;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function registerIAM(svc: any) {
  if (svc) liveIAM = svc;
}

export function apiFetch(url: string, init?: RequestInit): Promise<Response> {
  const svc = liveIAM ?? ImportedIAM;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const sf = (svc as any)?.secureFetch;
  if (typeof sf === "function") return sf.call(svc, url, init);
  return fetch(url, init);
}
