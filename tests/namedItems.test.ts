import { describe, expect, it } from "vitest";
import {
  DEFAULT_PLATFORM_FEE_BPS,
  NAMED_ITEMS,
  PREVIEW_NGN_PER_USD,
  PREVIEW_USD_PER_XLM,
  previewTokenPurchase,
  toStellar7,
  usdcToXlm7,
} from "../src/lib/namedItems";

describe("NAMED_ITEMS", () => {
  it("defines the four expected items with unique ids and positive default NGN amounts", () => {
    expect(NAMED_ITEMS).toHaveLength(4);
    expect(NAMED_ITEMS.map((item) => item.id)).toEqual(["tokens", "meat", "meathouse", "custom"]);
    for (const item of NAMED_ITEMS) {
      expect(item.defaultNgn).toBeGreaterThan(0);
    }
    expect(NAMED_ITEMS.find((i) => i.id === "custom")?.image).toBeNull();
  });
});

describe("toStellar7", () => {
  it("formats positive numbers to exact 7-decimal stroop precision", () => {
    expect(toStellar7(1)).toBe("1.0000000");
    expect(toStellar7(0.12345678)).toBe("0.1234568");
    expect(toStellar7(12.5)).toBe("12.5000000");
  });

  it("returns 0.0000000 for zero, negative, NaN, and non-finite inputs", () => {
    expect(toStellar7(0)).toBe("0.0000000");
    expect(toStellar7(-10)).toBe("0.0000000");
    expect(toStellar7(Number.NaN)).toBe("0.0000000");
    expect(toStellar7(Number.POSITIVE_INFINITY)).toBe("0.0000000");
    expect(toStellar7(Number.NEGATIVE_INFINITY)).toBe("0.0000000");
  });
});

describe("usdcToXlm7", () => {
  it("converts valid USDC strings to 7-decimal XLM using default and custom rates", () => {
    expect(usdcToXlm7("1.20")).toBe("10.0000000");
    expect(usdcToXlm7("1.00", 0.25)).toBe("4.0000000");
    expect(usdcToXlm7("1", PREVIEW_USD_PER_XLM)).toBe((1 / PREVIEW_USD_PER_XLM).toFixed(7));
  });

  it("returns 0.0000000 for invalid, zero, negative amounts or non-positive rates", () => {
    expect(usdcToXlm7("0")).toBe("0.0000000");
    expect(usdcToXlm7("-5")).toBe("0.0000000");
    expect(usdcToXlm7("not-a-number")).toBe("0.0000000");
    expect(usdcToXlm7("10", 0)).toBe("0.0000000");
    expect(usdcToXlm7("10", -0.1)).toBe("0.0000000");
  });
});

describe("previewTokenPurchase", () => {
  it("computes exact 7-decimal USDC preview and default 5% fee breakdown", () => {
    const preview = previewTokenPurchase(PREVIEW_NGN_PER_USD * 10, "USDC");
    expect(preview).toEqual({
      asset: "USDC",
      gross7: "10.0000000",
      fee7: "0.5000000",
      net7: "9.5000000",
      feePct: "5",
    });
    expect(DEFAULT_PLATFORM_FEE_BPS).toBe(500);
  });

  it("computes exact 7-decimal XLM preview and fee breakdown", () => {
    const preview = previewTokenPurchase(1800, "XLM", 1500, 500);
    expect(preview).toEqual({
      asset: "XLM",
      gross7: "10.0000000",
      fee7: "0.5000000",
      net7: "9.5000000",
      feePct: "5",
    });
  });

  it("handles zero and negative NGN inputs safely", () => {
    for (const amount of [0, -500]) {
      expect(previewTokenPurchase(amount, "USDC")).toEqual({
        asset: "USDC",
        gross7: "0.0000000",
        fee7: "0.0000000",
        net7: "0.0000000",
        feePct: "5",
      });
    }
  });

  it("supports custom bps including fractional fee percentages and zero fee", () => {
    const fractional = previewTokenPurchase(1500, "USDC", 1500, 250);
    expect(fractional.feePct).toBe("2.5");
    expect(fractional.gross7).toBe("1.0000000");
    expect(fractional.fee7).toBe("0.0250000");
    expect(fractional.net7).toBe("0.9750000");

    const zeroFee = previewTokenPurchase(1500, "USDC", 1500, 0);
    expect(zeroFee.feePct).toBe("0");
    expect(zeroFee.fee7).toBe("0.0000000");
    expect(zeroFee.net7).toBe("1.0000000");
  });
});
