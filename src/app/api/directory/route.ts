import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { verifyDoken } from "@/lib/auth-server";

export const runtime = "nodejs";

/**
 * Pubkey directory. Given a list of TideCloak subjects, return each one's
 * published public key so the caller can ECDH-wrap a channel epoch for them.
 *
 *   GET /api/directory?subs=sub1,sub2  → { [sub]: publicKeyB64 | null }
 *
 * Requires a valid doken (members-only directory). Returns null for any subject
 * that hasn't onboarded to Tide / published a key yet — that user simply can't
 * be added to a secure channel until they do.
 */
export async function GET(req: Request) {
  const claims = await verifyDoken(req.headers.get("authorization"));
  if (!claims?.sub) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const subsParam = new URL(req.url).searchParams.get("subs") ?? "";
  const subs = subsParam.split(",").map((s) => s.trim()).filter(Boolean).slice(0, 200);
  if (subs.length === 0) return NextResponse.json({});

  const rows = await db.identity.findMany({
    where: { tideSub: { in: subs } },
    select: { tideSub: true, publicKey: true },
  });

  const out: Record<string, string | null> = {};
  for (const s of subs) out[s] = null;
  for (const r of rows) out[r.tideSub] = r.publicKey;
  return NextResponse.json(out);
}
