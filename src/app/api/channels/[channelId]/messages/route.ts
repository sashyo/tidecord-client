import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { verifyDoken } from "@/lib/auth-server";
import { postCiphertext, fetchMessages } from "@/lib/discord-rest";

export const runtime = "nodejs";

type Ctx = { params: Promise<{ channelId: string }> };

/**
 * Channel messages — ciphertext only, stored in Discord.
 *
 *   GET  → recent ciphertext messages (chronological). The client decrypts.
 *   POST → { ciphertext, username?, avatarURL? } → posted to Discord via the
 *          channel webhook as the sender. Only enrolled members may post.
 *
 * The server never sees plaintext or any epoch key.
 */

export async function GET(req: Request, { params }: Ctx) {
  const claims = await verifyDoken(req.headers.get("authorization"));
  if (!claims?.sub) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { channelId } = await params;

  const limit = Number(new URL(req.url).searchParams.get("limit") ?? 50);
  try {
    const messages = await fetchMessages(channelId, limit);
    return NextResponse.json({ messages });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 502 });
  }
}

export async function POST(req: Request, { params }: Ctx) {
  const claims = await verifyDoken(req.headers.get("authorization"));
  if (!claims?.sub) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { channelId } = await params;

  // Must be an enrolled member of this secure channel to post.
  const member = await db.channelMember.findUnique({
    where: { channelId_tideSub: { channelId, tideSub: claims.sub } },
  });
  if (!member) return NextResponse.json({ error: "not a channel member" }, { status: 403 });

  const body = await req.json().catch(() => ({}));
  const ciphertext: unknown = body?.ciphertext;
  if (typeof ciphertext !== "string" || ciphertext.length === 0) {
    return NextResponse.json({ error: "ciphertext required" }, { status: 400 });
  }

  try {
    const message = await postCiphertext(channelId, ciphertext);
    return NextResponse.json({ message });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 502 });
  }
}
