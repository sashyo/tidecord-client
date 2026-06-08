import { NextResponse } from "next/server";
import { publish } from "@/lib/relay";
import { channelWebhookId, type PostedMessage } from "@/lib/discord-rest";

export const runtime = "nodejs";

/**
 * Bot → web bridge. The bot process POSTs gateway-observed ciphertext messages
 * here; we fan them out to SSE subscribers. Authenticated with a shared secret
 * (INTERNAL_RELAY_SECRET) — this is server-to-server, not a user endpoint.
 */
export async function POST(req: Request) {
  const secret = process.env.INTERNAL_RELAY_SECRET;
  if (!secret || req.headers.get("x-relay-secret") !== secret) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }

  const body = await req.json().catch(() => null);
  const channelId: unknown = body?.channelId;
  const message: PostedMessage | undefined = body?.message;
  const webhookId: unknown = body?.webhookId;
  if (typeof channelId !== "string" || !message?.id || typeof message.content !== "string") {
    return NextResponse.json({ error: "channelId and message{id,content} required" }, { status: 400 });
  }

  // Only relay messages from THIS channel's Tidecord webhook — ignore anything
  // a user posted directly (even if it looks like ciphertext).
  try {
    const expected = await channelWebhookId(channelId);
    if (webhookId !== expected) {
      return NextResponse.json({ ok: true, delivered: 0, ignored: "not the Tidecord webhook" });
    }
  } catch {
    return NextResponse.json({ ok: true, delivered: 0, ignored: "webhook lookup failed" });
  }

  const delivered = publish(channelId, message);
  return NextResponse.json({ ok: true, delivered });
}
