"use client";

/**
 * Phase 0 spike — the gating experiment for the whole project.
 *
 * Question: does TideCloak's SWE iframe load and complete a doEncrypt/doDecrypt
 * round-trip while NESTED inside a Discord Activity iframe?
 *
 * Run this page TWICE:
 *   1. Plain browser tab  → baseline; everything should go green.
 *   2. As a Discord Activity (launched inside Discord) → the real test. If the
 *      crypto round-trip still goes green here, Phase 0 passes and we proceed
 *      Activity-only. If TideCloak login/SWE fails only inside Discord, we fall
 *      back to a companion onboarding tab (or standalone client + bot).
 */

import { useCallback, useEffect, useState } from "react";
import { useTideCloak } from "@tidecloak/nextjs";
import { bootDiscord } from "@/lib/discord";
import { bytesToB64, b64ToBytes } from "@/lib/crypto";

type Status = "pending" | "ok" | "warn" | "err";

function Dot({ s }: { s: Status }) {
  return <span className={`dot ${s}`} />;
}

const SAMPLE = "hello from inside a discord activity 🔐";

export default function SpikePage() {
  // ── Discord context ────────────────────────────────────────────────────────
  const [discord, setDiscord] = useState<Status>("pending");
  const [discordMsg, setDiscordMsg] = useState("booting…");

  useEffect(() => {
    bootDiscord()
      .then((b) => {
        if (b.inDiscord) {
          setDiscord("ok");
          setDiscordMsg(`inside Discord Activity (instance ${b.instanceId})`);
        } else {
          setDiscord("warn");
          setDiscordMsg("plain browser tab (baseline — not in Discord)");
        }
      })
      .catch((e) => {
        setDiscord("err");
        setDiscordMsg(String(e?.message ?? e));
      });
  }, []);

  // ── TideCloak auth ─────────────────────────────────────────────────────────
  const tc = useTideCloak() as {
    login?: () => void;
    logout?: () => void;
    token?: string;
    authenticated?: boolean;
    isInitializing?: boolean;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    IAMService?: any;
  };
  const { login, authenticated, isInitializing, IAMService } = tc;

  const authStatus: Status = isInitializing
    ? "pending"
    : authenticated
      ? "ok"
      : "warn";

  // ── Crypto round-trip ──────────────────────────────────────────────────────
  const [text, setText] = useState(SAMPLE);
  const [cipher, setCipher] = useState<string>("");
  const [recovered, setRecovered] = useState<string>("");
  const [cryptoStatus, setCryptoStatus] = useState<Status>("pending");
  const [cryptoMsg, setCryptoMsg] = useState("awaiting login…");
  const [busy, setBusy] = useState(false);

  const runRoundTrip = useCallback(async () => {
    if (!IAMService) {
      setCryptoStatus("err");
      setCryptoMsg("IAMService not available yet");
      return;
    }
    setBusy(true);
    setCipher("");
    setRecovered("");
    setCryptoStatus("pending");
    setCryptoMsg("encrypting via Fabric…");
    try {
      // Self-encrypt under tag "x" — same tag/roles zerolayer uses
      // (_tide_x.selfencrypt / _tide_x.selfdecrypt).
      const encOut = await IAMService.doEncrypt([
        { data: text, tags: ["x"] },
      ]);
      const encRaw = encOut[0];
      const cipherB64 =
        typeof encRaw === "string" ? encRaw : bytesToB64(encRaw);
      setCipher(cipherB64);

      setCryptoMsg("decrypting via Fabric…");
      // Feed back exactly what doEncrypt produced: if it was a string, pass the
      // string; if bytes, pass bytes. (Mismatch trips the SDK's atob path.)
      const decInput =
        typeof encRaw === "string"
          ? { encrypted: encRaw, tags: ["x"] }
          : { encrypted: b64ToBytes(cipherB64), tags: ["x"] };
      const decOut = await IAMService.doDecrypt([decInput]);
      const decRaw = decOut[0];
      const out =
        typeof decRaw === "string"
          ? decRaw
          : new TextDecoder().decode(decRaw as Uint8Array);
      setRecovered(out);

      if (out === text) {
        setCryptoStatus("ok");
        setCryptoMsg("round-trip matched — SWE works in this context ✅");
      } else {
        setCryptoStatus("err");
        setCryptoMsg("round-trip MISMATCH (recovered != original)");
      }
    } catch (e: unknown) {
      setCryptoStatus("err");
      setCryptoMsg(`SWE/Fabric error: ${(e as Error)?.message ?? String(e)}`);
    } finally {
      setBusy(false);
    }
  }, [IAMService, text]);

  // ── Overall verdict ────────────────────────────────────────────────────────
  const inDiscord = discord === "ok";
  const passed = cryptoStatus === "ok";
  const showVerdict = passed || cryptoStatus === "err";

  return (
    <main>
      <h1>Tidecord — Phase 0 Spike</h1>
      <p className="sub">
        Does TideCloak&apos;s SWE complete an encrypt/decrypt round-trip nested
        inside a Discord Activity?
      </p>

      <div className="card">
        <h2>1 · Discord context</h2>
        <div className="row">
          <Dot s={discord} /> {discordMsg}
        </div>
      </div>

      <div className="card">
        <h2>2 · TideCloak auth</h2>
        <div className="row">
          <Dot s={authStatus} />{" "}
          {isInitializing
            ? "initializing SWE…"
            : authenticated
              ? "authenticated"
              : "not logged in"}
        </div>
        {!authenticated && !isInitializing && (
          <button
            onClick={() => login?.()}
            disabled={!login}
            style={{ marginTop: 8 }}
          >
            Log in with Tide
          </button>
        )}
      </div>

      <div className="card">
        <h2>3 · Encrypt / decrypt round-trip</h2>
        <div className="row">
          <Dot s={authenticated ? cryptoStatus : "pending"} /> {cryptoMsg}
        </div>
        <input
          type="text"
          value={text}
          onChange={(e) => setText(e.target.value)}
          disabled={busy}
          style={{ marginTop: 10 }}
        />
        <button
          onClick={runRoundTrip}
          disabled={!authenticated || !IAMService || busy}
          style={{ marginTop: 10 }}
        >
          {busy ? "running…" : "Run round-trip"}
        </button>
        {cipher && (
          <pre>
            <strong>ciphertext (what would land in Discord):</strong>
            {"\n"}
            {cipher}
          </pre>
        )}
        {recovered && (
          <pre>
            <strong>recovered plaintext:</strong>
            {"\n"}
            {recovered}
          </pre>
        )}
      </div>

      {showVerdict && (
        <div className={`verdict ${passed ? "ok" : "err"}`}>
          {passed
            ? inDiscord
              ? "PHASE 0 PASSED — SWE works inside a Discord Activity. Proceed Activity-only."
              : "Baseline passed (plain tab). Now run this inside a Discord Activity for the real test."
            : "FAILED in this context — see error above. If it passes in a plain tab but fails in Discord, we need the companion-tab fallback."}
        </div>
      )}
    </main>
  );
}
