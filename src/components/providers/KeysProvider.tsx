"use client";

/**
 * KeysProvider — single source of truth for the caller's ECDH keypair, so every
 * consumer (useChannelKey, membership flows, …) shares one bootstrap and one
 * cached private key instead of racing to generate their own.
 */
import { createContext, useContext, type ReactNode } from "react";
import { useMyKeys } from "@/hooks/useMyKeys";

type KeysContext = ReturnType<typeof useMyKeys>;

const Ctx = createContext<KeysContext | null>(null);

export function KeysProvider({ children }: { children: ReactNode }) {
  const value = useMyKeys();
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useKeys(): KeysContext {
  const v = useContext(Ctx);
  if (!v) throw new Error("useKeys must be used inside <KeysProvider>");
  return v;
}
