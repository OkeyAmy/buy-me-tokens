import { afterEach, describe, expect, test, vi } from "vitest";

import {
  buildStellarPayUri,
  clearStellarCache,
  createPaymentIntent,
  formatStellarAmount,
  isValidStellarAddress,
  ngnPerUsd,
  sendStellarPayment,
  StellarConfigError,
  stellarExplorerAccountUrl,
  stellarExplorerTxUrl,
  StellarFailure,
  stellarMode,
  stellarNetworkFee,
  stellarTxStatus,
  verifyStellarTx,
  buildRecordTipArgs,
  hashHandle,
  hashIdentifier,
  normalizeTreatSymbol,
  recordTipOnChain,
  toStroops,
} from "@/lib/stellar";

const VALID_G = "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";

afterEach(() => {
  vi.unstubAllEnvs();
  clearStellarCache();
});

describe("Stellar address and URI helpers", () => {
  test("validates Stellar G... public keys via StrKey", () => {
    expect(isValidStellarAddress(VALID_G)).toBe(true);
    expect(isValidStellarAddress("0x" + "ab".repeat(20))).toBe(false);
    expect(isValidStellarAddress("GBADKEY")).toBe(false);
    expect(isValidStellarAddress("")).toBe(false);
  });

  test("builds SEP-0007 pay URIs for USDC and XLM", () => {
    vi.stubEnv("STELLAR_MODE", "testnet");
    const usdcUri = buildStellarPayUri({ destination: VALID_G, amount: "2.50", asset: "USDC", memo: "MEAT123" });
    expect(usdcUri).toContain("web+stellar:pay?");
    expect(usdcUri).toContain("asset_code=USDC");
    expect(usdcUri).toContain("memo=MEAT123");
    expect(usdcUri).toContain("memo_type=MEMO_TEXT");

    const xlmUri = buildStellarPayUri({ destination: VALID_G, amount: "10", asset: "XLM", memo: "TOKENS99" });
    expect(xlmUri).not.toContain("asset_code=");
    expect(xlmUri).toContain("memo=TOKENS99");
  });

  test("formats 7-decimal stroop amounts and Stellar Expert links", () => {
    expect(formatStellarAmount("1.2500000")).toBe("1.25");
    expect(formatStellarAmount("0.0000001")).toBe("0.0000001");
    expect(() => formatStellarAmount("not-a-number")).toThrow(StellarFailure);

    expect(stellarExplorerTxUrl("abc123", "testnet")).toBe("https://stellar.expert/explorer/testnet/tx/abc123");
    expect(stellarExplorerAccountUrl(VALID_G, "mainnet")).toBe(`https://stellar.expert/explorer/public/account/${VALID_G}`);
  });
});

describe("Practice mode simulation and mainnet guard", () => {
  test("creates payment intents, simulates sends, and verifies txs in practice mode", async () => {
    vi.stubEnv("STELLAR_MODE", "practice");
    expect(stellarMode()).toBe("practice");

    const intent = await createPaymentIntent({
      amountNgn: "1500",
      amountUsdc: "1.00",
      reference: "BUYMETOKENS123456789",
      customer: { email: "fan@buy-me-tokens.test", first_name: "Ada", last_name: "Grill" },
      successUrl: "http://localhost:3000/@ada/thanks",
      cancelUrl: "http://localhost:3000/@ada",
      metadata: { treat: "meat" },
    });
    expect(isValidStellarAddress(intent.destination)).toBe(true);
    expect(intent.wallets).toHaveLength(2);
    expect(intent.memo).toBe("BUYMETOKENS123456789");

    const fee = await stellarNetworkFee("stellar_usdc");
    expect(fee).toBeGreaterThan(0);

    const hash = await sendStellarPayment({
      token: "USDC",
      network: "stellar_usdc",
      to: VALID_G,
      amount: "1.00",
      memo: "TEST",
    });
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(await verifyStellarTx(hash)).toEqual({ confirmed: true, message: "practice" });
    expect(await stellarTxStatus(hash)).toBe("completed");
    expect(await ngnPerUsd()).toBe(1500);
  });

  test("mainnet refuses send without ALLOW_PRODUCTION_EXECUTION=true", async () => {
    vi.stubEnv("STELLAR_MODE", "mainnet");
    vi.stubEnv("ALLOW_PRODUCTION_EXECUTION", "false");
    await expect(
      sendStellarPayment({ token: "USDC", network: "stellar_usdc", to: VALID_G, amount: "1.00" }),
    ).rejects.toThrow(StellarConfigError);
  });
});


describe("Soroban record_tip helpers and RPC sync", () => {
  test("converts 7-decimal Stellar amounts to exact stroops and rejects invalid inputs", () => {
    expect(toStroops("1")).toBe(10_000_000n);
    expect(toStroops("1.25")).toBe(12_500_000n);
    expect(toStroops("0.0000001")).toBe(1n);
    expect(toStroops("42.1234567")).toBe(421_234_567n);
    expect(() => toStroops("0")).toThrow(StellarFailure);
    expect(() => toStroops("-5")).toThrow(StellarFailure);
    expect(() => toStroops("1.12345678")).toThrow(StellarFailure);
    expect(() => toStroops("abc")).toThrow(StellarFailure);
  });

  test("hashes creator handles deterministically into 32-byte SHA-256 digests", () => {
    const h1 = hashHandle("@Ada_Grill");
    const h2 = hashHandle("ada_grill");
    expect(h1).toHaveLength(32);
    expect(h1.equals(h2)).toBe(true);
    expect(hashIdentifier("REF123")).toHaveLength(32);
    expect(() => hashHandle("   ")).toThrow(StellarFailure);
    expect(normalizeTreatSymbol("meathouse-platter")).toBe("meathouse_platter");
    expect(normalizeTreatSymbol("")).toBe("tokens");
  });

  test("no-ops cleanly in practice mode or when STELLAR_CONTRACT_ID is unset", async () => {
    vi.stubEnv("STELLAR_MODE", "practice");
    expect(
      await recordTipOnChain({ tipId: "REF1", creatorHandle: "ada_grill", amount: "2.50" }),
    ).toEqual({ synced: false, txHash: null, reason: "practice" });

    vi.stubEnv("STELLAR_MODE", "testnet");
    vi.stubEnv("STELLAR_CONTRACT_ID", "");
    expect(
      await recordTipOnChain({ tipId: "REF1", creatorHandle: "ada_grill", amount: "2.50" }),
    ).toEqual({ synced: false, txHash: null, reason: "unconfigured" });
  });

  test("simulates, assembles, signs, and submits record_tip via Soroban RPC", async () => {
    const { Account, Keypair, rpc, SorobanDataBuilder, StrKey, xdr } = await import("@stellar/stellar-sdk");
    const signer = Keypair.random();
    const contractId = StrKey.encodeContract(Buffer.alloc(32, 7));
    vi.stubEnv("STELLAR_MODE", "testnet");
    vi.stubEnv("STELLAR_CONTRACT_ID", contractId);
    vi.stubEnv("STELLAR_TREASURY_SECRET", signer.secret());

    const args = buildRecordTipArgs(
      { tipId: "REF99", creatorHandle: "@ada_grill", treatKind: "meat", quantity: 2, amount: "3.5", assetSymbol: "USDC" },
      signer.publicKey(),
    );
    expect(args).toHaveLength(8);

    const fakeRpc = {
      getAccount: vi.fn(async (pub: string) => new Account(pub, "100")),
      simulateTransaction: vi.fn(async () => ({
        _parsed: true,
        id: "sim1",
        latestLedger: 10,
        minResourceFee: "100",
        transactionData: new SorobanDataBuilder(),
        result: { auth: [], retval: xdr.ScVal.scvVoid() },
        events: [],
      })),
      sendTransaction: vi.fn(async (signedTx: { signatures: unknown[] }) => {
        expect(signedTx.signatures).toHaveLength(1);
        return { status: "PENDING", hash: "ab".repeat(32) };
      }),
      getTransaction: vi.fn(async () => ({ status: rpc.Api.GetTransactionStatus.SUCCESS })),
    };

    const res = await recordTipOnChain(
      { tipId: "REF99", creatorHandle: "@ada_grill", treatKind: "meat", quantity: 2, amount: "3.5" },
      { rpcServer: fakeRpc as never, pollAttempts: 2, pollIntervalMs: 0 },
    );
    expect(res).toEqual({ synced: true, txHash: "ab".repeat(32) });
    expect(fakeRpc.simulateTransaction).toHaveBeenCalledTimes(1);
    expect(fakeRpc.sendTransaction).toHaveBeenCalledTimes(1);
  });
});
