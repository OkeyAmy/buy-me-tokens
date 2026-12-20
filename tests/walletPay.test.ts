import { afterEach, expect, test, vi } from "vitest";

import { normalizeStellarAmount, walletPay } from "@/lib/walletPay";

const STELLAR_ADDR = "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";
afterEach(() => vi.unstubAllEnvs());

test("normalizes Stellar USDC amounts cleanly to 2dp", () => {
  expect(normalizeStellarAmount("1")).toBe("1.00");
  expect(normalizeStellarAmount("0.8")).toBe("0.80");
  expect(normalizeStellarAmount("12.55")).toBe("12.55");
});

test("mainnet builds a real Stellar Mainnet USDC SEP-0007 pay URI", () => {
  vi.stubEnv("STELLAR_MODE", "mainnet");
  const p = walletPay(STELLAR_ADDR, "1.00", "MEMOREF123");
  expect(p).toMatchObject({
    address: STELLAR_ADDR,
    amountUsdc: "1.00",
    asset: "USDC",
    memo: "MEMOREF123",
    networkName: "Stellar Mainnet",
    decimals: 7,
    simulate: false,
  });
  expect(p?.payUri).toContain("web+stellar:pay?");
  expect(p?.payUri).toContain("asset_code=USDC");
  expect(p?.payUri).toContain("memo=MEMOREF123");
});

test("testnet builds a Stellar Testnet URI and practice simulates", () => {
  vi.stubEnv("STELLAR_MODE", "testnet");
  expect(walletPay(STELLAR_ADDR, "2.50", "REF1")).toMatchObject({
    networkName: "Stellar Testnet",
    simulate: false,
  });
  vi.stubEnv("STELLAR_MODE", "practice");
  expect(walletPay(STELLAR_ADDR, "2.50", "REF1")).toMatchObject({
    simulate: true,
  });
});

test("non-Stellar address returns null", () => {
  vi.stubEnv("STELLAR_MODE", "mainnet");
  expect(walletPay(undefined, "1.00")).toBeNull();
  expect(walletPay("0x" + "ab".repeat(20), "1.00")).toBeNull();
  expect(walletPay("not-a-stellar-key", "1.00")).toBeNull();
});

test("XLM settlement builds native SEP-0007 URI with 7-decimal displayAmount and fee breakdown", () => {
  vi.stubEnv("STELLAR_MODE", "testnet");
  const p = walletPay(STELLAR_ADDR, "1.20", "TOKENPACK1", "XLM", {
    platformFeeUsdc: "0.06",
    netCreatorUsdc: "1.14",
    itemLabel: "Tokens (XLM / USDC Token Pack)",
  });
  expect(p).toMatchObject({
    asset: "XLM",
    assetIssuer: "native",
    displayAmount: "10.0000000",
    platformFee: "0.5000000",
    netCreator: "9.5000000",
    itemLabel: "Tokens (XLM / USDC Token Pack)",
    decimals: 7,
  });
  expect(p?.payUri).toContain("web+stellar:pay?");
  expect(p?.payUri).not.toContain("asset_code=USDC");
  expect(p?.payUri).toContain("amount=10.0000000");
});
