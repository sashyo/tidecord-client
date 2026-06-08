import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { verifyDoken } from "@/lib/auth-server";

export const runtime = "nodejs";

/**
 * The caller's own keypair record. Matches zerolayer's useMyKeys contract so the
 * client hook ports over unchanged.
 *
 *   GET    → { publicKey, encryptedPrivateKey }   (nulls before bootstrap)
 *   POST   → publish { publicKey, encryptedPrivateKey } for the token's subject
 *   DELETE → clear (recovery affordance)
 *
 * Identity is keyed by the verified TideCloak subject — never trust a body field
 * for identity.
 */

export async function GET(req: Request) {
  const claims = await verifyDoken(req.headers.get("authorization"));
  if (!claims?.sub) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const row = await db.identity.findUnique({ where: { tideSub: claims.sub } });
  return NextResponse.json({
    publicKey: row?.publicKey ?? null,
    encryptedPrivateKey: row?.encryptedPrivKey ?? null,
  });
}

export async function POST(req: Request) {
  const claims = await verifyDoken(req.headers.get("authorization"));
  if (!claims?.sub) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const { publicKey, encryptedPrivateKey } = await req.json().catch(() => ({}));
  if (typeof publicKey !== "string" || typeof encryptedPrivateKey !== "string") {
    return NextResponse.json({ error: "publicKey and encryptedPrivateKey required" }, { status: 400 });
  }

  await db.identity.upsert({
    where: { tideSub: claims.sub },
    create: {
      tideSub: claims.sub,
      username: claims.preferred_username ?? null,
      publicKey,
      encryptedPrivKey: encryptedPrivateKey,
    },
    update: {
      username: claims.preferred_username ?? undefined,
      publicKey,
      encryptedPrivKey: encryptedPrivateKey,
    },
  });
  return NextResponse.json({ ok: true });
}

export async function DELETE(req: Request) {
  const claims = await verifyDoken(req.headers.get("authorization"));
  if (!claims?.sub) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  await db.identity.update({
    where: { tideSub: claims.sub },
    data: { publicKey: null, encryptedPrivKey: null },
  }).catch(() => {});
  return NextResponse.json({ ok: true });
}
