import { NextResponse } from "next/server";

import { db } from "@/lib/db";
import { handleStellarEvent } from "@/lib/payments";
import { verifyStellarTx } from "@/lib/stellar";

/** Verifies a supporter's Stellar transaction hash on Horizon and settles the payment if confirmed. */
export async function POST(req: Request) {
  const b = await req.json().catch(() => null);
  if (!b || typeof b.ref !== "string" || typeof b.txHash !== "string") {
    return NextResponse.json({ error: "Send ref and txHash." }, { status: 400 });
  }
  const ref = b.ref.trim();
  const txHash = b.txHash.trim();
  if (!/^[a-fA-F0-9]{64}$/.test(txHash)) {
    return NextResponse.json({ error: "Invalid Stellar transaction hash." }, { status: 400 });
  }
  const [p] = await db()`select amount_usdt, status from payments where ref = ${ref}`;
  if (!p) return NextResponse.json({ error: "Unknown payment." }, { status: 404 });
  if (p.status === "successful") return NextResponse.json({ ok: true, confirmed: true });

  const res = await verifyStellarTx(txHash, ref);
  if (!res.confirmed) {
    return NextResponse.json({ ok: false, confirmed: false, message: res.message }, { status: 202 });
  }

  await handleStellarEvent({
    event_id: `horizon_${txHash}`,
    event_type: "stellar_payment_confirmed",
    meta_data: {
      payment_reference: ref,
      amount_received: String(p.amount_usdt),
      tx_hash: txHash,
      network: "stellar_usdc",
    },
  });
  return NextResponse.json({ ok: true, confirmed: true });
}
