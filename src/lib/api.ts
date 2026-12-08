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

/**
 * @tidecloak/js 0.14.x has no `secureFetch`. Its IAMService `fetch` upgrades a
 * request that carries `Authorization: Bearer <current token>` into
 * `Authorization: DPoP <token>` plus a `DPoP` proof, when the session is DPoP-bound.
 * So we keep (or add) the Bearer header and let the SDK do the upgrade.
 */
export function apiFetch(url: string, init?: RequestInit): Promise<Response> {
  const svc = liveIAM ?? ImportedIAM;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const s = svc as any;
  const headers = new Headers(init?.headers);
  if (!headers.has("Authorization") && s?.token) {
    headers.set("Authorization", `Bearer ${s.token}`);
  }
  const opts: RequestInit = { ...init, headers };
  if (typeof s?.fetch === "function") return s.fetch.call(svc, url, opts);
  return fetch(url, opts);
}
