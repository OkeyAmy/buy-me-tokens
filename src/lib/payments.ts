import type { JSONValue } from "postgres";

import { db } from "./db";
import { creditGroup } from "./groups";
import { addEntry } from "./ledger";
import { feeUsdt, toMicro } from "./money";
import { recordTipOnChain, type RecordTipOptions } from "./stellar/soroban";
import { notifyAdmins, settleSendEvent } from "./withdrawals";
import type { StellarEvent } from "./webhookCrypto";

export type Outcome =
  | { handled: true }
  | { handled: false; reason: "duplicate" | "not_ours" | "bad_amount" | "unknown_event" };

/** Pending Stellar payment intents older than this are marked expired. */
const EXPIRY_MIN = 60;

/** A positive decimal with at most 7 places (Stellar stroop precision, stored at 6dp micro), else null. */
function positiveUsdc(v: unknown): string | null {
  const s = typeof v === "number" ? String(v) : typeof v === "string" ? v.trim() : "";
  if (!/^\d+(\.\d{1,7})?$/.test(s)) return null;
  const trimmed = s.includes(".") ? `${s.split(".")[0]}.${s.split(".")[1].slice(0, 6)}` : s;
  return toMicro(trimmed) > 0n ? trimmed : null;
}

/** Event record and money movement share one transaction: any failure rolls both back, so a retry is never "duplicate". */
export async function handleStellarEvent(event: StellarEvent): Promise<Outcome> {
  if (typeof event.event_id !== "string" || !event.event_id) return { handled: false, reason: "unknown_event" };
  const type = event.event_type;
  let syncTarget: { ref: string; rawAmount: string; supporterAddress: string | null } | null = null;
  const outcome = await db().begin(async (tx): Promise<Outcome> => {
    const rec = await tx`
      insert into webhook_events (event_id, event_type, payload) values (${event.event_id}, ${type}, ${tx.json(event as unknown as JSONValue)})
      on conflict (event_id) do nothing returning event_id`;
    if (!rec.length) return { handled: false, reason: "duplicate" };

    if (type === "stellar_payout_confirmed" || type === "stellar_payout_failed") {
      return settleSendEvent(event, tx);
    }
    const done = type === "stellar_payment_confirmed" || type === "stellar_payment_overpaid";
    if (!done && type !== "stellar_payment_failed") return { handled: false, reason: "unknown_event" };

    const ref = event.meta_data?.payment_reference;
    if (typeof ref !== "string") return { handled: false, reason: "not_ours" };
    const [p] = await tx`select * from payments where ref = ${ref} for update`;
    if (!p) return { handled: false, reason: "not_ours" };

    if (!done) {
      await tx`update payments set status = 'failed', failure_reason = 'underpaid or failed' where ref = ${ref} and status = 'pending'`;
      return { handled: true };
    }
    // Late Stellar payment on an expired intent must still reach the creator.
    if (p.status !== "pending" && p.status !== "expired") {
      await notifyAdmins(
        "Late or extra Stellar payment",
        `Payment ${ref} is already ${p.status} but Stellar reported ${type} with amount_received ${String(event.meta_data.amount_received)}. No ledger change was made; reconcile by hand.`,
      );
      return { handled: true };
    }
    const received = positiveUsdc(event.meta_data.amount_received);
    if (!received) return { handled: false, reason: "bad_amount" };

    await tx`update payments set status = 'successful', completed_at = now(), received_usdt = ${received}, network = coalesce(${typeof event.meta_data.network === "string" ? event.meta_data.network : "stellar_usdc"}, network) where ref = ${ref}`;
    if (p.kind === "group") await creditGroup(tx, p);
    else {
      await addEntry(tx, { creatorId: p.creator_id, kind: "credit", amountUsdt: received, ref: `pay:${ref}` });
      await addEntry(tx, { creatorId: p.creator_id, kind: "fee", amountUsdt: `-${feeUsdt(received)}`, ref: `fee:${ref}` });
      const rawAmt = String(event.meta_data.amount_received ?? "").trim();
      const sender = typeof event.meta_data.sender === "string" ? event.meta_data.sender : null;
      syncTarget = { ref, rawAmount: /^\d+(\.\d{1,7})?$/.test(rawAmt) ? rawAmt : received, supporterAddress: sender };
    }
    return { handled: true };
  });
  if (syncTarget) {
    const target: { ref: string; rawAmount: string; supporterAddress: string | null } = syncTarget;
    try { await syncPaymentTipOnChain(target.ref, target); } catch { /* retryable via syncPendingTipsOnChain */ }
  }
  return outcome;
}

export async function expireIfStale(ref: string): Promise<void> {
  await db()`update payments set status = 'expired'
    where ref = ${ref} and status = 'pending' and created_at < now() - make_interval(mins => ${EXPIRY_MIN})`;
}

export async function expireStale(): Promise<number> {
  const r = await db()`update payments set status = 'expired'
    where status = 'pending' and created_at < now() - make_interval(mins => ${EXPIRY_MIN}) returning ref`;
  return r.length;
}


export async function syncPaymentTipOnChain(
  ref: string,
  opts: RecordTipOptions & { rawAmount?: string | null; supporterAddress?: string | null } = {},
): Promise<{ synced: boolean; txHash: string | null }> {
  const [row] = await db()`
    select p.ref, p.status, p.creator_id, p.goal_id::text as goal_id, p.quantity,
           p.received_usdt::text as received_usdt, p.network, p.soroban_tx_hash,
           c.username::text as username, c.treat_id
    from payments p
    left join creators c on c.user_id = p.creator_id
    where p.ref = ${ref}`;
  if (!row || row.status !== "successful" || !row.creator_id || !row.username) {
    return { synced: false, txHash: null };
  }
  if (typeof row.soroban_tx_hash === "string" && row.soroban_tx_hash) {
    return { synced: true, txHash: row.soroban_tx_hash };
  }
  const amount = opts.rawAmount && /^\d+(\.\d{1,7})?$/.test(opts.rawAmount) ? opts.rawAmount : row.received_usdt;
  if (!amount) return { synced: false, txHash: null };

  const res = await recordTipOnChain(
    {
      tipId: row.ref,
      creatorHandle: row.username,
      supporterAddress: opts.supporterAddress,
      treatKind: row.treat_id,
      quantity: Number(row.quantity ?? 1),
      amount,
      assetSymbol: row.network === "stellar_xlm" ? "XLM" : "USDC",
      goalId: row.goal_id ?? null,
    },
    opts,
  );
  if (res.synced && res.txHash) {
    await db()`update payments set soroban_tx_hash = ${res.txHash} where ref = ${ref} and soroban_tx_hash is null`;
    return { synced: true, txHash: res.txHash };
  }
  return { synced: false, txHash: null };
}

export async function syncPendingTipsOnChain(limit = 25, opts: RecordTipOptions = {}): Promise<number> {
  const rows = await db()`
    select ref from payments
    where status = 'successful' and creator_id is not null and soroban_tx_hash is null
    order by completed_at asc nulls last, created_at asc
    limit ${Math.max(1, Math.min(100, limit))}`;
  let syncedCount = 0;
  for (const r of rows) {
    const out = await syncPaymentTipOnChain(String(r.ref), opts);
    if (out.synced) syncedCount++;
  }
  return syncedCount;
}
