"use client";
import { apiFetch } from "@/lib/api";

/**
 * Lists where the bot lives — every guild + text channel it can see — so the
 * user can pick a channel to open (→ /app?channel=<id>).
 */
import { useEffect, useState } from "react";
import { useTideCloak } from "@tidecloak/nextjs";

interface GuildChannels {
  guildId: string;
  guildName: string;
  channels: { id: string; name: string }[];
}

export function ChannelPicker() {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { token, logout } = useTideCloak() as any;
  const [guilds, setGuilds] = useState<GuildChannels[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!token) return;
    (async () => {
      try {
        const res = await apiFetch("/api/channels", { headers: { Authorization: `Bearer ${token}` } });
        if (!res.ok) throw new Error(`channels ${res.status}`);
        setGuilds((await res.json()).guilds ?? []);
      } catch (e) {
        setError((e as Error).message);
      }
    })();
  }, [token]);

  return (
    <main className="picker">
      <div style={{ display: "flex", alignItems: "center" }}>
        <h1 style={{ flex: 1 }}>🔒 Tidecord</h1>
        <button
          className="ghost"
          style={{ padding: "5px 12px", fontSize: 12 }}
          onClick={() => logout?.()}
          disabled={!logout}
        >
          Sign out
        </button>
      </div>
      <p className="sub">Pick a channel the bot is in to open its encrypted chat.</p>

      {error && <div className="state err">Couldn&apos;t load channels: {error}</div>}
      {!guilds && !error && <div className="spinner" />}
      {guilds && guilds.length === 0 && (
        <p className="sub">The bot isn&apos;t in any servers yet — invite it, then refresh.</p>
      )}

      {guilds?.map((g) => (
        <div key={g.guildId} className="guild">
          <div className="guild-name">{g.guildName}</div>
          {g.channels.length === 0 && <p className="sub">no text channels visible</p>}
          {g.channels.map((c) => (
            <a key={c.id} className="chan-link" href={`/app?channel=${c.id}`}>
              # {c.name}
            </a>
          ))}
        </div>
      ))}
    </main>
  );
}
