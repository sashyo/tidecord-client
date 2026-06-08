#!/usr/bin/env npx tsx
/**
 * Tidecord — one-shot local init.
 *
 *   npm run init
 *
 * Prepares everything that can be automated locally, then prints the staged
 * test runbook. It does NOT touch Discord (portal steps are manual) and it
 * delegates TideCloak to `npm run setup:tidecloak` (which has its own prompts).
 *
 * Steps:
 *   1. ensure .env (created from .env.example, with values you provide merged in)
 *   2. generate INTERNAL_RELAY_SECRET if missing
 *   3. npm install (if needed)
 *   4. prisma db push (creates the SQLite control-plane)
 *   5. preflight: is public/adapter.json real yet?
 *   6. print the runbook
 */

import { createInterface } from "readline/promises";
import { stdin, stdout } from "process";
import { readFileSync, writeFileSync, existsSync } from "fs";
import { spawnSync } from "child_process";
import { randomBytes } from "crypto";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "..");
const ENV = resolve(ROOT, ".env");
const ENV_EXAMPLE = resolve(ROOT, ".env.example");
const ADAPTER = resolve(ROOT, "public", "adapter.json");

const c = {
  reset: "\x1b[0m", bold: "\x1b[1m", dim: "\x1b[2m", green: "\x1b[32m",
  yellow: "\x1b[33m", cyan: "\x1b[36m", red: "\x1b[31m",
};
const ok = (m: string) => console.log(`  ${c.green}✓${c.reset} ${m}`);
const info = (m: string) => console.log(`  ${c.cyan}→${c.reset} ${m}`);
const warn = (m: string) => console.log(`  ${c.yellow}!${c.reset} ${c.yellow}${m}${c.reset}`);
const step = (n: number, m: string) =>
  console.log(`\n${c.bold}${c.cyan}[${n}]${c.reset} ${c.bold}${m}${c.reset}`);

const interactive = Boolean(stdin.isTTY);
const rl = interactive ? createInterface({ input: stdin, output: stdout }) : null;
const ask = async (q: string, d = "") => {
  if (!rl) return d; // non-TTY (CI / piped): take defaults/env, don't hang
  const a = (await rl.question(`  ${c.cyan}?${c.reset} ${q}${d ? ` ${c.dim}(${d})${c.reset}` : ""}: `)).trim();
  return a || d;
};

/** Set KEY=value in an env file body, preserving comments/order. Appends if absent. */
function setEnv(body: string, key: string, value: string): string {
  const line = `${key}=${value}`;
  const re = new RegExp(`^${key}=.*$`, "m");
  return re.test(body) ? body.replace(re, line) : `${body.trimEnd()}\n${line}\n`;
}
function getEnv(body: string, key: string): string {
  const m = body.match(new RegExp(`^${key}=(.*)$`, "m"));
  return m ? m[1] : "";
}

async function main() {
  console.log(`\n${c.bold}Tidecord — local init${c.reset}`);

  // ── 1. .env ─────────────────────────────────────────────────────────────────
  step(1, "Environment (.env)");
  let body = existsSync(ENV)
    ? readFileSync(ENV, "utf-8")
    : readFileSync(ENV_EXAMPLE, "utf-8");
  if (!existsSync(ENV)) info("created .env from .env.example");

  const appUrl = await ask("Public app URL (tunnel, or localhost for the no-Discord test)", getEnv(body, "NEXT_PUBLIC_APP_URL") || "http://localhost:3000");
  const discordId = await ask("Discord Application (client) ID — blank to skip Discord for now", getEnv(body, "NEXT_PUBLIC_DISCORD_CLIENT_ID"));
  const botToken = await ask("Discord bot token — blank to skip", getEnv(body, "DISCORD_BOT_TOKEN"));

  body = setEnv(body, "NEXT_PUBLIC_APP_URL", appUrl);
  body = setEnv(body, "APP_INTERNAL_URL", "http://localhost:3000");
  body = setEnv(body, "DATABASE_URL", getEnv(body, "DATABASE_URL") || "file:./dev.db");
  if (discordId) body = setEnv(body, "NEXT_PUBLIC_DISCORD_CLIENT_ID", discordId);
  if (botToken) body = setEnv(body, "DISCORD_BOT_TOKEN", botToken);

  // ── 2. relay secret ─────────────────────────────────────────────────────────
  if (!getEnv(body, "INTERNAL_RELAY_SECRET") || getEnv(body, "INTERNAL_RELAY_SECRET").includes("CHANGE_ME")) {
    body = setEnv(body, "INTERNAL_RELAY_SECRET", randomBytes(24).toString("hex"));
    ok("generated INTERNAL_RELAY_SECRET");
  }
  writeFileSync(ENV, body);
  ok(".env written");
  rl?.close();

  // ── 3. npm install ──────────────────────────────────────────────────────────
  step(2, "Dependencies");
  if (existsSync(resolve(ROOT, "node_modules", "next"))) {
    ok("node_modules present (skipping npm install)");
  } else {
    info("running npm install…");
    spawnSync("npm", ["install"], { cwd: ROOT, stdio: "inherit" });
  }

  // ── 4. db push ──────────────────────────────────────────────────────────────
  step(3, "Control-plane database");
  const db = spawnSync("npx", ["prisma", "db", "push"], { cwd: ROOT, stdio: "inherit" });
  if (db.status === 0) ok("SQLite schema applied");
  else warn("prisma db push failed — re-run: npm run db:push");

  // ── 5. adapter preflight ────────────────────────────────────────────────────
  step(4, "TideCloak adapter");
  let adapterReady = false;
  try {
    const parsed = JSON.parse(readFileSync(ADAPTER, "utf-8"));
    adapterReady = Boolean(parsed.jwk?.keys?.length) && !parsed._comment;
  } catch { /* missing/invalid */ }
  if (adapterReady) ok("public/adapter.json looks real");
  else warn("public/adapter.json is still the placeholder — run:  npm run setup:tidecloak");

  // ── 6. runbook ──────────────────────────────────────────────────────────────
  console.log(`\n${c.green}${c.bold}✓ Local init done.${c.reset}\n`);
  console.log(`${c.bold}Test runbook:${c.reset}\n`);
  console.log(`  ${c.bold}Milestone 1 — TideCloak only (no Discord)${c.reset}`);
  console.log(`    1. ${c.cyan}npm run setup:tidecloak${c.reset}   ${c.dim}# writes public/adapter.json${c.reset}`);
  console.log(`    2. ${c.cyan}npm run dev${c.reset}  →  open ${c.cyan}${appUrl}${c.reset}`);
  console.log(`       Log in with Tide → "Run round-trip" should go green.\n`);
  console.log(`  ${c.bold}Milestone 2 — full loop (Discord, plain tab)${c.reset}`);
  console.log(`    3. Create a Discord app + bot, enable Message Content intent,`);
  console.log(`       invite the bot (Manage Webhooks + Read Messages) to a test server.`);
  console.log(`    4. ${c.cyan}npm run bot${c.reset}  (in a second terminal)`);
  console.log(`    5. open ${c.cyan}${appUrl}/app?channel=<discord_channel_id>${c.reset}`);
  console.log(`       Send a message → it appears as gibberish in native Discord,`);
  console.log(`       and decrypted in the app.\n`);
  console.log(`  ${c.bold}Milestone 3 — the Phase 0 spike (inside Discord)${c.reset}`);
  console.log(`    6. Expose ${appUrl} via HTTPS tunnel; set it as the Activity URL`);
  console.log(`       mapping. Launch the Activity in Discord → /app picks up the`);
  console.log(`       channel automatically. If crypto still works → Phase 0 passes.\n`);
  console.log(`  ${c.dim}See TESTING.md for the detailed version.${c.reset}\n`);
}

main().catch((e) => {
  console.error(`${c.red}init failed:${c.reset}`, e instanceof Error ? e.message : e);
  process.exit(1);
});
