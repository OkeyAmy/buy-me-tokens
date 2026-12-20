import type { JSONValue } from "postgres";

import { db } from "./db";
import { creditGroup } from "./groups";
import { addEntry } from "./ledger";
import { feeUsdt, toMicro } from "./money";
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
  return db().begin(async (tx): Promise<Outcome> => {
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
    }
    return { handled: true };
  });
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
