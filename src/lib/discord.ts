"use client";

/**
 * Discord Embedded App SDK boot helper.
 *
 * An Activity is loaded by Discord inside an iframe, with query params like
 * `frame_id`, `instance_id`, `platform` appended to the URL. We detect that to
 * decide whether we're actually running inside Discord (where `sdk.ready()`
 * resolves) versus a plain browser tab (where it would hang forever — the
 * baseline case for the Phase 0 spike).
 */

import { DiscordSDK } from "@discord/embedded-app-sdk";

const CLIENT_ID = process.env.NEXT_PUBLIC_DISCORD_CLIENT_ID ?? "";

/** True when this page was opened as a Discord Activity (not a plain tab). */
export function isInDiscordActivity(): boolean {
  if (typeof window === "undefined") return false;
  const q = new URLSearchParams(window.location.search);
  return q.has("frame_id");
}

export interface DiscordBoot {
  inDiscord: boolean;
  sdk: DiscordSDK | null;
  /** instance id from the handshake, when inside Discord */
  instanceId?: string;
}

let cached: Promise<DiscordBoot> | null = null;

/** Boot the Embedded App SDK if we're inside Discord; otherwise no-op so the
 *  same page also runs in a plain tab (the spike's control case). */
export function bootDiscord(): Promise<DiscordBoot> {
  if (cached) return cached;
  cached = (async () => {
    if (!isInDiscordActivity()) return { inDiscord: false, sdk: null };
    if (!CLIENT_ID) {
      throw new Error("NEXT_PUBLIC_DISCORD_CLIENT_ID is not set");
    }
    const sdk = new DiscordSDK(CLIENT_ID);
    await sdk.ready(); // resolves once Discord completes the iframe handshake
    return { inDiscord: true, sdk, instanceId: sdk.instanceId };
  })();
  return cached;
}
