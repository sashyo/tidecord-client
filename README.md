# Tidecord

A **ToS-compliant, E2E-encrypted Discord app**. Messages are stored in real
Discord channels as ciphertext (the native Discord client shows gibberish), and
keys are rooted in **TideCloak**. Design: [PLAN.md](PLAN.md). Testing milestones:
[TESTING.md](TESTING.md).

```
Browser / Discord Activity ──► Next.js app ──► Discord (webhook posts ciphertext)
                                   ▲                    │
                                   └── relay ◄── bot (gateway listener)
TideCloak (login, keys, DPoP) ◄── app
```

| Path | Role |
|---|---|
| `src/app/` | Next.js pages and API routes (channels, messages, keys, relay) |
| `src/components/providers/TideCloakProvider.tsx` | TideCloak auth + DPoP config |
| `src/lib/api.ts` | `apiFetch`: authenticated fetch via the TideCloak SDK |
| `src/lib/discord-rest.ts` | Discord REST: webhooks, guild and channel listing |
| `src/hooks/useMyKeys.ts` | per-user keypair, self-encrypted with TideCloak |
| `bot/index.ts` | Discord gateway listener that relays webhook messages to the app |
| `scripts/setup-tidecloak.ts` | creates and configures the TideCloak realm, writes `public/adapter.json` |
| `scripts/realm.json.template` | realm template imported by the setup script |
| `prisma/schema.prisma` | control-plane database (identities, key wraps, epochs) |

---

## Prerequisites

- Node.js 20.12 or newer (developed on 22)
- Docker (for local Postgres and a local TideCloak)
- A Discord account with a test server you can add a bot to
- An admin password you choose for the local TideCloak container

---

## 1. Install

```bash
git clone <repo> tidecord-client
cd tidecord-client
npm install
```

## 2. Local Postgres

The Prisma schema uses PostgreSQL. Run a dedicated container for Tidecord (the
port is chosen so it doesn't clash with other Postgres instances):

```bash
docker run -d --name tidecord-pg \
  -e POSTGRES_USER=tidecord -e POSTGRES_PASSWORD=<choose-a-password> \
  -e POSTGRES_DB=tidecord -p 5433:5432 postgres:16-alpine
```

Apply the schema:

```bash
npx prisma db push
```

## 3. Local TideCloak

Run the TideCloak dev image. Put the admin credentials in a file that isn't
committed (the repo ignores `.tidecloak-local.env`):

```bash
# .tidecloak-local.env  (chmod 600, do not commit)
KC_BOOTSTRAP_ADMIN_USERNAME=admin
KC_BOOTSTRAP_ADMIN_PASSWORD=<choose-a-password>
```

```bash
docker pull tideorg/tidecloak-dev:latest
docker run -d --name tidecloak-latest -p 8180:8080 \
  --env-file .tidecloak-local.env tideorg/tidecloak-dev:latest
```

Do not append a command such as `start-dev` to `docker run`; the image has its
own entrypoint. Wait about 40 seconds, then check
http://localhost:8180/realms/master returns JSON.

## 4. Environment

Copy the template and fill it in:

```bash
cp .env.example .env
```

Settings for local development:

| Variable | Value |
|---|---|
| `DATABASE_URL` | `postgres://tidecord:<password>@localhost:5433/tidecord` |
| `NEXT_PUBLIC_APP_URL` | `http://localhost:3000` |
| `APP_INTERNAL_URL` | `http://localhost:3000` |
| `TIDECLOAK_URL` | `http://localhost:8180` |
| `TIDECLOAK_REALM` | the realm name you choose in step 5, e.g. `tidecord-dev` |
| `NEXT_PUBLIC_DISCORD_CLIENT_ID` | your Discord application ID (step 7) |
| `DISCORD_BOT_TOKEN` | your bot token (step 7) |
| `INTERNAL_RELAY_SECRET` | any long random string, shared by bot and app |

Leave `NEXT_PUBLIC_DPOP` and `DPOP_REQUIRED` unset. DPoP is on by default and
the realm requires it.

Generate the relay secret with `openssl rand -hex 24` if you need one.

## 5. Create the TideCloak realm

Pick a realm name that doesn't exist yet on this TideCloak instance (a failed
run leaves a partial realm, so a new name is the safest retry). Then run:

```bash
npm run setup:tidecloak -- --url http://localhost:8180 \
  --realm <your-realm> --app-url http://localhost:3000
```

The script prompts for the master admin password (hidden) and an admin email.
It then:

1. imports the realm and initialises the Tide realm,
2. enables IGA and creates the voucher-gate roles,
3. creates the `admin` user and waits for you to link it.

**Account link (manual step).** The script prints a link like
`http://localhost:8180/realms/<realm>/login-actions/action-token?key=...`. Open it
in a browser and complete Tide account linking for `admin`. The script polls for
up to 10 minutes, then assigns `tide-realm-admin`, enables DPoP on the
`tidecord-app` client, and writes `public/adapter.json`.

If the link expires, re-run the command with a new realm name.

**Change requests.** Some changes, including the DPoP client change, may be
queued for quorum approval. Approve them in the TideCloak admin console
(http://localhost:8180, realm `<your-realm>`), signing in as `admin`. Until they're
approved, the app's API calls return 401.

To re-export `public/adapter.json` later (for example after a realm change):

```bash
npm run adapter -- --url http://localhost:8180 --realm <your-realm>
```

## 6. Discord application

The bot is what the app uses to read and post messages in Discord. You need one
Discord application, one bot user, and a test server you control.

### 6a. Create the application

1. Go to https://discord.com/developers/applications and click **New Application**.
   Give it a name (for example `Tidecord`).
2. On the **General Information** page, copy the **Application ID**. Put it in
   `.env` as `NEXT_PUBLIC_DISCORD_CLIENT_ID`.

### 6b. Create the bot and its token

1. In the left menu, open **Bot**. Discord creates a bot user with the application.
2. Under **Token**, click **Reset Token**, confirm, and copy the token once
   (Discord shows it only once). Put it in `.env` as `DISCORD_BOT_TOKEN`.
   If you lose it, reset again. The old token stops working.
3. Still on **Bot**, scroll to **Privileged Gateway Intents** and turn on
   **Message Content Intent**. Without it the bot receives webhook messages with
   empty content, so the relay has nothing to forward. Save the changes.
4. Optional: turn off **Public Bot** so only you can add the bot to other servers.

Keep the token secret. It can read and post as the bot in every server it's in.

### 6c. Invite the bot to your test server

1. Open **OAuth2 → URL Generator**.
2. Under **Scopes**, tick `bot` and `applications.commands`.
3. Under **Bot Permissions**, tick:
   - View Channels
   - Send Messages
   - Read Message History
   - Manage Webhooks (the app creates a `Tidecord` webhook in each channel it uses)
4. Copy the generated URL at the bottom of the page, open it in your browser,
   choose your test server, and authorise.

The bot must be in the server and able to see the channel. Discord only lists
text channels the bot can view, and the picker in the app shows only those.

### 6d. Find a channel ID

1. In Discord, open **User Settings → Advanced** and turn on **Developer Mode**.
2. Right-click the text channel you want and choose **Copy Channel ID**.
3. Open http://localhost:3000/app?channel=<that-id> to use it.

### 6e. Check the bot is working

With the app's `.env` filled in, start the bot:

```bash
npm run bot
```

It should print `[bot] online as <name>#<tag> → relaying to …`. If it prints
`DISCORD_BOT_TOKEN` errors or exits immediately, check the token in `.env`.

Activities (running the app inside Discord) need one more step. See the Discord
Activity section below.

## 7. Run

Two terminals:

```bash
npm run dev     # web app on http://localhost:3000
npm run bot     # Discord bot: should print "online as <bot>"
```

Open http://localhost:3000. Click **Log in with Tide**, then open
`/app?channel=<discord_channel_id>` for a channel the bot can see. Send a
message: it shows as ciphertext in Discord and decrypted in the app.

## Discord Activity (optional)

Discord loads Activities over HTTPS. Expose the dev server with a tunnel, put the
HTTPS URL in `NEXT_PUBLIC_APP_URL`, re-run the setup with `--app-url <tunnel>` so
its redirect URIs are added, and map the Activity's root URL to the tunnel.

---

## Sharing the setup with another host

If someone else runs the web app or the bot, they need only:

- **`DISCORD_BOT_TOKEN`**, a secret. Share it through a password manager or an
  end-to-end encrypted message, never in a Discord channel the bot reads.
- **`INTERNAL_RELAY_SECRET`**, if the bot and the app run on different machines.
  The value must match on both sides.

They also need `public/adapter.json` (public, not secret), the same
`TIDECLOAK_URL` and `TIDECLOAK_REALM`, and their own `DATABASE_URL`.

Do not share `TIDECLOAK_ADMIN_PASSWORD` or `.tidecloak-local.env`.

## Scripts

| Command | Purpose |
|---|---|
| `npm run dev` | web app |
| `npm run bot` | Discord bot |
| `npm run setup:tidecloak -- ...` | create a realm and export the adapter |
| `npm run adapter -- ...` | re-export `public/adapter.json` only |
| `npm run enable:dpop -- ...` | enable DPoP on the client of an existing realm |
| `npm run build` | production build |
| `npm run type-check` | `tsc --noEmit` |

## Known issues

- **Login needs working Tide ORKs.** Every token is signed by the Tide ORK
  network. As of this writing the ORKs reject tokens for the realms created
  locally, with `Not enough orks returned an ok response`, and the ORK logs show
  `unsupported protocol_mapper factory 'tide-roles-mapper'` and an
  `Index out of range` error on the `UIDs` table. Until the ORK side is fixed,
  logins stop at token signing. The setup script no longer adds the
  `tide-roles-mapper` mapper for new realms.
- **Discord rate limits.** The channel picker makes one Discord request per
  guild. Results are cached for 60 seconds, and 429 responses are retried.
- **Change requests.** Client and role changes can need quorum approval. Until
  they're approved, API calls return 401.

## Troubleshooting

| Symptom | Likely cause |
|---|---|
| `Key setup failed` / `doEncrypt is not a function` | the app is out of date; pull the latest code |
| `401` on `/api/channels` | session predates the DPoP change, or client change still pending approval; log out and in |
| `502` on token request | ORK signing failure (see Known issues), or the TideCloak container is down |
| `CORS` error on token request | the TideCloak returned 502; the CORS message is a side effect |
| frame-ancestors CSP error | TideCloak origin missing: set `TIDECLOAK_URL` and re-run `npm run dev` |
| `list guilds 429` | Discord rate limit; wait a minute or reload |
| setup `STRIPE_CHECKOUT_FAILED` or `KEYGEN_FAILED` | the TideCloak image or Tide vendor setup isn't ready; use the latest image and a new realm name |
| setup `createRole … 202` / `createUser → 202` | expected: IGA queued the change; the script approves it |
| 403 from the relay | `INTERNAL_RELAY_SECRET` differs between the bot and the app |

Tidecord's Discord bot must be in the channel with Read Message History, and the
channel must have a Tidecord webhook, which the app creates on the first send.
