# Testing Tidecord from scratch

Test in **three milestones**, smallest blast radius first. Milestone 1 needs no
Discord at all — it validates the hardest part (TideCloak + the SWE crypto). Only
Milestone 3 needs the tunnel + in-Discord launch (the Phase 0 spike).

```
Milestone 1 ──► TideCloak + crypto round-trip      (plain browser tab, no Discord)
Milestone 2 ──► full encrypt→Discord→decrypt loop   (Discord bot, plain tab)
Milestone 3 ──► the same, but launched INSIDE Discord (the spike / Phase 0 gate)
```

## Prerequisites
- Node 20.12+
- Master admin credentials for the TideCloak instance (`https://login.dauth.me`)
- (Milestone 2+) a Discord account and a server you own
- (Milestone 3) a tunnel tool (`cloudflared` or `ngrok`)

---

## One-time init

```bash
npm install        # if not already
npm run init       # writes .env, generates the relay secret, creates the DB
```

`npm run init` prompts for the app URL and (optionally) Discord IDs, generates
`INTERNAL_RELAY_SECRET`, runs `prisma db push`, and prints this runbook. Leave the
Discord answers blank to do Milestone 1 first.

---

## Milestone 1 — TideCloak only (no Discord)

```bash
npm run setup:tidecloak        # enter the master admin password when prompted
```
- If realm `tidecord` is **new**: the script bootstraps it and prints a **Tide
  account-link URL** — open it, complete linking, and it continues, then writes
  `public/adapter.json`.
- If it already exists: it just exports `public/adapter.json`.
- Use `--app-url http://localhost:3000` (the default) so the client's redirect
  URIs include localhost.

```bash
npm run dev                    # http://localhost:3000
```
Open **http://localhost:3000** (the spike page):
1. *Discord context* shows "plain browser tab (baseline)".
2. Click **Log in with Tide** → complete login.
3. Click **Run round-trip**.

✅ **Pass** = the round-trip goes green ("SWE works in this context"). That proves
TideCloak auth + `doEncrypt`/`doDecrypt` + the SWE iframe all work. If this fails,
fix it before touching Discord (usually: placeholder `adapter.json`, or the app
URL isn't in the client's redirect URIs).

---

## Milestone 2 — full loop (Discord bot, plain tab)

### a. Create the Discord app + bot
At <https://discord.com/developers/applications>:
1. **New Application** → copy the **Application ID** → `NEXT_PUBLIC_DISCORD_CLIENT_ID`.
2. **Bot** → **Reset Token** → copy → `DISCORD_BOT_TOKEN`.
3. **Bot** → enable **MESSAGE CONTENT INTENT** (required to read ciphertext).
4. **OAuth2 → URL Generator**: scopes `bot` + `applications.commands`; bot
   permissions **View Channels**, **Send Messages**, **Manage Webhooks**, **Read
   Message History**. Open the generated URL → add the bot to your test server.

### b. Get a channel id
Discord → Settings → Advanced → **Developer Mode** on. Right-click a text channel
→ **Copy Channel ID**.

### c. Configure + run
Put the IDs in `.env` (or re-run `npm run init`), then two terminals:
```bash
npm run dev        # terminal 1
npm run bot        # terminal 2  → should log "online as <bot> → relaying to …"
```

### d. Drive it
Open **http://localhost:3000/app?channel=&lt;channel_id&gt;**
1. Log in with Tide (if not already).
2. The view enrolls you and creates the channel epoch (you're the first member).
3. Type a message → **Send**.

✅ **Pass** =
- In the **native Discord** client, the channel shows a message authored by your
  name with an **`APP`** badge whose content is base64 **gibberish**.
- In the **Tidecord** tab, the same message is shown **decrypted**.
- `npm run bot` logs `ciphertext in #… → relay`.

To test multi-member decrypt: open a second browser profile, log in as a second
Tide user, open the same `/app?channel=…`. They enroll and **wait**; when your
first tab is open it reconciles (wraps the epoch for them) and they start
decrypting within a few seconds.

---

## Milestone 3 — inside Discord (Phase 0 spike)

This is the real test of whether the SWE survives nesting in Discord's Activity.

### a. Tunnel
```bash
cloudflared tunnel --url http://localhost:3000
# copy the https URL it prints
```
Set `NEXT_PUBLIC_APP_URL` to that URL, and make sure it's in the TideCloak
client's redirect URIs / web origins:
```bash
npm run setup:tidecloak -- --app-url https://<your-tunnel> --export-only
# (for an existing realm you may need to add the redirect URI in the TideCloak
#  admin console; the export refreshes adapter.json regardless)
```
Restart `npm run dev` so it picks up the new env.

### b. Register the Activity
Developer Portal → your app → **Activities** → enable. Under **URL Mappings**, map
root `/` → your tunnel URL.

### c. Launch
In Discord, open the App Launcher (or a voice channel) and start your activity.
It loads `/app`, picks up the channel from the Embedded SDK, and you log in + chat
exactly as in Milestone 2.

✅ **Pass (Phase 0)** = login + the message round-trip work **inside Discord**.
❌ If login/SWE fails only here (works in a plain tab) → the nested-iframe
fallback applies (companion onboarding tab — see PLAN.md §9 R2).

---

## Troubleshooting

| Symptom | Likely cause |
|---|---|
| API calls return **401** | `adapter.json` is the placeholder, or app URL not in redirect URIs — re-run `setup:tidecloak` |
| Spike SWE blank / hangs | CSP / redirect — check the browser console; verify `frame-src 'self' *` |
| Bot can't post | missing **Manage Webhooks** permission, or wrong channel id |
| **403 "not a channel member"** | you didn't enroll (open `/app` first), or you're a different Tide user |
| Messages don't appear live | `npm run bot` not running, or `INTERNAL_RELAY_SECRET` mismatch between app and bot |
| Native client shows nothing | bot lacks **Message Content** intent, or content didn't match the ciphertext sniff |
