import { randomUUID } from "node:crypto";

import type { Sql, TransactionSql } from "postgres";

import { consumeCode } from "./codes";
import { db } from "./db";
import { sendMail } from "./email";
import { addEntry, balance } from "./ledger";
import { fromMicro, toMicro } from "./money";
import { hit } from "./ratelimit";
import { getRate, RateUnavailable } from "./rates";
import {
  isValidStellarAddress,
  sendStellarPayment,
  StellarConfigError,
  StellarFailure,
  stellarNetworkFee,
  stellarTxStatus,
  type StellarNetwork,
} from "./stellar";
import type { StellarEvent } from "./webhookCrypto";

type Q = Sql | TransactionSql;

/** Messages of this class are shown to the user as-is; anything else is a real failure. */
export class WithdrawalError extends Error {}
const fail = (m: string): never => {
  throw new WithdrawalError(m);
};

export type Method = "stellar" | "ngn_bank";
export type Destination =
  | { kind: "stellar"; network: StellarNetwork; address: string }
  | { kind: "bank"; bankName: string; accountNumber: string; accountName: string };

export interface Withdrawal {
  id: string;
  creator_id: string;
  method: Method;
  amount_usdt: string;
  fee_usdt: string;
  amount_ngn: string | null;
  destination: Record<string, unknown>;
  status: "awaiting_review" | "processing" | "paid" | "rejected" | "failed";
  stellar_tx_hash: string | null;
  created_at: Date;
  updated_at: Date;
}

const num = (v: string | undefined, d: number) =>
  Number.isFinite(Number(v)) && v !== undefined && v !== "" ? Number(v) : d;
const dailyCapMicro = () => toMicro(String(num(process.env.DAILY_WITHDRAW_USD, 500)));

export async function setDestination(userId: string, d: Destination): Promise<void> {
  if (d.kind === "stellar") {
    const address = String(d.address ?? "").trim();
    const validNet = d.network === "stellar_usdc" || d.network === "stellar_xlm";
    if (!validNet || !isValidStellarAddress(address)) {
      fail("Enter a valid Stellar G... public address.");
    }
    const before = await getDestinations(userId);
    await db()`update creators set payout_address = ${address}, payout_network = ${d.network} where user_id = ${userId}`;
    if (before.stellar?.address !== address || before.stellar?.network !== d.network) {
      await tellOwner(userId, maskStellar({ network: d.network, address }));
    }
    return;
  }
  const bankName = String(d.bankName ?? "").trim();
  const accountName = String(d.accountName ?? "").trim();
  const accountNumber = String(d.accountNumber ?? "").trim();
  if (!/^\d{10}$/.test(accountNumber)) fail("Account number must be exactly 10 digits.");
  if (bankName.length < 2 || bankName.length > 80) fail("Bank name must be 2–80 characters.");
  if (accountName.length < 2 || accountName.length > 80) fail("Account name must be 2–80 characters.");
  const before = await getDestinations(userId);
  await db()`update creators set bank = ${db().json({ bankName, accountNumber, accountName })} where user_id = ${userId}`;
  if (before.bank?.accountNumber !== accountNumber || before.bank?.bankName !== bankName) {
    await tellOwner(userId, maskBank({ bankName, accountNumber }));
  }
}

const maskStellar = (u: { network: string; address: string }) =>
  `${u.network === "stellar_xlm" ? "Stellar XLM" : "Stellar USDC"} ${u.address.slice(0, 6)}…${u.address.slice(-4)}`;
const maskBank = (b: { bankName: string; accountNumber: string }) =>
  `${b.bankName} ••${b.accountNumber.slice(-4)}`;

async function tellOwner(userId: string, masked: string) {
  try {
    const [u] = await db()`select email from users where id = ${userId}`;
    if (u) {
      await sendMail(
        u.email,
        "Your payout destination was changed",
        `Your payout destination was changed to ${masked}. If this wasn't you, contact support.`,
      );
    }
  } catch {
    /* an email failure must not break the save */
  }
}

/** Masked destination(s) for the withdrawal-code email: the chosen method's, or every one that is set. */
export async function maskedDestinations(userId: string, method?: string): Promise<string> {
  const d = await getDestinations(userId);
  const parts = [
    method !== "ngn_bank" && d.stellar ? maskStellar(d.stellar) : "",
    method !== "stellar" && d.bank ? maskBank(d.bank) : "",
  ].filter(Boolean);
  return parts.join(" and ") || "no destination";
}

export async function getDestinations(userId: string) {
  const [c] = await db()`select payout_address, payout_network, bank from creators where user_id = ${userId}`;
  return {
    stellar: c?.payout_address
      ? { network: (c.payout_network as StellarNetwork) ?? "stellar_usdc", address: c.payout_address as string }
      : null,
    bank: (c?.bank ?? null) as { bankName: string; accountNumber: string; accountName: string } | null,
  };
}

export async function listWithdrawals(userId: string): Promise<Withdrawal[]> {
  return (await db()`select * from withdrawals where creator_id = ${userId} order by created_at desc limit 100`) as unknown as Withdrawal[];
}

/** Parses a positive decimal string with at most 6 places into micro-units. */
function parseAmount(s: unknown): bigint {
  const t = typeof s === "string" ? s.trim() : "";
  if (!/^\d+(\.\d{1,6})?$/.test(t) || toMicro(t) <= 0n) fail("Enter a valid amount (up to 6 decimal places).");
  return toMicro(t);
}

async function feeMicro(method: Method, network?: StellarNetwork): Promise<{ fee: bigint; rate4?: bigint }> {
  if (method === "stellar") {
    if (!network) fail("Add a payout destination first.");
    return { fee: BigInt(Math.round((await stellarNetworkFee(network!)) * 1e6)) };
  }
  try {
    const rate4 = BigInt(Math.round((await getRate()).ngnPerUsd * 10_000));
    const ngn = BigInt(Math.round(num(process.env.NGN_PAYOUT_FEE, 50)));
    return { fee: (ngn * 1_000_000n * 10_000n + rate4 - 1n) / rate4, rate4 };
  } catch (e) {
    if (e instanceof RateUnavailable) fail("Prices are updating, try again in a minute.");
    throw e;
  }
}

async function quoteFor(userId: string, method: Method, amount: bigint) {
  if (method !== "stellar" && method !== "ngn_bank") fail("Pick where to withdraw to.");
  const d = await getDestinations(userId);
  if (method === "stellar" ? !d.stellar : !d.bank) fail("Add a payout destination first.");
  const { fee, rate4 } = await feeMicro(method, d.stellar?.network);
  const receives = amount - fee;
  if (receives <= 0n) fail("Amount is too small to cover the fee.");
  return { fee, receives, rate4, dest: d };
}

export async function quoteWithdrawal(userId: string, method: Method, amountUsdt: string) {
  const { fee, receives, rate4 } = await quoteFor(userId, method, parseAmount(amountUsdt));
  return {
    feeUsdt: fromMicro(fee),
    receives: fromMicro(receives),
    ...(rate4 ? { receivesNgn: Number((receives * rate4) / 10_000n / 1_000_000n) } : {}),
  };
}

export async function requestWithdrawal(
  userId: string,
  i: { method: Method; amountUsdt: string; code: string },
): Promise<Withdrawal> {
  const amount = parseAmount(i.amountUsdt);
  const q = await quoteFor(userId, i.method, amount);
  if (!(await hit(`wcode:${userId}`, 5, 900))) fail("Too many attempts. Try again in 15 minutes.");

  const w = await db().begin(async (tx): Promise<Withdrawal & { review: boolean }> => {
    // First statement: a refused withdrawal rolls the code back, so it is not burned.
    if (!(await consumeCode(userId, "withdrawal", String(i.code ?? ""), tx))) fail("That code is wrong or expired.");
    // The row lock serialises concurrent requests for one creator: the second sees the first's hold.
    const [c] = await tx`select payout_address, payout_network, bank from creators where user_id = ${userId} for update`;
    if (!c) fail("Add a payout destination first.");
    const destination =
      i.method === "stellar"
        ? c.payout_address
          ? { kind: "stellar", network: c.payout_network, address: c.payout_address }
          : null
        : c.bank
          ? { kind: "bank", ...c.bank }
          : null;
    if (!destination) fail("Add a payout destination first.");
    if (i.method === "stellar" && c.payout_network !== q.dest.stellar?.network) {
      fail("Your payout destination changed. Check the amount and try again.");
    }

    if (toMicro(await balance(userId, tx)) < amount) fail("Insufficient balance.");
    const [{ used }] = await tx`
      select coalesce(sum(amount_usdt), 0)::numeric(20,6)::text as used from withdrawals
      where creator_id = ${userId} and status not in ('rejected','failed')
        and created_at >= (now() at time zone 'utc')::date::timestamp at time zone 'utc'`;
    if (toMicro(used) + amount > dailyCapMicro()) fail("Daily limit reached. Try again tomorrow.");

    const [u] = await tx`select created_at > now() - interval '24 hours' as fresh from users where id = ${userId}`;
    const review = i.method === "ngn_bank" || u.fresh;
    const amountNgn = q.rate4 ? Number((q.receives * q.rate4) / 10_000n / 1_000_000n) : null;
    const [row] = await tx`
      insert into withdrawals (creator_id, method, amount_usdt, fee_usdt, amount_ngn, destination, status)
      values (${userId}, ${i.method}, ${fromMicro(amount)}, ${fromMicro(q.fee)}, ${amountNgn}, ${tx.json(destination as never)},
              'awaiting_review')
      returning *`;
    await addEntry(tx, { creatorId: userId, kind: "hold", amountUsdt: `-${fromMicro(amount)}`, ref: `hold:${row.id}` });
    return { ...(row as unknown as Withdrawal), review } as Withdrawal & { review: boolean };
  });

  const { review, ...out } = w;
  if (!review) {
    await dispatchStellar(w.id);
    return (await db()`select * from withdrawals where id = ${w.id}`)[0] as unknown as Withdrawal;
  }
  return out;
}

export async function notifyAdmins(subject: string, text: string) {
  for (const to of (process.env.ADMIN_EMAILS ?? "").split(",").map((s) => s.trim()).filter(Boolean)) {
    try {
      await sendMail(to, subject, text);
    } catch {
      /* never break the flow over an email */
    }
  }
}

/** Moves a `processing` withdrawal to paid (marker entry) or failed (hold released). No-op from any other state. */
export async function settle(tx: Q, id: string, to: "paid" | "failed"): Promise<boolean> {
  const [w] = await tx`update withdrawals set status = ${to}, updated_at = now() where id = ${id} and status = 'processing' returning creator_id, amount_usdt`;
  if (!w) return false;
  if (to === "paid") await addEntry(tx, { creatorId: w.creator_id, kind: "payout", amountUsdt: "0", ref: `payout:${id}` });
  else await addEntry(tx, { creatorId: w.creator_id, kind: "release", amountUsdt: String(w.amount_usdt), ref: `release:${id}` });
  return true;
}

/** Sends a reviewed (or old-enough) Stellar withdrawal. Only moves awaiting_review -> processing, once. */
export async function dispatchStellar(id: string): Promise<boolean> {
  const [w] = await db()`update withdrawals set status = 'processing', updated_at = now()
    where id = ${id} and status = 'awaiting_review' and method = 'stellar' returning *`;
  if (!w) return false;
  const dest = w.destination as { network: StellarNetwork; address: string };
  let txHash: string;
  try {
    txHash = await sendStellarPayment({
      token: dest.network === "stellar_xlm" ? "XLM" : "USDC",
      network: dest.network,
      to: dest.address,
      amount: fromMicro(toMicro(w.amount_usdt) - toMicro(w.fee_usdt)),
      memo: `SMS-${id.slice(0, 8)}`,
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (e instanceof StellarFailure || e instanceof StellarConfigError) {
      await db().begin((tx) => settle(tx, id, "failed"));
      await notifyAdmins(
        "Withdrawal send failed",
        `Withdrawal ${id} was not sent on Stellar and was returned to the creator's balance.\n${msg}`,
      );
    } else {
      await flagStuck(
        id,
        `Withdrawal ${id} may or may not have been submitted to Stellar (${msg}). The hold is kept; reconcile on Horizon by hand.`,
      );
    }
    return true;
  }
  try {
    await db()`update withdrawals set stellar_tx_hash = ${txHash} where id = ${id}`;
  } catch {
    await flagStuck(
      id,
      `Withdrawal ${id} was submitted to Stellar (tx ${txHash}) but saving stellar_tx_hash failed. The hold is kept; update stellar_tx_hash by hand.`,
    );
  }
  return true;
}

export const STUCK = "stuck alerted";
/** Emails admins once per withdrawal (admin_note marks it) about a send that needs manual reconciliation. */
async function flagStuck(id: string, text: string) {
  try {
    await db()`update withdrawals set admin_note = ${STUCK} where id = ${id}`;
  } catch {
    /* still alert */
  }
  await notifyAdmins("Withdrawal needs reconciliation", text);
}

/** Undo a refund: payment back to successful, creator re-credited (fresh-attempt refs). False if it was not `refunded`. */
export async function restoreRefund(tx: Q, ref: string): Promise<boolean> {
  const [u] = await tx`update payments set status = 'successful', refund_reference = null
    where ref = ${ref} and status = 'refunded' returning creator_id, received_usdt::text as received`;
  if (!u) return false;
  const [f] = await tx`select (-amount_usdt)::text as v from ledger_entries where ref = ${`fee:${ref}`}`;
  const id = randomUUID();
  if (
    !(await addEntry(tx, { creatorId: u.creator_id, kind: "credit", amountUsdt: u.received, ref: `recredit:${ref}:${id}` })) ||
    !(await addEntry(tx, { creatorId: u.creator_id, kind: "fee", amountUsdt: `-${f?.v ?? "0"}`, ref: `refee:${ref}:${id}` }))
  ) {
    throw new Error("duplicate restore ledger ref");
  }
  return true;
}

/** Stellar `stellar_payout_confirmed` -> paid, `stellar_payout_failed` -> failed. Runs inside the webhook's open transaction. */
export async function settleSendEvent(
  event: StellarEvent,
  tx: TransactionSql,
): Promise<{ handled: true } | { handled: false; reason: "not_ours" | "unknown_event" }> {
  const sent = event.event_type === "stellar_payout_confirmed";
  if (!sent && event.event_type !== "stellar_payout_failed") return { handled: false, reason: "unknown_event" };
  const txHash = event.meta_data?.tx_hash ?? event.meta_data?.reference ?? event.meta_data?.refid;
  if (typeof txHash !== "string" && typeof txHash !== "number") return { handled: false, reason: "not_ours" };
  const [w] = await tx`select id from withdrawals where stellar_tx_hash = ${String(txHash)} for update`;
  if (!w) {
    // Maybe a supporter refund send (payments.refund_reference).
    const [p] = await tx`select ref, refund_address from payments where refund_reference = ${String(txHash)} for update`;
    if (!p) return { handled: false, reason: "not_ours" };
    if (!sent && (await restoreRefund(tx, p.ref))) {
      await notifyAdmins(
        "Refund bounced",
        `Stellar refund to ${p.refund_address} failed; payment ${p.ref} restored and the creator re-credited.`,
      );
    }
    return { handled: true };
  }
  if (!(await settle(tx, w.id, sent ? "paid" : "failed")) && !sent) {
    await notifyAdmins(
      "Withdrawal failure arrived after settlement",
      `Stellar reported failure (tx ${String(txHash)}) for withdrawal ${w.id}, which is no longer processing. The balance was not changed; reconcile by hand.`,
    );
  }
  return { handled: true };
}

/** Backstop for missed webhooks: checks Horizon for sends that have been processing for over 2 minutes. */
export async function pollProcessing(): Promise<number> {
  const stuck = await db()`update withdrawals set admin_note = ${STUCK}
    where status = 'processing' and stellar_tx_hash is null and updated_at < now() - interval '10 minutes'
      and admin_note is distinct from ${STUCK} returning id`;
  for (const r of stuck) {
    await notifyAdmins(
      "Withdrawal needs reconciliation",
      `Withdrawal ${r.id} has been processing for over 10 minutes with no Stellar tx hash. Reconcile it by hand.`,
    );
  }
  const rows = await db()`select id, stellar_tx_hash from withdrawals
    where status = 'processing' and stellar_tx_hash is not null and updated_at < now() - interval '2 minutes'`;
  let n = 0;
  for (const r of rows) {
    let st: Awaited<ReturnType<typeof stellarTxStatus>>;
    try {
      st = await stellarTxStatus(r.stellar_tx_hash);
    } catch {
      continue;
    }
    if (st === "queued") continue;
    if (await db().begin((tx) => settle(tx, r.id, st === "completed" ? "paid" : "failed"))) n++;
  }
  return n;
}
