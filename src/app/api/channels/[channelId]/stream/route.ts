import { verifyDoken } from "@/lib/auth-server";
import { subscribe } from "@/lib/relay";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ channelId: string }> };

/**
 * Server-Sent Events stream of new ciphertext messages for a channel.
 *
 * The doken is passed as a query param (`?token=`) because EventSource can't set
 * an Authorization header. Each `message` event carries one ciphertext message;
 * the client decrypts it locally.
 */
export async function GET(req: Request, { params }: Ctx) {
  const { channelId } = await params;
  // EventSource can't send headers, so the SSE stream authenticates with a
  // ?token= query param (read by verifyDoken) and allows bearer. It's read-only
  // ciphertext relay; mutating routes require DPoP.
  const claims = await verifyDoken(req, { allowBearer: true });
  if (!claims?.sub) return new Response("unauthorized", { status: 401 });

  const encoder = new TextEncoder();
  let unsubscribe: () => void = () => {};
  let heartbeat: ReturnType<typeof setInterval>;

  const stream = new ReadableStream({
    start(controller) {
      const send = (event: string, data: unknown) => {
        controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
      };
      send("ready", { channelId });

      unsubscribe = subscribe(channelId, (msg) => {
        try {
          send("message", msg);
        } catch {
          /* controller closed */
        }
      });

      // Keep intermediaries from closing an idle connection.
      heartbeat = setInterval(() => {
        try {
          controller.enqueue(encoder.encode(": ping\n\n"));
        } catch {
          /* closed */
        }
      }, 25_000);

      req.signal.addEventListener("abort", () => {
        clearInterval(heartbeat);
        unsubscribe();
        try {
          controller.close();
        } catch {
          /* already closed */
        }
      });
    },
    cancel() {
      clearInterval(heartbeat);
      unsubscribe();
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    },
  });
}
