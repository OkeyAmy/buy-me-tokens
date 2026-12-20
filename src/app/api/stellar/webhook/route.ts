import { NextResponse } from "next/server";

import { handleStellarEvent } from "@/lib/payments";
import { stellarWebhookSecret } from "@/lib/stellar";
import { decryptWebhook } from "@/lib/webhookCrypto";

export async function POST(req: Request) {
  const secret = stellarWebhookSecret();
  if (!secret) return new NextResponse(null, { status: 404 });
  const b = await req.json().catch(() => null);
  const iv = req.headers.get("x-stellar-iv");
  const event = b && typeof b.hash === "string" && iv ? decryptWebhook(b.hash, iv, secret) : null;
  if (!event) return NextResponse.json({ error: "Bad webhook body." }, { status: 400 });
  try {
    await handleStellarEvent(event);
  } catch (e) {
    console.error("stellar webhook failed", event.event_id, e instanceof Error ? e.message : e);
    return NextResponse.json({ error: "Try again." }, { status: 500 });
  }
  return NextResponse.json({ ok: true });
}
