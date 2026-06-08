import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { verifyDoken } from "@/lib/auth-server";

export const runtime = "nodejs";

type Ctx = { params: Promise<{ channelId: string }> };

/**
 * Grant a requester access — the explicit member action.
 *
 * The caller (who must already be a member, i.e. holds the epoch) wraps the
 * current epoch for the requester client-side and POSTs the wrap here. We store
 * it, add the grantee to channel_member, and clear their request.
 *
 *   body: { tideSub, ephemeralPub, iv, wrappedKey }
 */
export async function POST(req: Request, { params }: Ctx) {
  const claims = await verifyDoken(req.headers.get("authorization"));
  if (!claims?.sub) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { channelId } = await params;

  // Caller must be a member to grant.
  const caller = await db.channelMember.findUnique({
    where: { channelId_tideSub: { channelId, tideSub: claims.sub } },
  });
  if (!caller) return NextResponse.json({ error: "only members can grant access" }, { status: 403 });

  const body = await req.json().catch(() => ({}));
  const { tideSub, ephemeralPub, iv, wrappedKey } = body ?? {};
  if (!tideSub || !ephemeralPub || !iv || !wrappedKey) {
    return NextResponse.json({ error: "tideSub, ephemeralPub, iv, wrappedKey required" }, { status: 400 });
  }

  const meta = await db.channelMeta.findUnique({ where: { channelId } });
  const version = meta?.currentVersion ?? 1;

  await db.$transaction([
    db.epochWrap.upsert({
      where: { channelId_tideSub_version: { channelId, tideSub, version } },
      create: { channelId, tideSub, version, ephemeralPub, iv, wrappedKey },
      update: { ephemeralPub, iv, wrappedKey },
    }),
    db.channelMember.upsert({
      where: { channelId_tideSub: { channelId, tideSub } },
      create: { channelId, tideSub },
      update: {},
    }),
    db.accessRequest.deleteMany({ where: { channelId, tideSub } }),
  ]);

  return NextResponse.json({ ok: true, version });
}
