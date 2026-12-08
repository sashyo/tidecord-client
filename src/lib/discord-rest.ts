import "server-only";

/**
 * Minimal Discord REST client (bot token), used server-side by the API routes.
 *
 * Raw fetch against the v10 API — deliberately NOT discord.js, so the heavy
 * node-only library never ends up in the Next bundle. The bot process uses
 * discord.js for the gateway; the web tier just needs REST for posting and
 * reading ciphertext.
 *
 * Posting goes through a per-channel webhook so the displayed author is the
 * real sender's name/avatar (native Discord still shows an `APP` badge).
 */

const API = "https://discord.com/api/v10";
const WEBHOOK_NAME = "Tidecord";

function botToken(): string {
  const t = process.env.DISCORD_BOT_TOKEN;
  if (!t) throw new Error("DISCORD_BOT_TOKEN not set");
  return t;
}

/**
 * Discord REST call. Honours 429 rate limits: waits for `Retry-After` (seconds)
 * and retries a few times, instead of failing the whole request.
 */
async function discord(path: string, init?: RequestInit, attempts = 4): Promise<Response> {
  for (let i = 0; ; i++) {
    const res = await fetch(`${API}${path}`, {
      ...init,
      headers: {
        Authorization: `Bot ${botToken()}`,
        "Content-Type": "application/json",
        ...(init?.headers ?? {}),
      },
    });
    if (res.status !== 429 || i >= attempts - 1) return res;
    const retryAfter = Number(res.headers.get("retry-after") ?? "1");
    await new Promise((r) => setTimeout(r, Math.min(Math.max(retryAfter, 0.5), 10) * 1000));
  }
}

interface Webhook {
  id: string;
  token?: string;
  name?: string;
}

// Cache the per-channel webhook so we don't re-list on every post.
const webhookCache = new Map<string, { id: string; token: string }>();

async function getOrCreateWebhook(channelId: string): Promise<{ id: string; token: string }> {
  const cached = webhookCache.get(channelId);
  if (cached) return cached;

  const listRes = await discord(`/channels/${channelId}/webhooks`);
  if (listRes.ok) {
    const hooks: Webhook[] = await listRes.json();
    const existing = hooks.find((h) => h.name === WEBHOOK_NAME && h.token);
    if (existing?.token) {
      const v = { id: existing.id, token: existing.token };
      webhookCache.set(channelId, v);
      return v;
    }
  }

  const createRes = await discord(`/channels/${channelId}/webhooks`, {
    method: "POST",
    body: JSON.stringify({ name: WEBHOOK_NAME }),
  });
  if (!createRes.ok) {
    throw new Error(`create webhook ${createRes.status}: ${await createRes.text().catch(() => "")}`);
  }
  const hook: Webhook = await createRes.json();
  if (!hook.token) throw new Error("created webhook has no token");
  const v = { id: hook.id, token: hook.token };
  webhookCache.set(channelId, v);
  return v;
}

export interface PostedMessage {
  id: string;
  author: string;
  content: string;
  timestamp: string;
  avatar?: string | null;
}

/** Post ciphertext into a channel via the channel webhook. We do NOT override
 *  the webhook username/avatar, so messages post under the webhook's own name
 *  (the bot/app name) rather than the sender's Tide name. */
export async function postCiphertext(
  channelId: string,
  ciphertext: string,
): Promise<PostedMessage> {
  const { id, token } = await getOrCreateWebhook(channelId);
  const res = await fetch(`${API}/webhooks/${id}/${token}?wait=true`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      content: ciphertext,
      allowed_mentions: { parse: [] }, // ciphertext can't ping; suppress anyway
    }),
  });
  if (!res.ok) {
    throw new Error(`webhook execute ${res.status}: ${await res.text().catch(() => "")}`);
  }
  const m = await res.json();
  return {
    id: m.id,
    author: m.author?.username ?? "Tidecord",
    content: m.content,
    timestamp: m.timestamp,
    avatar: null,
  };
}

interface RawMessage {
  id: string;
  content: string;
  timestamp: string;
  webhook_id?: string;
  author?: { username?: string; avatar?: string | null };
}

/** The id of this channel's Tidecord webhook (cached). Used to trust only our
 *  own webhook's messages and ignore anything a user posts directly. */
export async function channelWebhookId(channelId: string): Promise<string> {
  return (await getOrCreateWebhook(channelId)).id;
}

/** Fetch recent messages from a channel (newest first; we reverse to
 *  chronological). Returns ONLY messages posted by the Tidecord webhook — a
 *  message a person typed/pasted into the channel directly (even if it looks
 *  like ciphertext) is ignored, which blocks injection/replay/noise. */
export async function fetchMessages(channelId: string, limit = 50): Promise<PostedMessage[]> {
  const webhookId = await channelWebhookId(channelId);
  const res = await discord(`/channels/${channelId}/messages?limit=${Math.min(limit, 100)}`);
  if (!res.ok) {
    throw new Error(`fetch messages ${res.status}: ${await res.text().catch(() => "")}`);
  }
  const rows: RawMessage[] = await res.json();
  return rows
    .filter((m) => m.webhook_id === webhookId && CIPHERTEXT_RE.test(m.content))
    .map((m) => ({
      id: m.id,
      author: m.author?.username ?? "Tidecord",
      content: m.content,
      timestamp: m.timestamp,
      avatar: m.author?.avatar ?? null,
    }))
    .reverse();
}

export interface GuildChannels {
  guildId: string;
  guildName: string;
  channels: { id: string; name: string }[];
}

const CHANNEL_CACHE_MS = 60_000;
let channelCache: { at: number; data: GuildChannels[] } | null = null;

/** List the text channels of every guild the bot is in — for the channel picker.
 *  Cached for a minute: each call fans out one Discord request per guild, which
 *  otherwise trips Discord's rate limit on every page load. */
export async function listBotChannels(): Promise<GuildChannels[]> {
  if (channelCache && Date.now() - channelCache.at < CHANNEL_CACHE_MS) return channelCache.data;

  const gres = await discord("/users/@me/guilds");
  if (!gres.ok) throw new Error(`list guilds ${gres.status}`);
  const guilds: Array<{ id: string; name: string }> = await gres.json();

  const out: GuildChannels[] = [];
  for (const g of guilds.slice(0, 50)) {
    const cres = await discord(`/guilds/${g.id}/channels`);
    if (!cres.ok) continue;
    const chans: Array<{ id: string; name: string; type: number }> = await cres.json();
    out.push({
      guildId: g.id,
      guildName: g.name,
      channels: chans.filter((c) => c.type === 0).map((c) => ({ id: c.id, name: c.name })),
    });
  }
  channelCache = { at: Date.now(), data: out };
  return out;
}

/** Tidecord payload sniff: optional "N|" epoch-version prefix + base64(iv‖ct).
 *  Distinguishes our messages from ordinary chatter. */
export const CIPHERTEXT_RE = /^(?:\d+\|)?[A-Za-z0-9+/]{16,}={0,2}$/;
