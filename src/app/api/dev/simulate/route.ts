import { NextResponse } from "next/server";

import { db } from "@/lib/db";
import { handleStellarEvent } from "@/lib/payments";
import { practiceEnabled } from "@/lib/stellar";

/** Practice mode only: simulates a confirmed Stellar USDC payment. */
export async function POST(req: Request) {
  if (!practiceEnabled()) return new NextResponse(null, { status: 404 });
  const b = await req.json().catch(() => null);
  if (!b || typeof b.ref !== "string") return NextResponse.json({ error: "Send a ref." }, { status: 400 });
  const [p] = await db()`select amount_usdt from payments where ref = ${b.ref}`;
  if (!p) return NextResponse.json({ error: "Unknown payment." }, { status: 404 });
  await handleStellarEvent({
    event_id: `sim_${b.ref}_${Date.now()}`,
    event_type: "stellar_payment_confirmed",
    meta_data: { payment_reference: b.ref, amount_received: String(p.amount_usdt), network: "stellar_usdc" },
  });
  return NextResponse.json({ ok: true });
}
