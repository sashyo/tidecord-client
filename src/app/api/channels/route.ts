import { NextResponse } from "next/server";
import { verifyDoken } from "@/lib/auth-server";
import { listBotChannels } from "@/lib/discord-rest";

export const runtime = "nodejs";

/**
 * Where the bot lives — every guild + text channel the bot can see, so the
 * client can show a picker of channels to open. Requires a valid Tide doken.
 */
export async function GET(req: Request) {
  const claims = await verifyDoken(req.headers.get("authorization"));
  if (!claims?.sub) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  try {
    const guilds = await listBotChannels();
    return NextResponse.json({ guilds });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 502 });
  }
}
