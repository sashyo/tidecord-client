# Tidecord

A **ToS-compliant, E2E-encrypted Discord app**: messages live in real Discord
channels as ciphertext (the native client shows gibberish), and all keys are
rooted in **TideCloak**. Crypto model lifted from [`zerolayer`](../zerolayer),
re-keyed per-channel. Full design in [PLAN.md](PLAN.md).

> **Status: Phase 0 — the gating spike.** Nothing else is built yet. The whole
> architecture depends on one unknown: *can TideCloak's SWE iframe complete an
> encrypt/decrypt round-trip while nested inside a Discord Activity iframe?*
> This repo is the minimal experiment that answers it.

```
Discord client ──frames──► our Activity (iframe) ──frames──► TideCloak SWE
```

If the SWE survives that double nesting, we proceed Activity-only. If it only
works in a plain tab, we add a companion onboarding tab (or fall back to a
standalone client + bot). See PLAN.md §9 R1/R2.

---

## What's here

| Path | Role |
|---|---|
| `src/app/page.tsx` | the spike UI — Discord boot + Tide login + crypto round-trip |
| `src/lib/discord.ts` | Embedded App SDK boot (detects Activity vs plain tab) |
| `src/lib/crypto.ts` | E2EE primitives ported from zerolayer (per-channel) |
| `src/components/providers/TideCloakProvider.tsx` | mounts TideCloak + the SWE |
| `next.config.ts` | CSP allowing Discord→us framing **and** us→SWE framing |
| `public/adapter.json` | **placeholder** — replace with the real TideCloak export |

---

## Quick start

```bash
npm install
npm run init               # writes .env, generates the relay secret, creates the DB
npm run setup:tidecloak    # writes public/adapter.json (enter admin password)
npm run dev                # http://localhost:3000 → log in → "Run round-trip"
```

That's **Milestone 1** (TideCloak + crypto, no Discord). For the full
encrypt→Discord→decrypt loop and the in-Discord spike, see **[TESTING.md](TESTING.md)**.

## Setup

### 1. TideCloak — automated
One command sets up the realm and writes `public/adapter.json` (defaults target
`https://login.dauth.me`, realm `tidecord`, client `tidecord-app`):

```bash
npm run setup:tidecloak          # full setup; creates the realm if absent
npm run adapter                  # re-export adapter.json only (realm already set up)
```

It authenticates as the master admin (prompts for the password, hidden), and:
- if the realm **exists** → just exports `adapter.json`;
- if **not** → runs the canonical Tide bootstrap (`setUpTideRealm` → IGA → the
  `_tide_x.selfencrypt`/`_tide_x.selfdecrypt` voucher roles → admin user →
  `tide-realm-admin` → **interactive Tide account-link** (prints a URL to open)
  → sign IdP → export).

Override any default via flags or env (see `.env.example`):
```bash
npm run setup:tidecloak -- --url https://login.dauth.me --realm tidecord \
  --client tidecord-app --app-url https://your-tunnel.dev --email you@org
```

### 2. Discord application
At <https://discord.com/developers/applications>:
1. **New Application**, copy the **Application ID**.
2. **Activities → enable**; under **URL Mappings**, map root `/` to your public
   HTTPS URL (see step 4).
3. (Later phases) add a **Bot**, enable the **Message Content** intent, and note
   the bot token + client secret.

### 3. Env
```bash
cp .env.example .env
# set NEXT_PUBLIC_DISCORD_CLIENT_ID and NEXT_PUBLIC_APP_URL
```

### 4. Public HTTPS URL
Discord loads Activities over HTTPS through its proxy, so `localhost` won't do.
Expose your dev server with a tunnel:
```bash
npm run dev            # starts on :3000
# in another shell, e.g.:
cloudflared tunnel --url http://localhost:3000
# put the https URL in NEXT_PUBLIC_APP_URL and the Discord URL Mapping
```

---

## Running the spike

The page runs in two contexts — run **both**:

### A. Baseline — plain browser tab
Open the tunnel URL directly in a browser.
- *Discord context* shows **plain browser tab (baseline)**.
- Log in with Tide → run the round-trip. Should go **green**.
- Confirms the crypto works at all; it does not test the nesting.

### B. The real test — inside Discord
Launch the app as an Activity inside Discord (App Launcher / a voice channel).
- *Discord context* shows **inside Discord Activity**.
- Log in with Tide → run the round-trip.

### Interpreting the result
| Plain tab | In Discord | Verdict |
|---|---|---|
| ✅ | ✅ | **Phase 0 PASSED** — proceed Activity-only (PLAN §8 Phase 1) |
| ✅ | ❌ at login/SWE | nesting blocks the SWE → companion-tab fallback (R2) |
| ✅ | ❌ at crypto only | SWE loads but Fabric calls blocked by CSP/proxy → adjust `connect-src` |
| ❌ | — | TideCloak/adapter misconfigured — fix before testing in Discord |

The most likely failure point is the **TideCloak OIDC redirect** inside the
sandbox, not the crypto itself.

---

## Develop / build

```bash
npm run dev          # dev server
npm run build        # production build (passes today)
npm run type-check   # tsc --noEmit
```

## Next step

Run the spike in Discord. The outcome decides Phase 1 — see
[PLAN.md](PLAN.md) §8 and the risk table §9.
