import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { verifyDoken } from "@/lib/auth-server";

export const runtime = "nodejs";

/**
 * Per-channel epoch-key wraps.
 *
 *   GET  /api/channels/:id/epoch
 *        → { version, wrap }   wrap = the caller's wrap for the current version
 *                              (null if they aren't a member of the secure channel)
 *
 *   POST /api/channels/:id/epoch
 *        body { version, wraps: [{ tideSub, ephemeralPub, iv, wrappedKey }] }
 *        → publish wraps for one or more members. Used by:
 *          - first message in a channel (create epoch v1, wrap for all members)
 *          - add-member (wrap current epoch for the new member)
 *          - rotation on member-leave (new version, re-wrap for remaining members)
 *
 * The wrapped key is opaque ciphertext; the server never sees an epoch key.
 */

type Ctx = { params: Promise<{ channelId: string }> };

export async function GET(req: Request, { params }: Ctx) {
  const claims = await verifyDoken(req.headers.get("authorization"));
  if (!claims?.sub) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { channelId } = await params;

  const meta = await db.channelMeta.findUnique({ where: { channelId } });
  // ?version=N fetches a specific (older) epoch's wrap, for decrypting history
  // after a rotation; default is the current version.
  const qv = Number(new URL(req.url).searchParams.get("version"));
  const version = Number.isInteger(qv) && qv > 0 ? qv : meta?.currentVersion ?? 1;

  const wrap = await db.epochWrap.findUnique({
    where: { channelId_tideSub_version: { channelId, tideSub: claims.sub, version } },
    select: { ephemeralPub: true, iv: true, wrappedKey: true },
  });

  return NextResponse.json({
    version,
    exists: meta !== null, // does an epoch exist at all? (vs. just defaulting to v1)
    wrap: wrap
      ? { ephemeralPubB64: wrap.ephemeralPub, ivB64: wrap.iv, wrappedKeyB64: wrap.wrappedKey }
      : null,
  });
}

interface WrapInput {
  tideSub: string;
  ephemeralPub: string;
  iv: string;
  wrappedKey: string;
}

export async function POST(req: Request, { params }: Ctx) {
  const claims = await verifyDoken(req.headers.get("authorization"));
  if (!claims?.sub) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { channelId } = await params;

  const body = await req.json().catch(() => ({}));
  const version = Number(body?.version);
  const wraps: WrapInput[] = Array.isArray(body?.wraps) ? body.wraps : [];
  if (!Number.isInteger(version) || version < 1 || wraps.length === 0) {
    return NextResponse.json({ error: "version (int>=1) and non-empty wraps[] required" }, { status: 400 });
  }
  for (const w of wraps) {
    if (!w.tideSub || !w.ephemeralPub || !w.iv || !w.wrappedKey) {
      return NextResponse.json({ error: "each wrap needs tideSub, ephemeralPub, iv, wrappedKey" }, { status: 400 });
    }
  }

  // Gate: this endpoint is for (a) creating the epoch for a brand-new channel,
  // or (b) an existing member rotating it. A non-member can't re-key an existing
  // channel (and couldn't produce a valid wrap without the key anyway). New
  // members are added only via the explicit /grant flow.
  const meta = await db.channelMeta.findUnique({ where: { channelId } });
  if (meta) {
    const member = await db.channelMember.findUnique({
      where: { channelId_tideSub: { channelId, tideSub: claims.sub } },
    });
    if (!member) {
      return NextResponse.json({ error: "only members can re-key this channel" }, { status: 403 });
    }
  }

  await db.$transaction([
    db.channelMeta.upsert({
      where: { channelId },
      create: { channelId, currentVersion: version },
      update: { currentVersion: version },
    }),
    // The caller is a member (founder on create, or existing member on rotate).
    db.channelMember.upsert({
      where: { channelId_tideSub: { channelId, tideSub: claims.sub } },
      create: { channelId, tideSub: claims.sub },
      update: {},
    }),
    ...wraps.map((w) =>
      db.epochWrap.upsert({
        where: { channelId_tideSub_version: { channelId, tideSub: w.tideSub, version } },
        create: {
          channelId,
          tideSub: w.tideSub,
          version,
          ephemeralPub: w.ephemeralPub,
          iv: w.iv,
          wrappedKey: w.wrappedKey,
        },
        update: { ephemeralPub: w.ephemeralPub, iv: w.iv, wrappedKey: w.wrappedKey },
      }),
    ),
  ]);

  return NextResponse.json({ ok: true, version, count: wraps.length });
}
