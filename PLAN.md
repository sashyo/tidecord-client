# Tidecord — Plan

A ToS-compliant Discord app that adds **end-to-end encryption** on top of real
Discord channels. Discord stores only ciphertext; the official Discord client
shows gibberish; plaintext exists only inside our client, with all keys rooted
in **TideCloak**. The crypto model is lifted from
[`zerolayer`](../zerolayer); everything structural is delegated to Discord.

---

## 1. Goal & non-negotiables

**Goal**: People chat in normal Discord channels. With Tidecord installed, those
messages are E2E-encrypted — Discord (and anyone on the native client) sees only
ciphertext. Reading/writing requires a Tide identity.

**Non-negotiables**

1. **ToS-compliant.** No user tokens, no self-bots. Only bots, webhooks, OAuth2,
   and the Embedded App SDK (Activities) — all first-class Discord surfaces.
2. **True E2EE.** Decryption happens **only client-side**. No server (not the
   bot, not the control-plane, not Discord) ever holds a usable key or plaintext.
3. **Tide-mandatory.** No Tide identity → no private key → cannot decrypt. This is
   enforced cryptographically, not just by an access gate.
4. **Discord is the message store.** Ciphertext lives in real Discord channels so
   the native client renders it (as gibberish) and we inherit Discord's hosting,
   uptime, clients, reactions, pins, replies, and attachments.

---

## 2. Why this shape (decisions already made)

- **Not a self-bot client.** Acting as a user's real account requires a user
  token → ToS violation / ban. Rejected.
- **Not a bot alone.** A bot is backend-only; for it to show plaintext it would
  need the keys → not E2EE. Rejected as a standalone solution.
- **A Discord App = Bot + Activity.** The **Activity** (Embedded App SDK) is an
  iframe running our client-side crypto *inside* Discord — this is the client
  surface E2EE requires. The **bot** is a dumb ciphertext relay/store driver.
- **Per-channel epoch keys** (not per-server, as zerolayer used) — access maps
  1:1 to Discord channel membership; removing someone rotates only that channel.

---

## 3. Architecture

```
┌──────────────────────────── Discord client ───────────────────────────┐
│  Activity (iframe)  ── our UI ──────────────────────────────┐          │
│    • TideCloak login → unlock self-encrypted ECDH priv key   │          │
│    • crypto.ts: wrap/unwrap epoch, encrypt/decrypt message    │          │
│    • Message list (decrypt-on-render) + input (encrypt-send)  │          │
│    • nests the TideCloak SWE iframe  ← KEY RISK (see spike)   │          │
│  ───────────────────────────────────────────────────────────┘          │
│  Native channel view: shows the same messages as ciphertext gibberish    │
└──────────────────────────────────────────────────────────────────────────┘
         │ ciphertext in/out                       │ OIDC / SWE / Fabric
         ▼                                          ▼
┌─────────────────┐   reads gateway, writes   ┌──────────────────────────┐
│   Discord API   │◄──webhook/REST────────────│   Bot + Control-plane     │
│  (msg store +   │                           │  • ciphertext relay        │
│   gateway)      │──gateway events──────────►│  • identity link store     │
└─────────────────┘                           │  • epoch-key wrap store     │
                                              │  • validates Tide doken     │
                                              └──────────────────────────┘
                                                          │ OIDC
                                                          ▼
                                              ┌──────────────────────────┐
                                              │ TideCloak + ORK Fabric    │
                                              │ (crypto root — unchanged) │
                                              └──────────────────────────┘
```

**Four components, one repo:**

| Component | Responsibility | Ever sees plaintext / keys? |
|---|---|---|
| **Activity** | the client UI + all crypto | **yes** — plaintext, only here |
| **Bot** | relay ciphertext to/from channels (gateway in, webhook/REST out) | **no** — ciphertext only |
| **Control-plane** | identity link + epoch-key wraps; validate Tide doken | **no** — public keys + ciphertext keys only |
| **TideCloak + Fabric** | auth + unlock the self-encrypted private key | key shards (never whole) |

---

## 4. Crypto model (ported from zerolayer `crypto.ts`)

Unchanged primitives, re-keyed to **per channel**:

```
TideCloak self-encrypt  (identity-bound)
  └─► user ECDH P-256 private key            (encryptedPrivateKey, unlocked 1×/session)
        └─► per-CHANNEL AES-GCM-256 epoch key  (ECDH-ES wrapped per member)
              ├─► message ciphertext  AES-GCM(epoch, plaintext) → base64(iv‖ct)
              └─► attachment ciphertext (same epoch, file bytes)
```

- **User keypair**: ECDH P-256. Public key published; private key Tide-self-encrypted.
- **Channel epoch**: fresh AES-GCM-256 per secure channel; ECDH-ES wrapped to each
  member's public key; **rotated on member-leave** (version bump; old messages keep
  their `keyVersion` so history stays decryptable).
- **DMs**: out of scope v1 (bots can't access human DMs). If needed later, model as
  a private 2-person channel using the same epoch scheme.
- Drop the voice SDP HMAC (Discord owns voice).

---

## 5. Data model (control-plane — the *only* DB we run)

zerolayer's ~10-table schema collapses to two tables. Discord owns servers,
channels, members, roles, reactions, pins, invites, attachments.

```
identity
  discord_id   PK     -- from OAuth2 `identify`
  tide_sub            -- TideCloak subject
  username
  public_key          -- SPKI-DER base64 (the pubkey directory)
  encrypted_priv_key  -- Tide-self-encrypted PKCS8 (ciphertext only)

epoch_wrap
  channel_id          -- Discord channel id
  user_id   ─┐ PK
  version   ─┘
  ephemeral_pub       -- ECDH-ES wrap fields (= zerolayer ServerKey)
  iv
  wrapped_key

channel_meta
  channel_id  PK
  current_version     -- bumped on member-leave
```

(Optional: stash these inside a hidden Discord channel instead of a DB — fragile,
decide later. Default = small DB next to the bot.)

---

## 6. Reuse map vs zerolayer

**Keep & adapt**: `lib/crypto.ts`, `TideCloakProvider`, `KeysProvider`,
`useMyKeys`, `useServerKey`→`useChannelKey`, `MessageList`, `MessageItem`,
`MessageContent`, `MessageInput`.

**Drop**: AppShell/ServerRail/ChannelSidebar/MemberList/UserPanel/QuickSwitcher,
all server/channel/invite/member modals, FriendsPanel, all Voice, Presence,
Unread/Notifications, DM/GroupDM areas, **Supabase + Realtime**, ~all of
`schema.prisma`.

**Free from Discord** (don't build — just encrypt the body): reactions, pins,
replies, edits, attachments, member list, roles/permissions, invites, typing.

---

## 7. Key flows

**Onboarding** (first time a Discord user opens the Activity):
1. Discord OAuth2 (`identify`, `guilds`) → `discord_id`.
2. TideCloak login (BYOiD onboarding if new — likely via companion tab, see §9).
3. Generate ECDH keypair → Tide-self-encrypt the private key → publish public key
   + store ciphertext private key in `identity`.
4. User is now eligible to be wrapped channel epoch keys.

**Send**: plaintext → `encryptMessage(channelEpoch, text)` → base64 →
bot posts via webhook (sender's name/avatar; native shows `APP` badge + gibberish).

**Receive**: bot gateway event (ciphertext) → push to Activity → `useChannelKey`
unwraps epoch → `decryptMessage` → render.

**Add member to secure channel**: member publishes pubkey (must be Tide-onboarded)
→ a current member/owner wraps the channel epoch for them → row in `epoch_wrap`.

**Remove member**: bump `channel_meta.current_version` → generate new epoch →
re-wrap for remaining members → new messages use new version; history unaffected.

---

## 8. Build plan (phased)

### Phase 0 — Spike: SWE inside an Activity  ⚠️ GATING
**The whole architecture depends on this.** Prove that TideCloak's SWE iframe can
load and complete a `doEncrypt`/`doDecrypt` round-trip **nested inside a Discord
Activity iframe** (Discord CSP + URL-proxy + OAuth redirects).
- Minimal Activity that boots the Embedded App SDK, authenticates to TideCloak,
  and self-encrypts + decrypts one string.
- **Outcomes**: ✅ works → proceed Activity-only. ⚠️ onboarding redirects fail →
  add companion onboarding tab. ❌ SWE can't run nested → fall back to standalone
  client + bot (Activity becomes a thin launcher).
- *Do not build anything else until this resolves.*

### Phase 1 — Skeleton
- One repo: Next.js app hosting Activity + control-plane API + bot worker.
- Register the Discord app (bot + Embedded Activity); enable **Message Content**
  privileged intent; set OAuth2 scopes (`identify`, `guilds`, `bot`,
  `applications.commands`).
- Bot connects to gateway; can post/read a plain (unencrypted) test message in a
  channel end-to-end.

### Phase 2 — Identity & keys
- OAuth2 link → `identity` row.
- Port `TideCloakProvider` + `KeysProvider` into the Activity.
- Keypair generation + Tide self-encrypt of private key + publish public key.
- Control-plane validates the Tide doken (JWT vs embedded JWKS, `iss`/`azp`/`exp`,
  `_tide_x.selfencrypt`/`selfdecrypt` roles) — the keylessh pattern.

### Phase 3 — Encrypted channel messaging (core)
- Port `crypto.ts` (per-channel epoch) + `useChannelKey`.
- Channel epoch generation + ECDH-ES wrap per member → `epoch_wrap`.
- Send: encrypt → bot webhook post. Receive: gateway → decrypt → render.
- Port `MessageList`/`MessageItem`/`MessageContent`/`MessageInput`.

### Phase 4 — Membership & rotation
- Add-member wrap flow; remove-member rotation (version bump + re-wrap).
- Gate: refuse to wrap for a Discord user with no linked Tide identity/pubkey.

### Phase 5 — Free-from-Discord features
- Wire native reactions, pins, replies, edits to ciphertext messages.
- Encrypted attachments (encrypt file → upload blob → decrypt on view).

### Phase 6 — Hardening & polish
- Webhook authorship (per-user name/avatar), `APP`-badge UX explanation.
- Onboarding companion page if Phase 0 required it.
- Mobile Activity check (double-nested iframe).
- Error states: not-onboarded, no epoch key, decryption failure.

---

## 9. Open risks & decisions

| # | Risk / decision | Default / mitigation |
|---|---|---|
| R1 | **SWE nested-iframe** may not run in the Activity sandbox | Phase 0 spike decides; fallback = standalone client + bot |
| R2 | **BYOiD onboarding** redirects fragile inside Activity | thin companion onboarding tab (a couple of Next.js routes), zerolayer's existing browser flow |
| R3 | **Message Content intent** requires Discord verification past ~100 servers | fine for private/beta; plan verification before public scale |
| R4 | **No human DMs** for bots | v1 = guild channels only; "DMs" later as private channels |
| R5 | **Authorship** shows `APP` badge | webhooks set sender name/avatar; document the badge |
| R6 | **2000-char limit** + base64 overhead (~33% + envelope) | long messages → encrypted attachment |
| R7 | **Mentions** can't ping without leaking plaintext | reconstruct pings client-side only |
| R8 | **Mobile** double-nested iframe unproven | test in Phase 6; may restrict v1 to desktop |
| R9 | Key-metadata store: DB vs hidden Discord channel | default DB; revisit |

---

## 10. Out of scope (v1)

Voice/video E2EE (Discord owns voice — DAVE), human-to-human DMs, content search,
cross-server/global identity beyond per-app linking, message backup/export.

---

## 11. Phase 0 RESULT (2026-06-08): Activity-only is NOT viable

Tested live in a Discord Activity (prod build, origin `*.discordsays.com`
registered in TideCloak, adapter exported). **Definitive blocker:**

> Discord injects its own CSP on the Activity document. Its `connect-src`
> whitelist is only `*.discordsays.com` + Discord domains — **not
> `login.dauth.me`** — so the TideCloak SDK can't even fetch
> `/.well-known/openid-configuration`. The SWE then thrashes in a postMessage
> retry loop (can't reach the ORK).

Why it's not a config fix: Discord requires all external hosts to be proxied via
URL Mappings + `/.proxy/`. `patchUrlMappings` could rewrite plain `fetch`es, but
**not** the SWE's cross-origin **iframe** to `ork1`, and proxying changes its
origin, breaking heimdall's `event.origin === enclaveOrigin` check. The SWE
assumes direct cross-origin access the Activity sandbox forbids. (R1 confirmed.)

What *does* work (proven): TideCloak login + `doEncrypt`/`doDecrypt` in a normal
browser tab at a registered origin (Milestone 1, green).

### Decision: pivot to **standalone web client + bot**

Tidecord runs as a normal web app in the browser (where the SWE works); the bot
stores ciphertext in real Discord channels. Product goal fully preserved —
ToS-compliant, E2EE, native Discord shows gibberish. Optional: a thin Discord
Activity that just `openExternalLink`s to the web app.

**Next:** finish Milestone 2 in the browser — bot relays ciphertext, send/receive
encrypted messages in a real Discord channel. See TESTING.md §Milestone 2.
