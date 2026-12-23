import { randomBytes } from "node:crypto";

import { db } from "./db";
import { feeUsdt, fromMicro, ngnToUsdt, toMicro } from "./money";
import { expireIfStale } from "./payments";
import { getRate } from "./rates";
import { createPaymentIntent, type StellarAssetCode } from "./stellar";
import { walletPay, type WalletPay } from "./walletPay";

/** Safe to show to the supporter. */
export class CheckoutBusy extends Error {}
export class CheckoutInvalid extends Error {}

const ALPHA = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
/** 20 chars of [A-Z0-9], fits cleanly inside Stellar's 28-byte Memo.text limit. */
export function newRef(): string {
  let s = "";
  while (s.length < 20) for (const b of randomBytes(32)) if (b < 252 && s.length < 20) s += ALPHA[b % 36];
  return s;
}

export type CheckoutInput = {
  kind: "treat" | "goal" | "group";
  creatorId?: string;
  goalId?: string;
  groupId?: string;
  quantity?: number;
  amountNgn: number;
  asset?: StellarAssetCode;
  itemLabel?: string;
  supporter: { name: string; email: string; message?: string; isPublic: boolean };
  successPath: string;
  /** Public origin for redirect URLs; defaults to PUBLIC_APP_URL. */
  origin?: string;
};

const MAX_NGN = 10_000_000;

/** `wallet` is set when the supporter can pay straight from a Stellar wallet (Freighter, Lobstr, xBull, or QR). */
export type Checkout = { ref: string; url: string; wallet?: WalletPay | null };

/** Creates a pending payment row at the current rate, then a Stellar payment intent. */
export async function startCheckout(i: CheckoutInput): Promise<Checkout> {
  let creatorId = i.creatorId;
  let goalId: string | null = null;
  if (i.kind === "goal" && i.goalId) {
    const [g] = await db()`select creator_id from goals where id = ${i.goalId}`;
    if (!g) throw new CheckoutInvalid("We couldn't find that goal.");
    creatorId = g.creator_id;
    goalId = i.goalId;
  } else if (i.kind !== "treat" || !creatorId) throw new CheckoutInvalid("This kind of payment is not available yet.");
  const [c] = await db()`select unit_price_ngn from creators where user_id = ${creatorId!}`;
  if (!c) throw new CheckoutInvalid("We couldn't find that page.");
  const unit = Number(c.unit_price_ngn);

  const { name, email, message } = i.supporter;
  if (name.length > 50) throw new CheckoutInvalid("Name can be at most 50 characters.");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) throw new CheckoutInvalid("Enter a valid email address.");
  if ((message ?? "").length > 280) throw new CheckoutInvalid("Message can be at most 280 characters.");

  const n = Number.isInteger(i.amountNgn) ? i.amountNgn : NaN;
  let quantity = 1;
  if (goalId) {
    if (i.quantity !== undefined || !(n >= 1 && n <= MAX_NGN)) throw new CheckoutInvalid("Choose a valid amount.");
  } else if (i.quantity !== undefined) {
    quantity = i.quantity;
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 50) throw new CheckoutInvalid("Pick between 1 and 50.");
    if (n !== unit * quantity) throw new CheckoutInvalid("That amount doesn't match the price. Refresh and try again.");
  } else if (!(n >= unit && n <= MAX_NGN)) {
    throw new CheckoutInvalid(`Choose an amount of at least ₦${unit.toLocaleString("en-NG")}.`);
  }

  let rate: number;
  try {
    rate = (await getRate()).ngnPerUsd;
  } catch {
    throw new CheckoutBusy("Prices are updating, try again in a minute.");
  }
  const asset: StellarAssetCode = i.asset === "XLM" ? "XLM" : "USDC";
  const network = asset === "XLM" ? "stellar_xlm" : "stellar_usdc";
  const usdc = ngnToUsdt(n, rate);
  const ref = newRef();
  await db()`
    insert into payments (ref, kind, creator_id, goal_id, supporter_name, supporter_email, message, is_public, quantity, amount_ngn, amount_usdt, rate, network, status)
    values (${ref}, ${i.kind}, ${creatorId!}, ${goalId}, ${name.trim()}, ${email.trim()}, ${message?.trim() || null}, ${i.supporter.isPublic}, ${quantity}, ${n}, ${usdc}, ${rate}, ${network}, 'pending')`;

  const base = (i.origin ?? process.env.PUBLIC_APP_URL ?? "").replace(/\/$/, "");
  const tail = goalId ? "&thanks=1" : "";
  return attachLink(ref, {
    amountNgn: n,
    amountUsdt: usdc,
    asset,
    itemLabel: i.itemLabel,
    name,
    email,
    base,
    successPath: `${i.successPath}?ref=${ref}${tail}`,
    cancelPath: goalId ? i.successPath : i.successPath.replace(/\/thanks$/, ""),
  });
}

/** Creates the Stellar payment intent for a pending payment and stores it; a failure marks the payment failed. */
export async function attachLink(
  ref: string,
  a: { amountNgn: number; amountUsdt?: string; asset?: StellarAssetCode; itemLabel?: string; name: string; email: string; base: string; successPath: string; cancelPath: string },
): Promise<Checkout> {
  const [first, ...rest] = a.name.trim().split(/\s+/).filter(Boolean);
  const asset: StellarAssetCode = a.asset === "XLM" ? "XLM" : "USDC";
  const targetNet = asset === "XLM" ? "stellar_xlm" : "stellar_usdc";
  try {
    const intent = await createPaymentIntent({
      amountNgn: String(a.amountNgn),
      amountUsdc: a.amountUsdt,
      reference: ref,
      customer: { email: a.email.trim(), first_name: first ?? "Supporter", last_name: rest.join(" ") || "-" },
      successUrl: `${a.base}${a.successPath}`,
      cancelUrl: `${a.base}${a.cancelPath}`,
      metadata: { ref, asset },
    });
    const url = intent.payment_link ? `${a.successPath}` : `${a.successPath}&practice=1`;
    await db()`update payments set link_url = ${url} where ref = ${ref}`;
    const selectedWallet =
      intent.wallets.find((w) => w.network === targetNet) ??
      intent.wallets.find((w) => w.network === "stellar_usdc");
    const platformFeeUsdc = a.amountUsdt ? feeUsdt(a.amountUsdt) : undefined;
    const netCreatorUsdc =
      a.amountUsdt && platformFeeUsdc
        ? fromMicro(toMicro(a.amountUsdt) - toMicro(platformFeeUsdc))
        : undefined;
    return {
      ref,
      url,
      wallet: a.amountUsdt
        ? walletPay(selectedWallet?.address, a.amountUsdt, intent.memo, asset, {
            platformFeeUsdc,
            netCreatorUsdc,
            itemLabel: a.itemLabel,
          })
        : null,
    };
  } catch (e) {
    await db()`update payments set status = 'failed', failure_reason = ${`Stellar: ${e instanceof Error ? e.message : String(e)}`.slice(0, 500)} where ref = ${ref}`;
    throw new CheckoutBusy("Checkout is busy, try again.");
  }
}

export async function paymentStatus(ref: string): Promise<{ status: string; amountNgn: number; creatorUsername: string | null } | null> {
  await expireIfStale(ref);
  const [r] = await db()`
    select p.status, p.amount_ngn, c.username from payments p left join creators c on c.user_id = p.creator_id where p.ref = ${ref}`;
  return r ? { status: r.status, amountNgn: Number(r.amount_ngn), creatorUsername: r.username ?? null } : null;
}

export async function paymentDetails(ref: string): Promise<{ status: string; amountNgn: number; creatorUsername: string | null; network?: string | null; memo: string } | null> {
  await expireIfStale(ref);
  const [r] = await db()`
    select p.status, p.amount_ngn, p.network, c.username from payments p left join creators c on c.user_id = p.creator_id where p.ref = ${ref}`;
  return r ? { status: r.status, amountNgn: Number(r.amount_ngn), creatorUsername: r.username ?? null, network: r.network ?? null, memo: ref } : null;
}
