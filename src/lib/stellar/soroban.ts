import { createHash } from "node:crypto";

import {
  Address,
  BASE_FEE,
  Contract,
  Keypair,
  nativeToScVal,
  rpc,
  StrKey,
  TransactionBuilder,
  xdr,
} from "@stellar/stellar-sdk";

import {
  isValidStellarAddress,
  networkPassphrase,
  sorobanRpcUrl,
  StellarConfigError,
  StellarError,
  StellarFailure,
  stellarMode,
  type StellarAssetCode,
  type StellarMode,
} from "./config";

export const STROOPS_PER_UNIT = 10_000_000n;

export interface RecordTipParams {
  tipId: string;
  creatorHandle: string;
  supporterAddress?: string | null;
  treatKind?: string | null;
  quantity?: number;
  amount: string | number;
  assetSymbol?: StellarAssetCode;
  goalId?: string | null;
}

export interface SorobanRpcLike {
  getAccount: rpc.Server["getAccount"];
  simulateTransaction: rpc.Server["simulateTransaction"];
  sendTransaction: rpc.Server["sendTransaction"];
  getTransaction: rpc.Server["getTransaction"];
}

export interface RecordTipOptions {
  rpcServer?: SorobanRpcLike;
  pollAttempts?: number;
  pollIntervalMs?: number;
}

export type RecordTipSyncResult =
  | { synced: true; txHash: string }
  | { synced: false; txHash: null; reason: "practice" | "unconfigured" | "duplicate" };

/** Convert a positive decimal amount (up to 7 fractional places) to 7-decimal stroops. */
export function toStroops(amount: string | number): bigint {
  const raw = typeof amount === "number" ? String(amount) : amount.trim();
  if (!/^\d+(\.\d{1,7})?$/.test(raw)) {
    throw new StellarFailure(`Invalid 7-decimal Stellar amount: ${String(amount)}`);
  }
  const [whole, frac = ""] = raw.split(".");
  const stroops = BigInt(whole) * STROOPS_PER_UNIT + BigInt(frac.padEnd(7, "0"));
  if (stroops <= 0n) {
    throw new StellarFailure(`Stellar tip amount must be positive: ${String(amount)}`);
  }
  return stroops;
}

/** Deterministic SHA-256 32-byte digest for normalized creator `@handle` values. */
export function hashHandle(handle: string): Buffer {
  const normalized = handle.trim().replace(/^@+/, "").toLowerCase();
  if (!normalized) {
    throw new StellarFailure("Creator handle cannot be empty.");
  }
  return createHash("sha256").update(normalized, "utf8").digest();
}

/** Deterministic SHA-256 32-byte digest for tip / goal identifiers (`BytesN<32>`). */
export function hashIdentifier(value: string): Buffer {
  const normalized = value.trim();
  if (!normalized) {
    throw new StellarFailure("Soroban identifier cannot be empty.");
  }
  return createHash("sha256").update(normalized, "utf8").digest();
}

/** Normalize a treat catalog id into a valid Soroban `Symbol` (`[a-zA-Z0-9_]{1,32}`). */
export function normalizeTreatSymbol(treatKind?: string | null): string {
  const cleaned = (treatKind ?? "")
    .trim()
    .replace(/[^a-zA-Z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 32);
  return cleaned || "tokens";
}

export function sorobanContractId(): string | null {
  const raw = (process.env.STELLAR_CONTRACT_ID ?? "").trim();
  if (!raw) return null;
  if (!StrKey.isValidContract(raw)) {
    throw new StellarConfigError("STELLAR_CONTRACT_ID is not a valid Soroban C... contract address.");
  }
  return raw;
}

function sorobanAdminKeypair(mode: StellarMode): Keypair {
  if (mode === "mainnet" && process.env.ALLOW_PRODUCTION_EXECUTION !== "true") {
    throw new StellarConfigError(
      "Mainnet mode signs Soroban transactions: set ALLOW_PRODUCTION_EXECUTION=true to allow it.",
    );
  }
  const secret = (process.env.STELLAR_ADMIN_SECRET ?? process.env.STELLAR_TREASURY_SECRET ?? "").trim();
  if (!secret) {
    throw new StellarConfigError("STELLAR_TREASURY_SECRET is not set for Soroban record_tip signing.");
  }
  try {
    return Keypair.fromSecret(secret);
  } catch {
    throw new StellarConfigError("Soroban admin secret is not a valid Stellar S... secret key.");
  }
}

export function buildRecordTipArgs(params: RecordTipParams, fallbackSupporter: string): xdr.ScVal[] {
  const supporter =
    params.supporterAddress &&
    (isValidStellarAddress(params.supporterAddress) || StrKey.isValidContract(params.supporterAddress.trim()))
      ? params.supporterAddress.trim()
      : fallbackSupporter;
  const qty = Math.max(1, Math.trunc(params.quantity ?? 1));
  const stroops = toStroops(params.amount);
  const asset = params.assetSymbol === "XLM" ? "XLM" : "USDC";
  const goalScVal = params.goalId
    ? xdr.ScVal.scvBytes(hashIdentifier(params.goalId))
    : xdr.ScVal.scvVoid();

  return [
    xdr.ScVal.scvBytes(hashIdentifier(params.tipId)),
    xdr.ScVal.scvBytes(hashHandle(params.creatorHandle)),
    new Address(supporter).toScVal(),
    xdr.ScVal.scvSymbol(normalizeTreatSymbol(params.treatKind)),
    nativeToScVal(qty, { type: "u32" }),
    nativeToScVal(stroops, { type: "i128" }),
    xdr.ScVal.scvSymbol(asset),
    goalScVal,
  ];
}

/** Simulate, assemble, sign, and submit an idempotent `record_tip` call to `STELLAR_CONTRACT_ID`. */
export async function recordTipOnChain(
  params: RecordTipParams,
  options: RecordTipOptions = {},
): Promise<RecordTipSyncResult> {
  const mode = stellarMode();
  if (mode === "practice") return { synced: false, txHash: null, reason: "practice" };
  const contractId = sorobanContractId();
  if (!contractId) return { synced: false, txHash: null, reason: "unconfigured" };

  const signer = sorobanAdminKeypair(mode);
  const rpcUrl = sorobanRpcUrl(mode);
  const server = options.rpcServer ?? new rpc.Server(rpcUrl, { allowHttp: rpcUrl.startsWith("http://") });
  const account = await server.getAccount(signer.publicKey());
  const contract = new Contract(contractId);
  const tx = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: networkPassphrase(mode),
  })
    .addOperation(contract.call("record_tip", ...buildRecordTipArgs(params, signer.publicKey())))
    .setTimeout(60)
    .build();

  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) {
    if (/Error\(Contract,\s*#6\)|DuplicateTip/i.test(sim.error)) {
      return { synced: false, txHash: null, reason: "duplicate" };
    }
    throw new StellarFailure(`Soroban record_tip simulation failed: ${sim.error}`);
  }

  const prepared = rpc.assembleTransaction(tx, sim).build();
  prepared.sign(signer);
  const sent = await server.sendTransaction(prepared);
  if (sent.status === "ERROR") {
    throw new StellarFailure(`Soroban sendTransaction rejected record_tip (${sent.hash}).`);
  }

  const maxPolls = options.pollAttempts ?? 5;
  const intervalMs = options.pollIntervalMs ?? 500;
  for (let i = 0; i < maxPolls; i++) {
    const res = await server.getTransaction(sent.hash);
    if (res.status === rpc.Api.GetTransactionStatus.SUCCESS) return { synced: true, txHash: sent.hash };
    if (res.status === rpc.Api.GetTransactionStatus.FAILED) {
      throw new StellarFailure(`Soroban record_tip failed on-chain (${sent.hash}).`);
    }
    if (intervalMs > 0) await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  return { synced: true, txHash: sent.hash };
}
