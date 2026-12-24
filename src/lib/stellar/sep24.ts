import { createHash } from "node:crypto";

import { Keypair, TransactionBuilder, WebAuth } from "@stellar/stellar-sdk";

import { formatStellarAmount } from "./client";
import {
  isValidStellarAddress,
  networkPassphrase,
  StellarConfigError,
  StellarError,
  StellarFailure,
  stellarMode,
  type StellarMode,
} from "./config";

export interface AnchorCurrency {
  code: string;
  issuer?: string;
  isAssetAnchored?: boolean;
  anchorAssetType?: string;
  desc?: string;
}

export interface AnchorTomlConfig {
  domain: string;
  signingKey?: string;
  webAuthEndpoint: string;
  transferServerSep24: string;
  currencies: AnchorCurrency[];
}

export interface Sep24InteractiveSession {
  id: string;
  url: string;
  type: "interactive_customer_info_needed";
  anchorDomain: string;
  simulated: boolean;
}

export interface Sep24ValidateOptions {
  allowHttp?: boolean;
}

const DEFAULT_PRACTICE_ANCHOR = "anchor.stellar.example";

function stripInlineComment(line: string): string {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '"' && !inSingle && line[i - 1] !== "\\") inDouble = !inDouble;
    else if (ch === "#" && !inSingle && !inDouble) return line.slice(0, i).trim();
  }
  return line.trim();
}

function unquoteTomlValue(raw: string): string | boolean {
  const val = raw.trim();
  if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
    return val.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, "\\");
  }
  if (val === "true") return true;
  if (val === "false") return false;
  return val;
}

export function normalizeAnchorDomain(domain: string): string {
  const trimmed = domain.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/+$/, "");
  if (!trimmed || !/^[a-z0-9.-]+(?::\d{1,5})?$/.test(trimmed) || trimmed.includes("..")) {
    throw new StellarFailure(`Invalid Stellar anchor domain: "${domain}"`);
  }
  return trimmed;
}

function validateEndpointUrl(rawUrl: string | undefined, field: string, opts?: Sep24ValidateOptions): string {
  if (!rawUrl || !rawUrl.trim()) {
    throw new StellarFailure(`stellar.toml is missing required ${field}.`);
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new StellarFailure(`stellar.toml ${field} is not a valid URL: ${rawUrl}`);
  }
  const isLocalHttp =
    parsed.protocol === "http:" &&
    Boolean(opts?.allowHttp) &&
    (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1");
  if (parsed.protocol !== "https:" && !isLocalHttp) {
    throw new StellarFailure(`stellar.toml ${field} must use https:// (got ${parsed.protocol}).`);
  }
  return parsed.toString().replace(/\/+$/, "");
}

export function parseStellarToml(
  tomlText: string,
  domain: string,
  opts?: Sep24ValidateOptions,
): AnchorTomlConfig {
  const normalizedDomain = normalizeAnchorDomain(domain);
  const top: Record<string, string | boolean> = {};
  const currencies: Record<string, string | boolean>[] = [];
  let section: "root" | "currency" | "other" = "root";

  for (const rawLine of tomlText.split(/\r?\n/)) {
    const line = stripInlineComment(rawLine);
    if (!line) continue;
    if (line === "[[CURRENCIES]]") {
      section = "currency";
      currencies.push({});
      continue;
    }
    if (line.startsWith("[")) {
      section = "other";
      continue;
    }
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    const val = unquoteTomlValue(line.slice(eq + 1));
    if (section === "root") top[key] = val;
    else if (section === "currency" && currencies.length > 0) {
      currencies[currencies.length - 1]![key] = val;
    }
  }

  const signingKey = typeof top.SIGNING_KEY === "string" ? top.SIGNING_KEY.trim() : undefined;
  if (signingKey && !isValidStellarAddress(signingKey)) {
    throw new StellarFailure(`stellar.toml SIGNING_KEY is not a valid Stellar G... key.`);
  }

  return {
    domain: normalizedDomain,
    signingKey,
    webAuthEndpoint: validateEndpointUrl(String(top.WEB_AUTH_ENDPOINT ?? ""), "WEB_AUTH_ENDPOINT", opts),
    transferServerSep24: validateEndpointUrl(
      String(top.TRANSFER_SERVER_SEP0024 ?? ""),
      "TRANSFER_SERVER_SEP0024",
      opts,
    ),
    currencies: currencies
      .filter((c) => typeof c.code === "string" && String(c.code).trim().length > 0)
      .map((c) => ({
        code: String(c.code).trim(),
        issuer: typeof c.issuer === "string" ? c.issuer.trim() : undefined,
        isAssetAnchored: typeof c.is_asset_anchored === "boolean" ? c.is_asset_anchored : undefined,
        anchorAssetType: typeof c.anchor_asset_type === "string" ? c.anchor_asset_type : undefined,
        desc: typeof c.desc === "string" ? c.desc : undefined,
      })),
  };
}

export async function discoverAnchorToml(
  domain: string,
  options: Sep24ValidateOptions & { fetchImpl?: typeof fetch } = {},
): Promise<AnchorTomlConfig> {
  const normalized = normalizeAnchorDomain(domain);
  const scheme =
    options.allowHttp && (normalized.startsWith("localhost") || normalized.startsWith("127.0.0.1"))
      ? "http"
      : "https";
  const fetchFn = options.fetchImpl ?? fetch;
  const res = await fetchFn(`${scheme}://${normalized}/.well-known/stellar.toml`, {
    headers: { accept: "text/plain" },
  });
  if (!res.ok) {
    throw new StellarError(`Failed to fetch stellar.toml from ${normalized} (HTTP ${res.status}).`);
  }
  const text = await res.text();
  return parseStellarToml(text, normalized, options);
}

export async function authenticateSep10(args: {
  anchor: AnchorTomlConfig;
  clientKeypair: Keypair;
  mode?: StellarMode;
  homeDomain?: string;
  fetchImpl?: typeof fetch;
}): Promise<string> {
  const mode = args.mode ?? stellarMode();
  const fetchFn = args.fetchImpl ?? fetch;
  const url = new URL(args.anchor.webAuthEndpoint);
  url.searchParams.set("account", args.clientKeypair.publicKey());
  if (args.homeDomain) url.searchParams.set("home_domain", args.homeDomain);

  const challengeRes = await fetchFn(url.toString(), { headers: { accept: "application/json" } });
  if (!challengeRes.ok) {
    throw new StellarError(`SEP-10 challenge request failed (HTTP ${challengeRes.status}).`);
  }
  const challengeJson = (await challengeRes.json()) as {
    transaction?: string;
    network_passphrase?: string;
  };
  if (!challengeJson.transaction) {
    throw new StellarFailure("SEP-10 challenge response did not contain a transaction XDR.");
  }

  const passphrase = challengeJson.network_passphrase ?? networkPassphrase(mode);
  let tx;
  if (args.anchor.signingKey) {
    const read = WebAuth.readChallengeTx(
      challengeJson.transaction,
      args.anchor.signingKey,
      passphrase,
      args.homeDomain ?? args.anchor.domain,
      url.host,
    );
    tx = read.tx;
  } else {
    tx = TransactionBuilder.fromXDR(challengeJson.transaction, passphrase);
    if ("sequence" in tx && tx.sequence !== "0") {
      throw new StellarFailure("SEP-10 challenge transaction sequence number must be 0.");
    }
  }

  tx.sign(args.clientKeypair);
  const tokenRes = await fetchFn(args.anchor.webAuthEndpoint, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ transaction: tx.toXDR() }),
  });
  if (!tokenRes.ok) {
    throw new StellarFailure(`SEP-10 signed challenge rejected (HTTP ${tokenRes.status}).`);
  }
  const tokenJson = (await tokenRes.json()) as { token?: string };
  if (!tokenJson.token) {
    throw new StellarFailure("SEP-10 token response did not include a JWT token.");
  }
  return tokenJson.token;
}

function resolveClientKeypair(mode: StellarMode, secretOverride?: string): Keypair {
  if (mode === "mainnet" && process.env.ALLOW_PRODUCTION_EXECUTION !== "true") {
    throw new StellarConfigError(
      "Mainnet mode moves real Stellar assets: set ALLOW_PRODUCTION_EXECUTION=true to allow it.",
    );
  }
  const secret = (secretOverride ?? process.env.STELLAR_TREASURY_SECRET ?? "").trim();
  if (!secret) throw new StellarConfigError("STELLAR_TREASURY_SECRET is not set.");
  try {
    return Keypair.fromSecret(secret);
  } catch {
    throw new StellarConfigError("STELLAR_TREASURY_SECRET is not a valid Stellar secret key.");
  }
}

export async function initiateSep24Withdrawal(args: {
  withdrawalId: string;
  amount: string;
  assetCode?: string;
  anchorDomain?: string;
  lang?: string;
  clientSecret?: string;
  customerFields?: Record<string, string>;
  mode?: StellarMode;
  allowHttp?: boolean;
  fetchImpl?: typeof fetch;
}): Promise<Sep24InteractiveSession> {
  const mode = args.mode ?? stellarMode();
  const formattedAmount = formatStellarAmount(args.amount);
  const assetCode = (args.assetCode ?? process.env.STELLAR_ANCHOR_ASSET_CODE ?? "USDC").trim().toUpperCase();
  if (!/^[A-Z0-9]{1,12}$/.test(assetCode)) {
    throw new StellarFailure(`Invalid SEP-24 asset_code: "${assetCode}"`);
  }

  const rawDomain = (args.anchorDomain ?? process.env.STELLAR_ANCHOR_DOMAIN ?? "").trim();
  if (mode === "practice") {
    const domain = rawDomain ? normalizeAnchorDomain(rawDomain) : DEFAULT_PRACTICE_ANCHOR;
    const digest = createHash("sha256")
      .update(`${domain}:${args.withdrawalId}:${assetCode}:${formattedAmount}`)
      .digest("hex")
      .slice(0, 16);
    const id = `sep24_practice_${digest}`;
    const params = new URLSearchParams({
      transaction_id: id,
      asset_code: assetCode,
      amount: formattedAmount,
      lang: args.lang ?? "en",
      practice: "1",
    });
    return {
      id,
      url: `https://${domain}/sep24/interactive/withdraw?${params.toString()}`,
      type: "interactive_customer_info_needed",
      anchorDomain: domain,
      simulated: true,
    };
  }

  if (!rawDomain) {
    throw new StellarConfigError("STELLAR_ANCHOR_DOMAIN is not configured for SEP-24 withdrawals.");
  }
  const clientKeypair = resolveClientKeypair(mode, args.clientSecret);
  const anchor = await discoverAnchorToml(rawDomain, {
    allowHttp: args.allowHttp,
    fetchImpl: args.fetchImpl,
  });
  const jwt = await authenticateSep10({
    anchor,
    clientKeypair,
    mode,
    homeDomain: anchor.domain,
    fetchImpl: args.fetchImpl,
  });

  const fetchFn = args.fetchImpl ?? fetch;
  const endpoint = `${anchor.transferServerSep24}/transactions/withdraw/interactive`;
  const res = await fetchFn(endpoint, {
    method: "POST",
    headers: {
      authorization: `Bearer ${jwt}`,
      "content-type": "application/json",
      accept: "application/json",
    },
    body: JSON.stringify({
      asset_code: assetCode,
      account: clientKeypair.publicKey(),
      amount: formattedAmount,
      lang: args.lang ?? "en",
      ...(args.customerFields ?? {}),
    }),
  });
  if (!res.ok) {
    throw new StellarFailure(`SEP-24 interactive withdraw request failed (HTTP ${res.status}).`);
  }
  const body = (await res.json()) as { type?: string; url?: string; id?: string };
  if (body.type !== "interactive_customer_info_needed" || !body.url || !body.id) {
    throw new StellarFailure("SEP-24 anchor returned an invalid interactive withdrawal response.");
  }
  validateEndpointUrl(body.url, "SEP-24 interactive url", { allowHttp: args.allowHttp });
  return {
    id: body.id,
    url: body.url,
    type: "interactive_customer_info_needed",
    anchorDomain: anchor.domain,
    simulated: false,
  };
}
