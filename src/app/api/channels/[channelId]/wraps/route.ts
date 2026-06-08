import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { verifyDoken } from "@/lib/auth-server";

export const runtime = "nodejs";

type Ctx = { params: Promise<{ channelId: string }> };

/**
 * Which members already hold a wrap of the epoch at a given version.
 *
 *   GET /api/channels/:id/wraps?version=N → { version, wrapped: string[] }
 *
 * A member's client diffs this against the enrolled member list to find who
 * still needs the current epoch wrapped for them (the reconcile step).
 */
export async function GET(req: Request, { params }: Ctx) {
  const claims = await verifyDoken(req.headers.get("authorization"));
  if (!claims?.sub) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { channelId } = await params;

  const meta = await db.channelMeta.findUnique({ where: { channelId } });
  const version = Number(new URL(req.url).searchParams.get("version") ?? meta?.currentVersion ?? 1);

  const rows = await db.epochWrap.findMany({
    where: { channelId, version },
    select: { tideSub: true },
  });
  return NextResponse.json({ version, wrapped: rows.map((r) => r.tideSub) });
}
