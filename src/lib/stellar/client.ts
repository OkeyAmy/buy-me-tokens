import { randomBytes } from "node:crypto";

import {
  BASE_FEE,
  Horizon,
  Keypair,
  Memo,
  Operation,
  TransactionBuilder,
} from "@stellar/stellar-sdk";

import {
  buildStellarPayUri,
  horizonUrl,
  isValidStellarAddress,
  networkPassphrase,
  STELLAR_NETWORKS,
  stellarAsset,
  StellarConfigError,
  StellarError,
  StellarFailure,
  stellarMode,
  type StellarAssetCode,
  type StellarNetwork,
} from "./config";

export interface Customer {
  email: string;
  first_name: string;
  last_name: string;
  phone?: string;
}

export interface StellarWalletOption {
  network: StellarNetwork;
  token: StellarAssetCode;
  address: string;
  memo: string;
  payUri: string;
}

export interface PaymentIntent {
  refid: string;
  payment_link: string | null;
  memo: string;
  destination: string;
  wallets: StellarWalletOption[];
  expires_at: string;
}

function treasuryPublicKey(): string {
  const pub = (process.env.STELLAR_TREASURY_PUBLIC ?? "").trim();
  if (isValidStellarAddress(pub)) return pub;
  const secret = (process.env.STELLAR_TREASURY_SECRET ?? "").trim();
  if (secret) {
    try {
      return Keypair.fromSecret(secret).publicKey();
    } catch {
      throw new StellarConfigError("STELLAR_TREASURY_SECRET is not a valid Stellar secret key.");
    }
  }
  throw new StellarConfigError("STELLAR_TREASURY_PUBLIC is not set to a valid Stellar G... address.");
}

function treasuryKeypair(): Keypair {
  const mode = stellarMode();
  if (mode === "mainnet" && process.env.ALLOW_PRODUCTION_EXECUTION !== "true") {
    throw new StellarConfigError(
      "Mainnet mode moves real Stellar assets: set ALLOW_PRODUCTION_EXECUTION=true to allow it.",
    );
  }
  const secret = (process.env.STELLAR_TREASURY_SECRET ?? "").trim();
  if (!secret) throw new StellarConfigError("STELLAR_TREASURY_SECRET is not set.");
  try {
    return Keypair.fromSecret(secret);
  } catch {
    throw new StellarConfigError("STELLAR_TREASURY_SECRET is not a valid Stellar secret key.");
  }
}

/** Format an amount for Stellar's 7-decimal stroop precision. */
export function formatStellarAmount(amount: string): string {
  const cleaned = amount.trim();
  if (!/^\d+(\.\d{1,7})?$/.test(cleaned)) {
    throw new StellarFailure(`Invalid Stellar amount: ${amount}`);
  }
  return Number(cleaned).toFixed(7).replace(/(\.\d*?[1-9])0+$/, "$1").replace(/\.0+$/, "") || "0";
}

/** Estimated Stellar network fee in USDC equivalent for one payout. */
export async function stellarNetworkFee(network: StellarNetwork): Promise<number> {
  if (stellarMode() === "practice") {
    return network === "stellar_usdc" ? 0.01 : 0.001;
  }
  try {
    const server = new Horizon.Server(horizonUrl());
    const stats = await server.feeStats();
    const stroops = Number(stats.fee_charged?.mode ?? BASE_FEE);
    // 100 stroops = 0.00001 XLM; return a conservative USD-equivalent minimum of 0.001
    return Math.max(0.001, Math.round((stroops / 1e7) * 1000) / 1000);
  } catch {
    return 0.01;
  }
}

/** Create a Stellar payment intent with a unique 20-char memo and SEP-0007 pay URIs for USDC & XLM. */
export async function createPaymentIntent(args: {
  amountNgn: string;
  amountUsdc?: string;
  reference: string;
  customer: Customer;
  successUrl: string;
  cancelUrl: string;
  metadata: Record<string, string>;
}): Promise<PaymentIntent> {
  const mode = stellarMode();
  const expires = new Date(Date.now() + 2 * 3600_000).toISOString();
  const memo = args.reference.slice(0, 28);
  const amount = args.amountUsdc ?? "1.00";

  const destination =
    mode === "practice"
      ? Keypair.random().publicKey()
      : treasuryPublicKey();

  const wallets: StellarWalletOption[] = STELLAR_NETWORKS.map((n) => ({
    network: n.network,
    token: n.token,
    address: destination,
    memo,
    payUri: buildStellarPayUri({
      destination,
      amount,
      asset: n.token,
      memo,
      mode,
    }),
  }));

  return {
    refid: mode === "practice" ? `practice_${randomBytes(6).toString("hex")}` : `stellar_${memo}`,
    payment_link: mode === "practice" ? null : wallets[0].payUri,
    memo,
    destination,
    wallets,
    expires_at: expires,
  };
}

/** Send USDC or XLM on Stellar from the treasury account to a creator's `G...` address. Returns the tx hash. */
export async function sendStellarPayment(args: {
  token: StellarAssetCode;
  network: StellarNetwork;
  to: string;
  amount: string;
  memo?: string;
}): Promise<string> {
  const dest = args.to.trim();
  if (!isValidStellarAddress(dest)) {
    throw new StellarFailure("Destination must be a valid Stellar G... public key.");
  }
  const mode = stellarMode();
  if (mode === "practice") {
    return randomBytes(32).toString("hex");
  }

  const kp = treasuryKeypair();
  const server = new Horizon.Server(horizonUrl(mode));
  try {
    const account = await server.loadAccount(kp.publicKey());
    const builder = new TransactionBuilder(account, {
      fee: BASE_FEE,
      networkPassphrase: networkPassphrase(mode),
    }).addOperation(
      Operation.payment({
        destination: dest,
        asset: stellarAsset(args.token, mode),
        amount: formatStellarAmount(args.amount),
      }),
    );

    if (args.memo) {
      builder.addMemo(Memo.text(args.memo.slice(0, 28)));
    }

    const tx = builder.setTimeout(60).build();
    tx.sign(kp);
    const result = await server.submitTransaction(tx);
    return result.hash;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/op_underfunded|op_no_trust|op_no_destination|tx_bad_auth/i.test(msg)) {
      throw new StellarFailure(`Stellar rejected payment: ${msg}`);
    }
    throw new StellarError(`Stellar Horizon error: ${msg}`);
  }
}

/** Verify a Stellar transaction hash on Horizon (optionally matching a memo). */
export async function verifyStellarTx(
  txHash: string,
  expectedMemo?: string,
): Promise<{ confirmed: boolean; message: string }> {
  const mode = stellarMode();
  if (mode === "practice") return { confirmed: true, message: "practice" };

  const server = new Horizon.Server(horizonUrl(mode));
  try {
    const tx = await server.transactions().transaction(txHash).call();
    if (!tx.successful) return { confirmed: false, message: "Transaction failed on Stellar." };
    if (expectedMemo && tx.memo !== expectedMemo) {
      return { confirmed: false, message: "Transaction memo does not match payment reference." };
    }
    return { confirmed: true, message: "confirmed" };
  } catch (err) {
    const status = (err as { response?: { status?: number } })?.response?.status;
    if (status === 404) return { confirmed: false, message: "Transaction not found on Horizon yet." };
    throw new StellarError(`Horizon lookup failed: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** Poll Horizon for the settlement status of a submitted Stellar payout tx hash. */
export async function stellarTxStatus(txHash: string): Promise<"queued" | "completed" | "failed"> {
  const mode = stellarMode();
  if (mode === "practice") return "completed";

  const server = new Horizon.Server(horizonUrl(mode));
  try {
    const tx = await server.transactions().transaction(txHash).call();
    return tx.successful ? "completed" : "failed";
  } catch (err) {
    const status = (err as { response?: { status?: number } })?.response?.status;
    if (status === 404) return "queued";
    throw new StellarError(`Horizon status check failed: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/* --- NGN / USD reference rate (cached 60s) ----------------------------------- */

const rateCache = new Map<string, { at: number; value: number }>();

/** Live NGN per USD rate. Uses STELLAR_NGN_RATE override or public FX feed; defaults to 1500 in practice mode. */
export async function ngnPerUsd(): Promise<number> {
  const envRate = Number(process.env.STELLAR_NGN_RATE ?? "");
  if (Number.isFinite(envRate) && envRate > 0) return envRate;

  const hit = rateCache.get("ngn");
  if (hit && Date.now() - hit.at < 60_000) return hit.value;

  if (stellarMode() === "practice") {
    rateCache.set("ngn", { at: Date.now(), value: 1500 });
    return 1500;
  }

  try {
    const res = await fetch("https://open.er-api.com/v6/latest/USD", { cache: "no-store" });
    if (res.ok) {
      const json = (await res.json()) as { rates?: { NGN?: number } };
      const ngn = Number(json?.rates?.NGN);
      if (Number.isFinite(ngn) && ngn > 0) {
        rateCache.set("ngn", { at: Date.now(), value: ngn });
        return ngn;
      }
    }
  } catch {
    // fall through to error below
  }
  throw new StellarError("Unable to fetch NGN/USD rate.");
}

export function clearStellarCache() {
  rateCache.clear();
}
