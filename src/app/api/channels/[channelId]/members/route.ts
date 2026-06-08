import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { verifyDoken } from "@/lib/auth-server";

export const runtime = "nodejs";

type Ctx = { params: Promise<{ channelId: string }> };

/**
 * Secure-channel membership (who can decrypt).
 *
 *   GET  → { members: string[] }  (enrolled tideSubs)
 *   POST → enroll the caller (must be Tide-onboarded with a published pubkey)
 *
 * Enrolling does NOT grant a key by itself — an existing member's client wraps
 * the current epoch for new members via the reconcile step. The first member to
 * post creates epoch v1 wrapped for all current members.
 */

export async function GET(req: Request, { params }: Ctx) {
  const claims = await verifyDoken(req.headers.get("authorization"));
  if (!claims?.sub) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { channelId } = await params;

  const rows = await db.channelMember.findMany({
    where: { channelId },
    select: { tideSub: true },
  });
  return NextResponse.json({ members: rows.map((r) => r.tideSub) });
}

export async function POST(req: Request, { params }: Ctx) {
  const claims = await verifyDoken(req.headers.get("authorization"));
  if (!claims?.sub) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { channelId } = await params;

  // Cryptographic prerequisite: no published pubkey → can't be wrapped for.
  const identity = await db.identity.findUnique({ where: { tideSub: claims.sub } });
  if (!identity?.publicKey) {
    return NextResponse.json(
      { error: "publish a key first (Tide onboarding incomplete)" },
      { status: 409 },
    );
  }

  await db.channelMember.upsert({
    where: { channelId_tideSub: { channelId, tideSub: claims.sub } },
    create: { channelId, tideSub: claims.sub },
    update: {},
  });
  return NextResponse.json({ ok: true });
}
