import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { verifyDoken } from "@/lib/auth-server";

export const runtime = "nodejs";

type Ctx = { params: Promise<{ channelId: string }> };

/**
 * Granted members of a secure channel (those who hold the key).
 *
 *   GET → { members: [{ tideSub, username }] }
 *
 * There is no self-enroll: membership is granted explicitly by an existing
 * member via POST /grant (which wraps the epoch for the new member). A user asks
 * to join via POST /requests.
 */
export async function GET(req: Request, { params }: Ctx) {
  const claims = await verifyDoken(req.headers.get("authorization"));
  if (!claims?.sub) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { channelId } = await params;

  const rows = await db.channelMember.findMany({
    where: { channelId },
    select: { tideSub: true },
  });
  const ids = rows.map((r) => r.tideSub);
  const identities = await db.identity.findMany({
    where: { tideSub: { in: ids } },
    select: { tideSub: true, username: true },
  });
  const nameBy = new Map(identities.map((i) => [i.tideSub, i.username]));
  return NextResponse.json({
    members: ids.map((tideSub) => ({ tideSub, username: nameBy.get(tideSub) ?? null })),
  });
}
