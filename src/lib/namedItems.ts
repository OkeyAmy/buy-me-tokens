import type { StellarAssetCode } from "./stellar/config";

export type NamedItemId = "tokens" | "meat" | "meathouse" | "custom";

export interface NamedItem {
  id: NamedItemId;
  name: string;
  subtitle: string;
  image: string | null;
  badge?: string;
  defaultNgn: number;
}

/** Core named items featured on Buy Me Tokens landing & creator pages. */
export const NAMED_ITEMS: NamedItem[] = [
  {
    id: "tokens",
    name: "Tokens",
    subtitle: "XLM / USDC Token Pack",
    image: "/treats/tokens.svg",
    badge: "Flagship",
    defaultNgn: 500,
  },
  {
    id: "meat",
    name: "Meat",
    subtitle: "Suya / Meat Pack",
    image: "/treats/meat.svg",
    defaultNgn: 1000,
  },
  {
    id: "meathouse",
    name: "Meathouse Stuff",
    subtitle: "Meathouse Platter / Ribs / Grill",
    image: "/treats/meathouse.svg",
    defaultNgn: 2500,
  },
  {
    id: "custom",
    name: "Custom Item",
    subtitle: "Set your own amount",
    image: null,
    defaultNgn: 500,
  },
];

/** Default reference rates used for instant client-side preview (server locks exact rate at checkout). */
export const PREVIEW_NGN_PER_USD = 1500;
export const PREVIEW_USD_PER_XLM = 0.12;
export const DEFAULT_PLATFORM_FEE_BPS = 500;

/** Format a numeric amount to exact 7-decimal Stellar stroop precision. */
export function toStellar7(amount: number): string {
  if (!Number.isFinite(amount) || amount <= 0) return "0.0000000";
  return amount.toFixed(7);
}

/** Convert a USDC decimal string to an equivalent 7-decimal XLM string using the reference USD/XLM rate. */
export function usdcToXlm7(usdc: string, usdPerXlm = PREVIEW_USD_PER_XLM): string {
  const n = Number(usdc);
  if (!Number.isFinite(n) || n <= 0 || usdPerXlm <= 0) return "0.0000000";
  return (n / usdPerXlm).toFixed(7);
}

/** Compute live Stellar token preview & fee breakdown for a given NGN amount and settlement asset. */
export function previewTokenPurchase(
  amountNgn: number,
  asset: StellarAssetCode,
  ngnPerUsd = PREVIEW_NGN_PER_USD,
  feeBps = DEFAULT_PLATFORM_FEE_BPS,
) {
  const safeNgn = Math.max(0, amountNgn);
  const grossUsd = safeNgn / ngnPerUsd;
  const grossToken = asset === "XLM" ? grossUsd / PREVIEW_USD_PER_XLM : grossUsd;
  const feeToken = (grossToken * feeBps) / 10_000;
  const netToken = Math.max(0, grossToken - feeToken);
  return {
    asset,
    gross7: toStellar7(grossToken),
    fee7: toStellar7(feeToken),
    net7: toStellar7(netToken),
    feePct: (feeBps / 100).toFixed(feeBps % 100 === 0 ? 0 : 1),
  };
}
