#!/usr/bin/env npx tsx
/**
 * Tidecord — TideCloak setup + adapter.json export.
 *
 * Configures a TideCloak realm for Tidecord against a HOSTED instance (default
 * https://login.dauth.me) and writes the client adapter to public/adapter.json.
 * No Docker, no DB — purely the TideCloak side.
 *
 *   npm run setup:tidecloak                 # full setup (creates realm if absent)
 *   npm run setup:tidecloak -- --export-only   # just re-export adapter.json
 *
 * Config (CLI flag > env > prompt). All flags optional:
 *   --url         TideCloak base URL        (TIDECLOAK_URL,    default https://login.dauth.me)
 *   --realm       realm name                 (TIDECLOAK_REALM,  default tidecord)
 *   --client      client id                  (TIDECLOAK_CLIENT_ID, default tidecord-app)
 *   --app-url     public app URL (redirects) (NEXT_PUBLIC_APP_URL)
 *   --user        master admin username      (TIDECLOAK_ADMIN_USER, default admin)
 *   --password    master admin password      (TIDECLOAK_ADMIN_PASSWORD)  ← prompted hidden if absent
 *   --email       admin email for Tide setup (TIDECLOAK_ADMIN_EMAIL)
 *   --export-only skip setup, only export adapter.json
 *
 * If the realm already exists, the script only exports adapter.json. A fresh
 * realm runs the canonical Tide bootstrap (setUpTideRealm → IGA → E2EE voucher
 * roles → admin user → tide-realm-admin → interactive account link → sign IdP →
 * export). The interactive link step prints a URL you must open in a browser.
 */

import { createInterface } from "readline/promises";
import { stdin, stdout } from "process";
import { writeFileSync, readFileSync, existsSync } from "fs";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "..");
const REALM_TEMPLATE = resolve(__dirname, "realm.json.template");
const ADAPTER_OUT = resolve(ROOT, "public", "adapter.json");

// ── logging ───────────────────────────────────────────────────────────────────
const c = {
  reset: "\x1b[0m", bold: "\x1b[1m", dim: "\x1b[2m", green: "\x1b[32m",
  yellow: "\x1b[33m", cyan: "\x1b[36m", red: "\x1b[31m",
};
const ok = (m: string) => console.log(`  ${c.green}✓${c.reset} ${m}`);
const skip = (m: string) => console.log(`  ${c.dim}•${c.reset} ${c.dim}${m}${c.reset}`);
const info = (m: string) => console.log(`  ${c.cyan}→${c.reset} ${m}`);
const warn = (m: string) => console.log(`  ${c.yellow}!${c.reset} ${c.yellow}${m}${c.reset}`);
const fail = (m: string) => console.log(`  ${c.red}✗${c.reset} ${c.red}${m}${c.reset}`);
const step = (n: number, m: string) =>
  console.log(`\n${c.bold}${c.cyan}[${n}]${c.reset} ${c.bold}${m}${c.reset}`);

// ── arg + env parsing ───────────────────────────────────────────────────────────
function parseFlags(argv: string[]): Record<string, string | boolean> {
  const out: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) continue;
    const key = a.slice(2);
    const next = argv[i + 1];
    if (next && !next.startsWith("--")) {
      out[key] = next;
      i++;
    } else {
      out[key] = true;
    }
  }
  return out;
}

const flags = parseFlags(process.argv.slice(2));
const fromEnvFile = (process as { loadEnvFile?: (p?: string) => void }).loadEnvFile;
try {
  fromEnvFile?.(".env");
} catch {
  /* no .env — fine */
}

function pick(flag: string, env: string, fallback = ""): string {
  if (typeof flags[flag] === "string") return flags[flag] as string;
  if (process.env[env]) return process.env[env] as string;
  return fallback;
}

async function ask(question: string, fallback = ""): Promise<string> {
  const rl = createInterface({ input: stdin, output: stdout });
  const suffix = fallback ? ` ${c.dim}(${fallback})${c.reset}` : "";
  const answer = (await rl.question(`  ${c.cyan}?${c.reset} ${question}${suffix}: `)).trim();
  rl.close();
  return answer || fallback;
}

/** Hidden prompt — mutes echo while typing a secret. */
async function askSecret(question: string): Promise<string> {
  return new Promise((res) => {
    const out = stdout;
    out.write(`  ${c.cyan}?${c.reset} ${question}: `);
    const onData = (buf: Buffer) => {
      const s = buf.toString();
      if (s === "\n" || s === "\r" || s === "\r\n" || s === "") {
        // enter / EOF
        cleanup();
        out.write("\n");
        res(acc);
      } else if (s === "") {
        // ctrl-c
        cleanup();
        out.write("\n");
        process.exit(1);
      } else if (s === "" || s === "\b") {
        acc = acc.slice(0, -1);
      } else {
        acc += s;
      }
    };
    let acc = "";
    const wasRaw = stdin.isRaw;
    stdin.setRawMode?.(true);
    stdin.resume();
    stdin.on("data", onData);
    function cleanup() {
      stdin.off("data", onData);
      stdin.setRawMode?.(wasRaw ?? false);
      stdin.pause();
    }
  });
}

// ── TideCloak admin client (ported from zerolayer init) ─────────────────────────
class TideCloakAdmin {
  private token = "";
  constructor(
    private baseUrl: string,
    private adminUser: string,
    private adminPass: string,
  ) {}

  async refreshToken() {
    const res = await fetch(`${this.baseUrl}/realms/master/protocol/openid-connect/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "password",
        client_id: "admin-cli",
        username: this.adminUser,
        password: this.adminPass,
      }),
    });
    if (!res.ok) throw new Error(`Auth failed (${res.status}): wrong admin credentials?`);
    this.token = (await res.json()).access_token;
  }
  authenticate() {
    return this.refreshToken();
  }
  private get headers() {
    return { Authorization: `Bearer ${this.token}`, "Content-Type": "application/json" };
  }
  private async json(method: string, path: string, body?: unknown) {
    const res = await fetch(`${this.baseUrl}${path}`, {
      method,
      headers: this.headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let data: unknown = text;
    try {
      data = JSON.parse(text);
    } catch {
      /* keep string */
    }
    return { status: res.status, data };
  }
  private async form(method: string, path: string, params: Record<string, string>) {
    const res = await fetch(`${this.baseUrl}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${this.token}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams(params),
    });
    const text = await res.text();
    let data: unknown = text;
    try {
      data = JSON.parse(text);
    } catch {
      /* keep string */
    }
    return { status: res.status, data };
  }

  async checkRealmExists(realm: string) {
    await this.refreshToken();
    const { status } = await this.json("GET", `/admin/realms/${realm}`);
    return status === 200;
  }
  async importRealm(realm: string, clientName: string, appUrl: string) {
    if (!existsSync(REALM_TEMPLATE)) throw new Error(`Realm template missing: ${REALM_TEMPLATE}`);
    const body = readFileSync(REALM_TEMPLATE, "utf-8")
      .replaceAll("REALM_NAME", realm)
      .replaceAll("CLIENT_NAME", clientName)
      .replaceAll("CLIENT_APP_URL", appUrl.replace(/\/$/, ""));
    await this.refreshToken();
    const res = await fetch(`${this.baseUrl}/admin/realms`, {
      method: "POST",
      headers: this.headers,
      body,
    });
    if (res.status === 201) ok(`Realm '${realm}' imported`);
    else if (res.status === 409) skip(`Realm '${realm}' already exists`);
    else throw new Error(`importRealm → ${res.status}: ${await res.text()}`);
  }
  async setUpTideRealm(realm: string, email: string) {
    await this.refreshToken();
    const { status, data } = await this.form(
      "POST",
      `/admin/realms/${realm}/vendorResources/setUpTideRealm`,
      { email, isRagnarokEnabled: "true" },
    );
    if (status === 200 || status === 204) ok("Tide realm initialized (VRK generated)");
    else throw new Error(`setUpTideRealm → ${status}: ${JSON.stringify(data)}`);
  }
  async enableIGA(realm: string) {
    await this.refreshToken();
    const { status, data } = await this.form(
      "POST",
      `/admin/realms/${realm}/tide-admin/toggle-iga`,
      { isIGAEnabled: "true" },
    );
    if (status === 200 || status === 204) ok("IGA enabled");
    else throw new Error(`toggle-iga → ${status}: ${JSON.stringify(data)}`);
  }
  // IGA change requests (current TideCloak build): list PENDING under
  // /iga/change-requests, approve each. /approve auto-commits at quorum for
  // firstAdmin/simple realms. The old /tide-admin/change-set/* endpoints are gone.
  async approveAndCommit(realm: string, type: string) {
    await this.refreshToken();
    const base = `/admin/realms/${realm}/iga/change-requests`;
    const { status, data } = await this.json("GET", `${base}?status=PENDING`);
    if (status !== 200) {
      warn(`Could not list pending change requests (${status})`);
      return;
    }
    const want = type.replace(/s$/, "").toUpperCase(); // clients→CLIENT, roles→ROLE, users→USER
    const all = Array.isArray(data) ? (data as Array<{ id: string; entityType?: string }>) : [];
    const requests = all.filter((r) => String(r.entityType ?? "").toUpperCase().includes(want));
    if (requests.length === 0) {
      skip(`No pending ${type} change requests`);
      return;
    }
    info(`Approving ${requests.length} ${type} change request(s)…`);
    for (const req of requests) {
      await this.refreshToken();
      const res = await this.json("POST", `${base}/${req.id}/approve`, {});
      if (res.status !== 200 && res.status !== 204) {
        throw new Error(`approve ${type} ${req.id} → ${res.status}: ${JSON.stringify(res.data)}`);
      }
      const mode = (res.data as { mode?: string } | undefined)?.mode;
      if (mode === "needs-approval") {
        throw new Error(`${type} change ${req.id} needs enclave-signed quorum approval; the setup script only handles single-admin approval.`);
      }
    }
    ok(`${type} change requests approved`);
  }
  async createRole(realm: string, name: string, description: string) {
    await this.refreshToken();
    const { status } = await this.json("POST", `/admin/realms/${realm}/roles`, { name, description });
    // 201 = created. 202 = IGA queued it as a change request; it is committed
    // by approveAndCommit(realm, "roles") later in the bootstrap.
    if (status === 201) ok(`Role '${name}' created`);
    else if (status === 202) ok(`Role '${name}' queued for IGA approval`);
    else if (status === 409) skip(`Role '${name}' already exists`);
    else throw new Error(`createRole '${name}' → ${status}`);
  }
  async getRoleByName(realm: string, name: string) {
    await this.refreshToken();
    const { status, data } = await this.json(
      "GET",
      `/admin/realms/${realm}/roles/${encodeURIComponent(name)}`,
    );
    if (status === 404) return null;
    if (status === 200) return data as { id: string; name: string };
    throw new Error(`getRoleByName '${name}' → ${status}`);
  }
  async addRolesToComposite(realm: string, compositeRoleId: string, roles: Array<{ id: string; name: string }>) {
    await this.refreshToken();
    const { status } = await this.json(
      "POST",
      `/admin/realms/${realm}/roles-by-id/${compositeRoleId}/composites`,
      roles,
    );
    if (status === 204 || status === 200) ok("Voucher-gate roles added to default composite");
    else throw new Error(`addRolesToComposite → ${status}`);
  }
  async createUser(realm: string, username: string, email: string) {
    await this.refreshToken();
    const { status } = await this.json("POST", `/admin/realms/${realm}/users`, {
      username,
      email,
      enabled: true,
      // Required before generateInviteLink will issue the Tide account-link URL.
      attributes: { tideInvitable: ["true"] },
    });
    if (status === 201) ok(`User '${username}' created`);
    else if (status === 202) ok(`User '${username}' queued for IGA approval`);
    else if (status === 409) skip(`User '${username}' already exists`);
    else throw new Error(`createUser → ${status}`);
  }
  async getUserId(realm: string, username: string) {
    await this.refreshToken();
    const { status, data } = await this.json(
      "GET",
      `/admin/realms/${realm}/users?username=${encodeURIComponent(username)}`,
    );
    if (status !== 200) return null;
    return (data as Array<{ id: string }>)[0]?.id ?? null;
  }
  async getUserTideKey(realm: string, username: string) {
    await this.refreshToken();
    const { status, data } = await this.json(
      "GET",
      `/admin/realms/${realm}/users?username=${encodeURIComponent(username)}`,
    );
    if (status !== 200) return null;
    return (data as Array<{ attributes?: { tideUserKey?: string[] } }>)[0]?.attributes?.tideUserKey?.[0] ?? null;
  }
  async getClientUUID(realm: string, clientId: string) {
    await this.refreshToken();
    const { status, data } = await this.json(
      "GET",
      `/admin/realms/${realm}/clients?clientId=${encodeURIComponent(clientId)}`,
    );
    if (status !== 200) return null;
    return (data as Array<{ id: string }>)[0]?.id ?? null;
  }
  async getClientRole(realm: string, clientUUID: string, roleName: string) {
    await this.refreshToken();
    const { status, data } = await this.json(
      "GET",
      `/admin/realms/${realm}/clients/${clientUUID}/roles/${encodeURIComponent(roleName)}`,
    );
    if (status === 404) return null;
    if (status !== 200) throw new Error(`getClientRole '${roleName}' → ${status}`);
    return data as { id: string; name: string };
  }
  async assignClientRole(realm: string, userId: string, clientUUID: string, role: { id: string; name: string }) {
    await this.refreshToken();
    const { status } = await this.json(
      "POST",
      `/admin/realms/${realm}/users/${userId}/role-mappings/clients/${clientUUID}`,
      [role],
    );
    if (status === 204 || status === 200) ok("tide-realm-admin assigned to admin user");
    else throw new Error(`assignClientRole → ${status}`);
  }
  /** Add web origin(s) + redirect URIs to an existing client. Needed so the
   *  Discord Activity origin (https://<app_id>.discordsays.com) is allowed and
   *  gets a signed `client-origin-auth-<origin>` entry in the adapter export. */
  async addClientOrigins(realm: string, clientId: string, origins: string[]) {
    const uuid = await this.getClientUUID(realm, clientId);
    if (!uuid) throw new Error(`Client '${clientId}' not found`);
    await this.refreshToken();
    const { status, data } = await this.json("GET", `/admin/realms/${realm}/clients/${uuid}`);
    if (status !== 200) throw new Error(`GET client → ${status}`);
    const client = data as { webOrigins?: string[]; redirectUris?: string[] };

    const web = new Set(client.webOrigins ?? []);
    const red = new Set(client.redirectUris ?? []);
    for (const raw of origins) {
      const o = raw.replace(/\/$/, "");
      web.add(o);
      red.add(o);
      red.add(`${o}/*`);
      red.add(`${o}/auth/redirect`);
      red.add(`${o}/silent-check-sso.html`);
    }
    client.webOrigins = [...web];
    client.redirectUris = [...red];

    await this.refreshToken();
    const { status: put } = await this.json("PUT", `/admin/realms/${realm}/clients/${uuid}`, client);
    if (put !== 204 && put !== 200) throw new Error(`PUT client → ${put}`);
    ok(`Origins added to '${clientId}': ${origins.join(", ")}`);
  }
  /** Turn on DPoP-bound access tokens for the client (so issued tokens carry
   *  cnf.jkt and the server can sender-constrain them). */
  async enableDpop(realm: string, clientId: string) {
    const uuid = await this.getClientUUID(realm, clientId);
    if (!uuid) throw new Error(`Client '${clientId}' not found`);
    await this.refreshToken();
    const { status, data } = await this.json("GET", `/admin/realms/${realm}/clients/${uuid}`);
    if (status !== 200) throw new Error(`GET client → ${status}`);
    const client = data as { attributes?: Record<string, string> };
    client.attributes = { ...(client.attributes ?? {}), "dpop.bound.access.tokens": "true" };
    await this.refreshToken();
    const { status: put } = await this.json("PUT", `/admin/realms/${realm}/clients/${uuid}`, client);
    if (put !== 204 && put !== 200) throw new Error(`PUT client → ${put}`);
    ok("DPoP enabled on client (dpop.bound.access.tokens=true)");
  }
  async generateInviteLink(realm: string, userId: string) {
    await this.refreshToken();
    const res = await fetch(
      `${this.baseUrl}/admin/realms/${realm}/tideAdminResources/get-required-action-link?userId=${userId}&lifespan=43200`,
      { method: "POST", headers: this.headers, body: JSON.stringify(["link-tide-account-action"]) },
    );
    if (!res.ok) throw new Error(`generateInviteLink → ${res.status}: ${await res.text()}`);
    return (await res.text()).replace(/^"|"$/g, "");
  }
  async updateCustomAdminUIDomain(realm: string, appUrl: string) {
    await this.refreshToken();
    const { status: g, data: idpData } = await this.json(
      "GET",
      `/admin/realms/${realm}/identity-provider/instances/tide`,
    );
    if (g !== 200) throw new Error(`Could not GET tide IdP (${g})`);
    const idp = idpData as Record<string, unknown>;
    (idp.config as Record<string, unknown>).CustomAdminUIDomain = appUrl.replace(/\/$/, "");
    await this.refreshToken();
    const { status: p } = await this.json("PUT", `/admin/realms/${realm}/identity-provider/instances/tide`, idp);
    if (p !== 204 && p !== 200) throw new Error(`PUT tide IdP → ${p}`);
    await this.refreshToken();
    const { status: s } = await this.json("POST", `/admin/realms/${realm}/vendorResources/sign-idp-settings`);
    if (s !== 200 && s !== 204) throw new Error(`sign-idp-settings → ${s}`);
    ok("CustomAdminUIDomain updated and IdP settings signed");
  }
  async exportAdapterJson(realm: string, clientName: string, outputPath: string) {
    const clientUUID = await this.getClientUUID(realm, clientName);
    if (!clientUUID) throw new Error(`Client '${clientName}' not found`);
    await this.refreshToken();
    const res = await fetch(
      `${this.baseUrl}/admin/realms/${realm}/vendorResources/get-installations-provider?clientId=${clientUUID}&providerId=keycloak-oidc-keycloak-json`,
      { headers: { Authorization: `Bearer ${this.token}` } },
    );
    if (!res.ok) throw new Error(`get-installations-provider → ${res.status}`);
    const adapterJson = await res.text();
    writeFileSync(outputPath, adapterJson);
    ok(`Adapter JSON saved → ${outputPath}`);
    try {
      const parsed = JSON.parse(adapterJson);
      if (!parsed.jwk) warn("adapter.json missing 'jwk' — IGA may not be fully on");
      if (!parsed.vendorId) warn("adapter.json missing 'vendorId' — Tide realm setup incomplete");
    } catch {
      warn("Could not parse exported adapter JSON");
    }
  }
}

// ── main ────────────────────────────────────────────────────────────────────────
async function main() {
  console.log(`\n${c.bold}Tidecord — TideCloak setup${c.reset}`);

  const url = pick("url", "TIDECLOAK_URL", "https://login.dauth.me").replace(/\/$/, "");
  const realm = pick("realm", "TIDECLOAK_REALM", "tidecord");
  const clientId = pick("client", "TIDECLOAK_CLIENT_ID", "tidecord-app");
  const exportOnly = flags["export-only"] === true;

  let appUrl = pick("app-url", "NEXT_PUBLIC_APP_URL");
  let adminUser = pick("user", "TIDECLOAK_ADMIN_USER", "admin");
  let adminPass = pick("password", "TIDECLOAK_ADMIN_PASSWORD");
  let adminEmail = pick("email", "TIDECLOAK_ADMIN_EMAIL");

  step(1, "Configuration");
  info(`TideCloak:  ${url}`);
  info(`Realm:      ${realm}`);
  info(`Client:     ${clientId}`);

  if (!adminUser) adminUser = await ask("Master admin username", "admin");
  if (!adminPass) adminPass = await askSecret("Master admin password");
  if (!adminPass) {
    fail("Admin password required.");
    process.exit(1);
  }

  const admin = new TideCloakAdmin(url, adminUser, adminPass);

  step(2, "Authenticating");
  try {
    await admin.authenticate();
    ok("Master admin token obtained");
  } catch (e) {
    fail((e as Error).message);
    process.exit(1);
  }

  // ── Enable DPoP mode ───────────────────────────────────────────────────────
  if (flags["enable-dpop"] === true) {
    step(3, `Enabling DPoP on '${clientId}'`);
    try {
      await admin.enableDpop(realm, clientId);
      await admin.approveAndCommit(realm, "clients"); // IGA: sign the client change
    } catch (e) {
      fail((e as Error).message);
      process.exit(1);
    }
    done(realm);
    return;
  }

  // ── Add origin mode ────────────────────────────────────────────────────────
  // e.g. --add-origin https://<APP_ID>.discordsays.com  (comma-separate for many)
  const addOriginArg = pick("add-origin", "TIDECORD_ADD_ORIGIN");
  if (addOriginArg) {
    const origins = addOriginArg.split(",").map((s) => s.trim()).filter(Boolean);
    step(3, `Adding origin(s) to '${clientId}'`);
    try {
      await admin.addClientOrigins(realm, clientId, origins);
      await admin.approveAndCommit(realm, "clients"); // IGA: sign the client change
      await admin.exportAdapterJson(realm, clientId, ADAPTER_OUT);
      // Verify the signed client-origin-auth entry landed for each origin.
      const adapter = JSON.parse(readFileSync(ADAPTER_OUT, "utf-8")) as Record<string, unknown>;
      for (const o of origins) {
        const key = `client-origin-auth-${o.replace(/\/$/, "")}`;
        if (adapter[key]) ok(`signed origin auth present: ${o}`);
        else warn(`adapter.json missing '${key}' — the origin may need manual signing in the admin console`);
      }
    } catch (e) {
      fail((e as Error).message);
      process.exit(1);
    }
    done(realm);
    return;
  }

  const exists = await admin.checkRealmExists(realm);

  if (exportOnly || exists) {
    step(3, exportOnly ? "Exporting adapter.json" : `Realm '${realm}' exists — exporting adapter.json`);
    try {
      await admin.exportAdapterJson(realm, clientId, ADAPTER_OUT);
    } catch (e) {
      fail((e as Error).message);
      process.exit(1);
    }
    done(realm);
    return;
  }

  // ── Fresh realm bootstrap ──────────────────────────────────────────────────
  if (!appUrl) appUrl = await ask("Public app URL (for redirect URIs)", "http://localhost:3000");
  if (!adminEmail) adminEmail = await ask("Admin email (for Tide setup)");
  if (!adminEmail) {
    fail("Admin email required for a fresh realm.");
    process.exit(1);
  }

  step(3, `Bootstrapping realm '${realm}'`);
  try {
    await admin.importRealm(realm, clientId, appUrl);
    await admin.setUpTideRealm(realm, adminEmail);
    await admin.enableIGA(realm);
    await admin.approveAndCommit(realm, "clients");

    info("Creating E2EE voucher-gate roles (tag 'x')…");
    await admin.createRole(realm, "_tide_x.selfencrypt", "Voucher gate: encrypt for tag x");
    await admin.createRole(realm, "_tide_x.selfdecrypt", "Voucher gate: decrypt for tag x");
    // Commit the queued roles first: the composite step needs them to exist.
    await admin.approveAndCommit(realm, "roles");
    const composite = await admin.getRoleByName(realm, `default-roles-${realm}`);
    if (composite) {
      const enc = await admin.getRoleByName(realm, "_tide_x.selfencrypt");
      const dec = await admin.getRoleByName(realm, "_tide_x.selfdecrypt");
      const toAdd = [enc, dec].filter((r): r is { id: string; name: string } => r !== null);
      if (toAdd.length) await admin.addRolesToComposite(realm, composite.id, toAdd);
    } else {
      warn(`default-roles-${realm} not found — add voucher roles to default composite manually`);
    }

    info("Creating realm admin user…");
    await admin.createUser(realm, "admin", adminEmail);
    await new Promise((r) => setTimeout(r, 2000));
    await admin.approveAndCommit(realm, "users");

    const userId = await admin.getUserId(realm, "admin");
    if (!userId) throw new Error("admin user not found after approval");
    const rmUUID = await admin.getClientUUID(realm, "realm-management");
    if (!rmUUID) throw new Error("realm-management client not found");
    const tideRealmAdmin = await admin.getClientRole(realm, rmUUID, "tide-realm-admin");
    if (!tideRealmAdmin) throw new Error("tide-realm-admin role not found");
    // The admin must be linked to the Tide IdP before tide-realm-admin can be
    // assigned (server: "target user is not linked to the Tide identity provider"),
    // so the role is assigned AFTER the link step below.

    step(4, "Link your Tide account (interactive)");
    const invite = await admin.generateInviteLink(realm, userId);
    console.log(`\n${c.bold}${c.yellow}  Open this link in your browser and complete Tide account linking:${c.reset}`);
    console.log(`\n  ${c.cyan}${invite}${c.reset}\n`);

    stdout.write("  Waiting for account linking ");
    const deadline = Date.now() + 10 * 60 * 1000;
    let linked = false;
    while (Date.now() < deadline) {
      if (await admin.getUserTideKey(realm, "admin")) {
        linked = true;
        console.log(` ${c.green}linked!${c.reset}`);
        break;
      }
      stdout.write(".");
      await new Promise((r) => setTimeout(r, 5000));
    }
    if (!linked) {
      console.log(` ${c.yellow}timed out${c.reset}`);
      warn("Not linked within 10 min. Finish linking, then re-run with --export-only.");
      process.exit(0);
    }

    step(5, "Finalizing");
    await admin.assignClientRole(realm, userId, rmUUID, tideRealmAdmin);
    await admin.approveAndCommit(realm, "users");
    // DPoP is on by default: the app sends DPoP-bound tokens (TideCloakProvider),
    // so the client must issue them. Enabled here so new realms need no extra step.
    await admin.enableDpop(realm, clientId);
    try {
      await admin.approveAndCommit(realm, "clients");
    } catch (e) {
      warn(`DPoP change is waiting for approval: ${(e as Error).message}`);
      warn("Approve the pending client change in the admin console, then re-run with --export-only.");
    }
    await admin.updateCustomAdminUIDomain(realm, appUrl);
    await admin.exportAdapterJson(realm, clientId, ADAPTER_OUT);
    ok("Realm fully configured");
  } catch (e) {
    fail(`Setup failed: ${(e as Error).message}`);
    warn("Fix the error above and re-run.");
    process.exit(1);
  }

  done(realm);
}

function done(realm: string) {
  console.log(`\n${c.green}${c.bold}✓ Done.${c.reset} adapter.json written to public/adapter.json (realm '${realm}').`);
  console.log(`${c.dim}  Next: set NEXT_PUBLIC_DISCORD_CLIENT_ID, then run the Phase 0 spike.${c.reset}\n`);
}

main().catch((e) => {
  fail(e instanceof Error ? e.message : String(e));
  process.exit(1);
});
