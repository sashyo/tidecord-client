import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { verifyDoken } from "@/lib/auth-server";

export const runtime = "nodejs";

type Ctx = { params: Promise<{ channelId: string }> };

/**
 * Access requests for a secure channel.
 *
 *   POST → the caller explicitly asks to join (does NOT grant any key).
 *   GET  → existing members list pending requests so they can grant access.
 *
 * Granting is a separate, explicit member action (POST /grant). This is what
 * stops someone who merely joins the Discord channel from getting decryption.
 */

async function isMember(channelId: string, tideSub: string): Promise<boolean> {
  const m = await db.channelMember.findUnique({
    where: { channelId_tideSub: { channelId, tideSub } },
  });
  return Boolean(m);
}

export async function POST(req: Request, { params }: Ctx) {
  const claims = await verifyDoken(req.headers.get("authorization"));
  if (!claims?.sub) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { channelId } = await params;

  const identity = await db.identity.findUnique({ where: { tideSub: claims.sub } });
  if (!identity?.publicKey) {
    return NextResponse.json({ error: "publish a key first (Tide onboarding incomplete)" }, { status: 409 });
  }
  if (await isMember(channelId, claims.sub)) {
    return NextResponse.json({ ok: true, alreadyMember: true });
  }

  await db.accessRequest.upsert({
    where: { channelId_tideSub: { channelId, tideSub: claims.sub } },
    create: { channelId, tideSub: claims.sub, username: identity.username ?? claims.preferred_username ?? null },
    update: { username: identity.username ?? claims.preferred_username ?? undefined },
  });
  return NextResponse.json({ ok: true });
}

export async function GET(req: Request, { params }: Ctx) {
  const claims = await verifyDoken(req.headers.get("authorization"));
  if (!claims?.sub) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { channelId } = await params;

  // Only members can see who's asking to join.
  if (!(await isMember(channelId, claims.sub))) {
    return NextResponse.json({ requests: [] });
  }
  const rows = await db.accessRequest.findMany({
    where: { channelId },
    select: { tideSub: true, username: true, createdAt: true },
    orderBy: { createdAt: "asc" },
  });
  return NextResponse.json({ requests: rows });
}
