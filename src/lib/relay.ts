import "server-only";

/**
 * In-memory pub/sub for live message fan-out.
 *
 * The bot process receives gateway events and POSTs them to /api/internal/relay,
 * which calls publish(). Browser clients hold an SSE connection served by
 * /api/channels/:id/stream, which registers a subscriber here.
 *
 * Single-instance only — fine for dev and a single server. For multi-instance
 * deployment, swap this for Redis pub/sub or a hosted realtime service. The
 * payloads are ciphertext, so the broker never sees plaintext.
 */

import type { PostedMessage } from "@/lib/discord-rest";

type Subscriber = (msg: PostedMessage) => void;

const channels = new Map<string, Set<Subscriber>>();

export function subscribe(channelId: string, fn: Subscriber): () => void {
  let set = channels.get(channelId);
  if (!set) {
    set = new Set();
    channels.set(channelId, set);
  }
  set.add(fn);
  return () => {
    set!.delete(fn);
    if (set!.size === 0) channels.delete(channelId);
  };
}

export function publish(channelId: string, msg: PostedMessage): number {
  const set = channels.get(channelId);
  if (!set) return 0;
  for (const fn of set) {
    try {
      fn(msg);
    } catch {
      /* drop a broken subscriber silently */
    }
  }
  return set.size;
}
