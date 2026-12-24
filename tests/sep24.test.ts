import { Keypair, Networks, TransactionBuilder, WebAuth } from "@stellar/stellar-sdk";
import { afterEach, describe, expect, test, vi } from "vitest";

import {
  authenticateSep10,
  discoverAnchorToml,
  initiateSep24Withdrawal,
  normalizeAnchorDomain,
  parseStellarToml,
  StellarConfigError,
  StellarFailure,
} from "@/lib/stellar";

const ANCHOR_SERVER_KP = Keypair.random();
const CLIENT_KP = Keypair.random();

const SAMPLE_TOML = `
# Regulated Stellar SEP-24 Anchor TOML
SIGNING_KEY = "${ANCHOR_SERVER_KP.publicKey()}"
WEB_AUTH_ENDPOINT = "https://anchor.ngn.example/auth"
TRANSFER_SERVER_SEP0024 = "https://anchor.ngn.example/sep24/"

[[CURRENCIES]]
code = "USDC"
issuer = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5"
is_asset_anchored = false
desc = "USD Coin on Stellar"

[[CURRENCIES]]
code = "NGNC"
is_asset_anchored = true
anchor_asset_type = "fiat"
`;

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("SEP-24 stellar.toml parsing and validation", () => {
  test("parses endpoints, signing key, comments, and [[CURRENCIES]] sections", () => {
    const cfg = parseStellarToml(SAMPLE_TOML, "https://Anchor.NGN.Example/");
    expect(cfg.domain).toBe("anchor.ngn.example");
    expect(cfg.signingKey).toBe(ANCHOR_SERVER_KP.publicKey());
    expect(cfg.webAuthEndpoint).toBe("https://anchor.ngn.example/auth");
    expect(cfg.transferServerSep24).toBe("https://anchor.ngn.example/sep24");
    expect(cfg.currencies).toHaveLength(2);
    expect(cfg.currencies[0]).toMatchObject({ code: "USDC", isAssetAnchored: false });
    expect(cfg.currencies[1]).toMatchObject({ code: "NGNC", isAssetAnchored: true, anchorAssetType: "fiat" });
  });

  test("rejects malformed domains, non-HTTPS endpoints, missing SEP-24 URLs, and invalid SIGNING_KEY", () => {
    expect(() => normalizeAnchorDomain("")).toThrow(StellarFailure);
    expect(() => normalizeAnchorDomain("bad..domain/evil")).toThrow(StellarFailure);

    expect(() =>
      parseStellarToml(
        `WEB_AUTH_ENDPOINT = "http://anchor.ngn.example/auth"\nTRANSFER_SERVER_SEP0024 = "https://anchor.ngn.example/sep24"`,
        "anchor.ngn.example",
      ),
    ).toThrow(/must use https/);

    expect(() =>
      parseStellarToml(`WEB_AUTH_ENDPOINT = "https://anchor.ngn.example/auth"`, "anchor.ngn.example"),
    ).toThrow(/TRANSFER_SERVER_SEP0024/);

    expect(() =>
      parseStellarToml(
        `SIGNING_KEY = "GBADKEY"\nWEB_AUTH_ENDPOINT = "https://anchor.ngn.example/auth"\nTRANSFER_SERVER_SEP0024 = "https://anchor.ngn.example/sep24"`,
        "anchor.ngn.example",
      ),
    ).toThrow(/SIGNING_KEY/);
  });
});

describe("Practice mode deterministic fallback and SEP-10 / SEP-24 flow", () => {
  test("returns deterministic simulated anchor session in practice mode", async () => {
    vi.stubEnv("STELLAR_MODE", "practice");
    const first = await initiateSep24Withdrawal({
      withdrawalId: "w-12345",
      amount: "25.50",
      assetCode: "USDC",
      anchorDomain: "ngn-anchor.example",
    });
    const second = await initiateSep24Withdrawal({
      withdrawalId: "w-12345",
      amount: "25.5000000",
      assetCode: "USDC",
      anchorDomain: "ngn-anchor.example",
    });

    expect(first).toEqual(second);
    expect(first.simulated).toBe(true);
    expect(first.type).toBe("interactive_customer_info_needed");
    expect(first.id).toMatch(/^sep24_practice_[0-9a-f]{16}$/);
    expect(first.url).toContain("https://ngn-anchor.example/sep24/interactive/withdraw?");
    expect(first.url).toContain("practice=1");
  });

  test("executes stellar.toml discovery, SEP-10 challenge signing, and SEP-24 interactive withdraw on testnet", async () => {
    const challengeXdr = WebAuth.buildChallengeTx(
      ANCHOR_SERVER_KP,
      CLIENT_KP.publicKey(),
      "anchor.ngn.example",
      300,
      Networks.TESTNET,
      "anchor.ngn.example",
    );

    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const u = String(input);
      if (u === "https://anchor.ngn.example/.well-known/stellar.toml") {
        return new Response(SAMPLE_TOML, { status: 200 });
      }
      if (u.startsWith("https://anchor.ngn.example/auth?") && (!init?.method || init.method === "GET")) {
        return new Response(
          JSON.stringify({ transaction: challengeXdr, network_passphrase: Networks.TESTNET }),
          { status: 200 },
        );
      }
      if (u === "https://anchor.ngn.example/auth" && init?.method === "POST") {
        const body = JSON.parse(String(init.body)) as { transaction: string };
        const signed = TransactionBuilder.fromXDR(body.transaction, Networks.TESTNET);
        expect(signed.signatures.length).toBeGreaterThanOrEqual(2);
        return new Response(JSON.stringify({ token: "jwt-sep10-token" }), { status: 200 });
      }
      if (u === "https://anchor.ngn.example/sep24/transactions/withdraw/interactive") {
        expect((init?.headers as Record<string, string>).authorization).toBe("Bearer jwt-sep10-token");
        return new Response(
          JSON.stringify({
            type: "interactive_customer_info_needed",
            id: "sep24-live-tx-1",
            url: "https://anchor.ngn.example/sep24/ui?tx=sep24-live-tx-1",
          }),
          { status: 200 },
        );
      }
      return new Response("not found", { status: 404 });
    }) as unknown as typeof fetch;

    const anchor = await discoverAnchorToml("anchor.ngn.example", { fetchImpl: mockFetch });
    const jwt = await authenticateSep10({
      anchor,
      clientKeypair: CLIENT_KP,
      mode: "testnet",
      homeDomain: "anchor.ngn.example",
      fetchImpl: mockFetch,
    });
    expect(jwt).toBe("jwt-sep10-token");

    const session = await initiateSep24Withdrawal({
      withdrawalId: "w-live-1",
      amount: "42.25",
      assetCode: "USDC",
      anchorDomain: "anchor.ngn.example",
      clientSecret: CLIENT_KP.secret(),
      mode: "testnet",
      fetchImpl: mockFetch,
    });
    expect(session).toEqual({
      id: "sep24-live-tx-1",
      url: "https://anchor.ngn.example/sep24/ui?tx=sep24-live-tx-1",
      type: "interactive_customer_info_needed",
      anchorDomain: "anchor.ngn.example",
      simulated: false,
    });
  });

  test("guards mainnet SEP-24 initiation when ALLOW_PRODUCTION_EXECUTION is not true", async () => {
    vi.stubEnv("ALLOW_PRODUCTION_EXECUTION", "false");
    await expect(
      initiateSep24Withdrawal({
        withdrawalId: "w-main",
        amount: "10",
        anchorDomain: "anchor.ngn.example",
        clientSecret: CLIENT_KP.secret(),
        mode: "mainnet",
      }),
    ).rejects.toThrow(StellarConfigError);
  });
});
