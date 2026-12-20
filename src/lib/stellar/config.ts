import { Asset, Networks, StrKey } from "@stellar/stellar-sdk";

export type StellarMode = "practice" | "testnet" | "mainnet";
export type StellarNetwork = "stellar_usdc" | "stellar_xlm";
export type StellarAssetCode = "USDC" | "XLM";

export const STELLAR_NETWORKS: {
  network: StellarNetwork;
  token: StellarAssetCode;
  label: string;
  decimals: number;
}[] = [
  { network: "stellar_usdc", token: "USDC", label: "USDC on Stellar", decimals: 7 },
  { network: "stellar_xlm", token: "XLM", label: "XLM on Stellar", decimals: 7 },
];

/** Official Circle USDC issuers on Stellar. */
export const USDC_ISSUERS: Record<"mainnet" | "testnet", string> = {
  mainnet: "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN",
  testnet: "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
};

export class StellarError extends Error {}
/** Missing key / mainnet not allowed: thrown before any network call, so nothing was sent. */
export class StellarConfigError extends StellarError {}
/** Horizon/Soroban rejected a transaction or validation failed cleanly. */
export class StellarFailure extends StellarError {}

export function stellarMode(): StellarMode {
  const forced = (process.env.STELLAR_MODE ?? "").trim().toLowerCase();
  const prod = process.env.NODE_ENV === "production";
  const valid = forced === "practice" || forced === "testnet" || forced === "mainnet";

  // A keyless production deploy must never fall into simulated payments.
  if (prod && !valid) {
    throw new StellarConfigError("STELLAR_MODE must be set to testnet or mainnet in production.");
  }
  if (prod && forced === "practice" && process.env.ALLOW_PRACTICE !== "true") {
    throw new StellarConfigError("Practice mode in production needs ALLOW_PRACTICE=true.");
  }
  if (valid) return forced;
  if (process.env.STELLAR_TREASURY_SECRET && process.env.ALLOW_PRODUCTION_EXECUTION === "true") {
    return "mainnet";
  }
  if (process.env.STELLAR_TREASURY_PUBLIC) return "testnet";
  return "practice";
}

/** True only when simulated payments are allowed; a config error means false. */
export function practiceEnabled(): boolean {
  try {
    return stellarMode() === "practice";
  } catch {
    return false;
  }
}

export function horizonUrl(mode: StellarMode = stellarMode()): string {
  if (process.env.STELLAR_HORIZON_URL) return process.env.STELLAR_HORIZON_URL;
  return mode === "mainnet"
    ? "https://horizon.stellar.org"
    : "https://horizon-testnet.stellar.org";
}

export function sorobanRpcUrl(mode: StellarMode = stellarMode()): string {
  if (process.env.STELLAR_SOROBAN_RPC_URL) return process.env.STELLAR_SOROBAN_RPC_URL;
  return mode === "mainnet"
    ? "https://soroban-rpc.mainnet.stellar.gateway.fm"
    : "https://soroban-testnet.stellar.org";
}

export function networkPassphrase(mode: StellarMode = stellarMode()): string {
  return mode === "mainnet" ? Networks.PUBLIC : Networks.TESTNET;
}

export function usdcIssuer(mode: StellarMode = stellarMode()): string {
  if (process.env.STELLAR_USDC_ISSUER && isValidStellarAddress(process.env.STELLAR_USDC_ISSUER)) {
    return process.env.STELLAR_USDC_ISSUER;
  }
  return mode === "mainnet" ? USDC_ISSUERS.mainnet : USDC_ISSUERS.testnet;
}

export function stellarAsset(code: StellarAssetCode, mode: StellarMode = stellarMode()): Asset {
  if (code === "XLM") return Asset.native();
  return new Asset("USDC", usdcIssuer(mode));
}

export function isValidStellarAddress(address: string | undefined | null): boolean {
  if (!address) return false;
  return StrKey.isValidEd25519PublicKey(address.trim());
}

export function stellarExplorerTxUrl(hash: string, mode: StellarMode = stellarMode()): string {
  const net = mode === "mainnet" ? "public" : "testnet";
  return `https://stellar.expert/explorer/${net}/tx/${encodeURIComponent(hash)}`;
}

export function stellarExplorerAccountUrl(address: string, mode: StellarMode = stellarMode()): string {
  const net = mode === "mainnet" ? "public" : "testnet";
  return `https://stellar.expert/explorer/${net}/account/${encodeURIComponent(address)}`;
}

/** SEP-0007 payment URI for Stellar wallets (Freighter, Lobstr, xBull, Albedo). */
export function buildStellarPayUri(args: {
  destination: string;
  amount: string;
  asset: StellarAssetCode;
  memo: string;
  mode?: StellarMode;
}): string {
  const mode = args.mode ?? stellarMode();
  const params = new URLSearchParams();
  params.set("destination", args.destination);
  params.set("amount", args.amount);
  if (args.asset === "USDC") {
    params.set("asset_code", "USDC");
    params.set("asset_issuer", usdcIssuer(mode));
  }
  if (args.memo) {
    params.set("memo", args.memo.slice(0, 28));
    params.set("memo_type", "MEMO_TEXT");
  }
  return `web+stellar:pay?${params.toString()}`;
}

/** Shared webhook secret used to verify Stellar settlement callbacks (null in practice mode). */
export function stellarWebhookSecret(): string | null {
  const mode = stellarMode();
  if (mode === "practice") return null;
  return process.env.STELLAR_WEBHOOK_SECRET ?? null;
}
