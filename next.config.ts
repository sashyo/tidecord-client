import type { NextConfig } from "next";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Tidecord Activity — Next.js config.
 *
 * Two iframe boundaries have to cooperate here:
 *
 *   Discord client  ──frames──►  OUR Activity  ──frames──►  TideCloak SWE
 *
 * 1. Discord must be allowed to frame us  → `frame-ancestors` includes discord.
 * 2. We must be allowed to frame the SWE  → `frame-src 'self' *`
 *    (the TideCloak SWE re-homes across ORK origins, so it needs `*`; this is
 *     the documented TideCloak CSP requirement — canon: SWE).
 *
 * This nesting is exactly what the Phase 0 spike exists to validate.
 */
/**
 * Origins of the TideCloak server that may frame this app (its login / silent-SSO
 * pages). Taken from TIDECLOAK_URL and from public/adapter.json, so a local
 * TideCloak (e.g. http://localhost:8180) works without editing this file.
 */
function tideCloakOrigins(): string[] {
  const origins = new Set<string>();
  const add = (u?: string) => {
    if (!u) return;
    try {
      origins.add(new URL(u).origin);
    } catch {
      /* not a URL — ignore */
    }
  };
  add(process.env.TIDECLOAK_URL);
  try {
    add(JSON.parse(readFileSync(join(process.cwd(), "public", "adapter.json"), "utf8"))["auth-server-url"]);
  } catch {
    /* no adapter yet */
  }
  return [...origins];
}

const CSP = [
  "default-src 'self'",
  // Discord proxies Activity traffic; allow its hosts + the SWE/ORK network.
  "frame-src 'self' *",
  [
    "frame-ancestors 'self' https://discord.com https://*.discord.com https://*.discordsays.com",
    ...tideCloakOrigins(),
  ].join(" "),
  "connect-src 'self' *",
  "script-src 'self' 'unsafe-inline' 'unsafe-eval' *",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: *",
].join("; ");

const nextConfig: NextConfig = {
  // Next 16 defaults to Turbopack. Pin the workspace root to this dir (several
  // sibling lockfiles exist in the parent tree) and keep an explicit (empty)
  // turbopack block so the config is unambiguous.
  turbopack: { root: process.cwd() },
  serverExternalPackages: ["@prisma/client", "prisma"],

  // The DPoP verification popup is opened by the enclave (on the ORK origin) at
  // /tide_dpop/iss/<hex>/aud/<hex>/tide_dpop_auth.html. Serve the canonical page
  // (public/tide_dpop_auth.html) for any such nested path. This is an INTERNAL
  // rewrite, so window.location keeps the nested URL and the page can read the
  // iss/aud segments. (matches the reference Tide apps)
  async rewrites() {
    return [{ source: "/tide_dpop/:path*", destination: "/tide_dpop_auth.html" }];
  },

  async headers() {
    return [
      {
        // The DPoP popup needs its own CSP: inline script for its handler, and
        // Allow-CSP-From so the opener (enclave) can interact with it.
        source: "/tide_dpop/:path*",
        headers: [
          { key: "Content-Security-Policy", value: "default-src 'self'; script-src 'unsafe-inline'" },
          { key: "Allow-CSP-From", value: "*" },
        ],
      },
      {
        source: "/:path*",
        headers: [{ key: "Content-Security-Policy", value: CSP }],
      },
    ];
  },
};

export default nextConfig;
