import type { Metadata } from "next";
import "./globals.css";

const appUrl = process.env.PUBLIC_APP_URL ?? "https://buy-me-tokens.app";

export const metadata: Metadata = {
  metadataBase: new URL(appUrl),
  title: {
    default: "Buy Me Tokens — buy me tokens, meat, and meathouse stuff on Stellar",
    template: "%s · Buy Me Tokens",
  },
  description: "One Stellar-native creator link for Tokens (USDC / XLM), Meat, Meathouse Stuff, or your own custom item. Settle in ~5 seconds on Stellar and withdraw to any G... wallet or SEP-24/31 anchor bank.",
  applicationName: "Buy Me Tokens",
  openGraph: {
    type: "website",
    siteName: "Buy Me Tokens",
    title: "Buy Me Tokens — buy me tokens, meat, and meathouse stuff on Stellar",
    description: "One Stellar-native creator link for Tokens (USDC / XLM), Meat, Meathouse Stuff, or your own custom item. Settle in ~5 seconds on Stellar and withdraw to any G... wallet or SEP-24/31 anchor bank.",
    url: "/",
  },
  twitter: {
    card: "summary",
    title: "Buy Me Tokens — buy me tokens, meat, and meathouse stuff on Stellar",
    description: "One Stellar-native creator link for Tokens (USDC / XLM), Meat, Meathouse Stuff, or your own custom item. Settle in USDC or XLM on Stellar.",
  },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
