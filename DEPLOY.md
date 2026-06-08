# Deploying Tidecord

## Read this first — Tidecord is NOT serverless-friendly

Two parts need a **continuously-running Node process**, so Vercel/Netlify
serverless won't work as-is:

- **The bot** holds a persistent gateway WebSocket to Discord.
- **The web tier** uses **SSE** (`/api/channels/:id/stream`) + an **in-memory
  relay** (`src/lib/relay.ts`) to fan out live messages. Multiple lambdas can't
  share in-memory state, and serverless kills long SSE connections.

→ Deploy on a **single always-on Node host**: a VPS (Docker), Fly.io, Railway,
or Render. You run **two processes** — web (`next start`) + bot
(`tsx bot/index.ts`) — sharing one Postgres. (To scale horizontally later,
replace the in-memory relay with Redis pub/sub.)

---

## 1. Database → Postgres

SQLite (local dev default) won't persist on most hosts. For production:

```prisma
// prisma/schema.prisma
datasource db {
  provider = "postgresql"   // was: sqlite
  url      = env("DATABASE_URL")
}
```
Use a hosted Postgres (Supabase / Neon / RDS / the compose service below), then:
```bash
npx prisma db push   # or: npx prisma migrate deploy
```

## 2. Environment (on the host)

```bash
NEXT_PUBLIC_APP_URL=https://chat.yourdomain.com         # public HTTPS URL
NEXT_PUBLIC_DISCORD_CLIENT_ID=1513409868617486467       # baked at BUILD time
DISCORD_BOT_TOKEN=...                                    # server-only
INTERNAL_RELAY_SECRET=<long random>                      # bot ↔ web shared secret
APP_INTERNAL_URL=http://localhost:3000                  # how the bot reaches web
DATABASE_URL=postgres://user:pass@host:5432/tidecord
```
`NEXT_PUBLIC_*` are inlined when you `npm run build` — set them **before** building.

## 3. TideCloak — bind the production origin

The adapter is origin-bound. Register your prod domain and re-export the adapter:
```bash
npm run setup:tidecloak -- --add-origin https://chat.yourdomain.com
```
Confirm `public/adapter.json` gained `client-origin-auth-https://chat.yourdomain.com`
(the command checks this). That also adds `https://chat.yourdomain.com/auth/redirect`
to the client's redirect URIs. Ship the updated `adapter.json` (it's imported into
the build).

## 4. Discord portal

- **Bot** → enable **MESSAGE CONTENT** intent.
- Invite the bot to your servers — OAuth2 URL Generator: scope `bot`; permissions
  **View Channels, Send Messages, Manage Webhooks, Read Message History**.
- No Activity / Embedded App needed (Phase 0 showed it's not viable — see PLAN §11).

## 5. Build & run (two processes)

```bash
npm ci
npm run build
npm run start    # web on :3000
npm run bot      # in a second service/process
```
Put both under a supervisor (pm2 / systemd / container) so they restart on crash.

## 6. TLS

Front the web app with HTTPS (Caddy, nginx, Cloudflare Tunnel, or your host's TLS).
Both Tide and Discord require HTTPS in production.

---

## Option A — Docker Compose (recommended for a VPS)

Files included in this repo: `Dockerfile`, `docker-compose.yml`, `.dockerignore`.

```bash
# set build-time public vars + runtime secrets in .env first
docker compose build \
  --build-arg NEXT_PUBLIC_DISCORD_CLIENT_ID=1513409868617486467 \
  --build-arg NEXT_PUBLIC_APP_URL=https://chat.yourdomain.com
docker compose up -d
docker compose exec web npx prisma db push   # first run only
```
This brings up `postgres`, `web` (:3000), and `bot` (same image, different command,
reaching the web service at `http://web:3000`). Put a TLS reverse proxy in front of
`web`.

## Option B — Fly.io / Railway

- One app, **two processes** (web + bot) — e.g. a Fly `[processes]` block or two
  Railway services from the same repo.
- Attach a managed **Postgres**; set `DATABASE_URL`.
- Set `APP_INTERNAL_URL` to the internal address the bot uses to reach the web
  process.
- Set the `NEXT_PUBLIC_*` build vars in the build environment.

---

## Option C — Azure Container Apps (recommended on Azure)

Best Azure fit: two always-on container apps (web + bot) from one image, plus
Azure Database for PostgreSQL. **Why not Azure Functions / static hosting:** the
bot needs a persistent gateway socket and the web tier uses SSE + an in-memory
relay — both need an always-on instance pinned to **one replica**.

### 0. Prereqs
```bash
az login
az extension add --name containerapp --upgrade
RG=tidecord-rg; LOC=eastus
ACR=tidecord$RANDOM            # globally unique, lowercase
ENV=tidecord-env
az group create -n $RG -l $LOC
az acr create -n $ACR -g $RG --sku Basic --admin-enabled true
az containerapp env create -n $ENV -g $RG -l $LOC
```

### 1. Postgres (Flexible Server)
```bash
PG=tidecord-pg-$RANDOM
az postgres flexible-server create -g $RG -n $PG -l $LOC \
  --tier Burstable --sku-name Standard_B1ms \
  --admin-user tideadmin --admin-password '<STRONG_PASS>' \
  --database-name tidecord --public-access 0.0.0.0
# DATABASE_URL (note sslmode=require — Prisma needs SSL on Azure PG):
DB_URL="postgres://tideadmin:<STRONG_PASS>@$PG.postgres.database.azure.com:5432/tidecord?sslmode=require"
```
Switch `prisma/schema.prisma` provider to `postgresql` before building.

### 2. Build the image in ACR (first pass — placeholder app URL)
`NEXT_PUBLIC_APP_URL` is baked at build, but you don't know the web FQDN yet, so
build once, get the FQDN, then rebuild. (Or skip the dance with a custom domain.)
```bash
az acr build -r $ACR -t tidecord:latest \
  --build-arg NEXT_PUBLIC_DISCORD_CLIENT_ID=1513409868617486467 \
  --build-arg NEXT_PUBLIC_APP_URL=https://placeholder .
```

### 3. Web app (external ingress, single replica)
```bash
az containerapp create -n tidecord-web -g $RG --environment $ENV \
  --image $ACR.azurecr.io/tidecord:latest --registry-server $ACR.azurecr.io \
  --target-port 3000 --ingress external \
  --min-replicas 1 --max-replicas 1 \
  --secrets bot-token='<DISCORD_BOT_TOKEN>' relay-secret='<RANDOM>' db-url="$DB_URL" \
  --env-vars DISCORD_BOT_TOKEN=secretref:bot-token \
             INTERNAL_RELAY_SECRET=secretref:relay-secret \
             DATABASE_URL=secretref:db-url

WEB=$(az containerapp show -n tidecord-web -g $RG \
       --query properties.configuration.ingress.fqdn -o tsv)
echo "https://$WEB"
```
`--min-replicas 1 --max-replicas 1` is **required**: the in-memory relay + SSE
only work on a single instance (scale out → move the relay to Redis first).

### 4. Bind origin + rebuild with the real URL
```bash
npm run setup:tidecloak -- --add-origin "https://$WEB"   # updates public/adapter.json
az acr build -r $ACR -t tidecord:latest \
  --build-arg NEXT_PUBLIC_DISCORD_CLIENT_ID=1513409868617486467 \
  --build-arg NEXT_PUBLIC_APP_URL="https://$WEB" .
az containerapp update -n tidecord-web -g $RG --image $ACR.azurecr.io/tidecord:latest
```

### 5. DB schema
```bash
az containerapp exec -n tidecord-web -g $RG --command "npx prisma db push"
```

### 6. Bot app (no ingress, single replica)
```bash
az containerapp create -n tidecord-bot -g $RG --environment $ENV \
  --image $ACR.azurecr.io/tidecord:latest --registry-server $ACR.azurecr.io \
  --ingress disabled --min-replicas 1 --max-replicas 1 \
  --command "/bin/sh" --args "-c" "npm run bot" \
  --secrets bot-token='<DISCORD_BOT_TOKEN>' relay-secret='<RANDOM>' db-url="$DB_URL" \
  --env-vars DISCORD_BOT_TOKEN=secretref:bot-token \
             INTERNAL_RELAY_SECRET=secretref:relay-secret \
             DATABASE_URL=secretref:db-url \
             APP_INTERNAL_URL="https://$WEB"
```
`INTERNAL_RELAY_SECRET` **must match** the web app's value. The bot reaches the
web app at its public HTTPS FQDN (the relay endpoint is secret-gated).

### 7. Discord
Bot → Message Content intent on; invite with Manage Webhooks. Done — open
`https://$WEB/app?channel=<id>`.

### Azure notes
- **Custom domain:** map one to `tidecord-web` (`az containerapp hostname add` +
  managed cert), set `NEXT_PUBLIC_APP_URL` to it, register that origin instead of
  the `*.azurecontainerapps.io` FQDN, and skip the rebuild dance.
- **SSE idle timeout:** our stream sends a 25 s heartbeat, under ACA's ingress
  idle timeout — keeps the connection open.
- **Cost:** min-replicas 1 on two apps means no scale-to-zero (required here).
  Burstable PG + Consumption ACA is the cheap tier.

### Alternatives on Azure
- **App Service (Web App for Containers):** run the web app with **Always On** +
  WebSockets enabled; run the bot as a **Continuous WebJob** or a second App
  Service. Workable but fiddlier for two processes than Container Apps.
- **A single VM:** install Docker and `docker compose up` with the compose file in
  this repo. Simplest mental model, most ops.

## Checklist

- [ ] Prisma provider = postgresql, `DATABASE_URL` set, `prisma db push` run
- [ ] `NEXT_PUBLIC_DISCORD_CLIENT_ID` + `NEXT_PUBLIC_APP_URL` set **before build**
- [ ] `DISCORD_BOT_TOKEN`, `INTERNAL_RELAY_SECRET`, `APP_INTERNAL_URL` set
- [ ] `adapter.json` re-exported for the prod origin (`--add-origin`)
- [ ] Bot has Message Content intent + invited with Manage Webhooks
- [ ] HTTPS in front of the web app
- [ ] web + bot both running under a supervisor
