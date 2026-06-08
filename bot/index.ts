/**
 * Tidecord bot — the ToS-compliant live transport.
 *
 * It is a DUMB CIPHERTEXT PIPE. It never holds an epoch key or any plaintext:
 * it watches the gateway and forwards ciphertext messages to the web tier
 * (/api/internal/relay), which fans them out to connected Activity clients over
 * SSE. The Activity decrypts locally.
 *
 * Posting is done server-side via webhooks (src/lib/discord-rest.ts), so the bot
 * is read-only here.
 *
 * Run:  npm run bot   (needs DISCORD_BOT_TOKEN, INTERNAL_RELAY_SECRET, APP_URL)
 */

import { Client, GatewayIntentBits, Events } from "discord.js";

// Best-effort .env load (Node 20.12+). Otherwise export the vars yourself.
const loadEnvFile = (process as { loadEnvFile?: (p?: string) => void }).loadEnvFile;
try {
  loadEnvFile?.(".env");
} catch {
  /* env provided some other way */
}

const TOKEN = process.env.DISCORD_BOT_TOKEN;
const RELAY_URL = `${process.env.APP_INTERNAL_URL ?? "http://localhost:3000"}/api/internal/relay`;
const RELAY_SECRET = process.env.INTERNAL_RELAY_SECRET ?? "";

if (!TOKEN) {
  console.error("DISCORD_BOT_TOKEN is not set — see .env.example");
  process.exit(1);
}
if (!RELAY_SECRET) {
  console.warn("[bot] INTERNAL_RELAY_SECRET not set — relay POSTs will be rejected (403)");
}

// Tidecord payload: optional "N|" epoch-version prefix + base64(iv ‖ AES-GCM ct).
const CIPHERTEXT_RE = /^(?:\d+\|)?[A-Za-z0-9+/]{16,}={0,2}$/;

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent, // privileged — enable in the dev portal
  ],
});

client.once(Events.ClientReady, (c) => {
  console.log(`[bot] online as ${c.user.tag} → relaying to ${RELAY_URL}`);
});

client.on(Events.MessageCreate, async (msg) => {
  // Only relay webhook posts (our Tidecord webhook). A message a user typed or
  // pasted directly has no webhookId → ignored here; the relay endpoint also
  // checks the id matches the channel's Tidecord webhook.
  if (!msg.webhookId) return;
  if (!CIPHERTEXT_RE.test(msg.content)) return;

  const payload = {
    channelId: msg.channelId,
    webhookId: msg.webhookId,
    message: {
      id: msg.id,
      author: msg.author?.username ?? "Tidecord",
      content: msg.content,
      timestamp: msg.createdAt.toISOString(),
      avatar: msg.author?.displayAvatarURL?.() ?? null,
    },
  };

  try {
    const res = await fetch(RELAY_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-relay-secret": RELAY_SECRET },
      body: JSON.stringify(payload),
    });
    if (!res.ok) console.warn(`[bot] relay ${res.status} for msg ${msg.id}`);
  } catch (e) {
    console.warn(`[bot] relay failed for msg ${msg.id}:`, (e as Error).message);
  }
});

void client.login(TOKEN);
