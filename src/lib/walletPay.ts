import {
  buildStellarPayUri,
  isValidStellarAddress,
  stellarExplorerAccountUrl,
  stellarMode,
  usdcIssuer,
  type StellarAssetCode,
} from "./stellar";
import { toStellar7, usdcToXlm7 } from "./namedItems";

/** What the browser needs to pay a creator on Stellar (Freighter, Lobstr, xBull, or QR). */
export type WalletPay = {
  address: string;
  amountUsdc: string;
  displayAmount: string;
  asset: StellarAssetCode;
  assetIssuer: string;
  memo: string;
  payUri: string;
  networkName: string;
  explorerUrl: string;
  decimals: number;
  simulate: boolean;
  platformFee?: string;
  netCreator?: string;
  itemLabel?: string;
};

export type WalletPayMeta = {
  platformFeeUsdc?: string;
  netCreatorUsdc?: string;
  itemLabel?: string;
};

/** Exact Stellar USDC amount (no hidden buffer needed on Stellar; 2dp min). */
export function normalizeStellarAmount(usdc: string): string {
  const [w, f = ""] = usdc.trim().split(".");
  const frac = (f + "00").slice(0, 2);
  return `${BigInt(w || "0")}.${frac}`;
}

/** Null when there is no valid Stellar G... address. */
export function walletPay(
  address: string | undefined,
  usdc: string,
  memo = "",
  asset: StellarAssetCode = "USDC",
  meta?: WalletPayMeta,
): WalletPay | null {
  if (!isValidStellarAddress(address)) return null;
  const mode = stellarMode();
  const amountUsdc = normalizeStellarAmount(usdc);
  const displayAmount = asset === "XLM" ? usdcToXlm7(amountUsdc) : toStellar7(Number(amountUsdc));
  const payAmount = asset === "XLM" ? displayAmount : amountUsdc;
  const dest = address!.trim();
  const payUri = buildStellarPayUri({
    destination: dest,
    amount: payAmount,
    asset,
    memo,
    mode,
  });

  const platformFee = meta?.platformFeeUsdc
    ? asset === "XLM"
      ? usdcToXlm7(meta.platformFeeUsdc)
      : toStellar7(Number(meta.platformFeeUsdc))
    : undefined;
  const netCreator = meta?.netCreatorUsdc
    ? asset === "XLM"
      ? usdcToXlm7(meta.netCreatorUsdc)
      : toStellar7(Number(meta.netCreatorUsdc))
    : undefined;

  return {
    address: dest,
    amountUsdc,
    displayAmount,
    asset,
    assetIssuer: asset === "USDC" ? usdcIssuer(mode) : "native",
    memo: memo.slice(0, 28),
    payUri,
    networkName: mode === "mainnet" ? "Stellar Mainnet" : "Stellar Testnet",
    explorerUrl: stellarExplorerAccountUrl(dest, mode),
    decimals: 7,
    simulate: mode === "practice",
    ...(platformFee ? { platformFee } : {}),
    ...(netCreator ? { netCreator } : {}),
    ...(meta?.itemLabel ? { itemLabel: meta.itemLabel } : {}),
  };
}
