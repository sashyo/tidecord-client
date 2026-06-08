import type { Metadata } from "next";
import "./globals.css";
import { TideCloakProvider } from "@/components/providers/TideCloakProvider";

export const metadata: Metadata = {
  title: "Tidecord — Phase 0 Spike",
  description: "Does TideCloak's SWE survive inside a Discord Activity iframe?",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body>
        <TideCloakProvider>{children}</TideCloakProvider>
      </body>
    </html>
  );
}
