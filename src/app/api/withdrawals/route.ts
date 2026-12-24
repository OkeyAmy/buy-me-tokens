import { NextResponse } from "next/server";

import { rejectCrossSite } from "@/lib/http";
import { requireUser, Unauthorized } from "@/lib/session";
import { initiateSep24Withdrawal, StellarConfigError, type Sep24InteractiveSession } from "@/lib/stellar";
import { quoteWithdrawal, STUCK, requestWithdrawal, WithdrawalError, type Method } from "@/lib/withdrawals";

function oops(e: unknown) {
  if (e instanceof Unauthorized) return NextResponse.json({ error: e.message }, { status: 401 });
  if (e instanceof WithdrawalError) return NextResponse.json({ error: e.message }, { status: 400 });
  throw e;
}

/** Fee preview: ?method=stellar|ngn_bank&amount=4.5 */
export async function GET(req: Request) {
  try {
    const user = await requireUser();
    const u = new URL(req.url).searchParams;
    return NextResponse.json({ ok: true, quote: await quoteWithdrawal(user.id, u.get("method") as Method, u.get("amount") ?? "") });
  } catch (e) { return oops(e); }
}

export async function POST(req: Request) {
  const blocked = rejectCrossSite(req);
  if (blocked) return blocked;
  try {
    const user = await requireUser();
    const b = await req.json().catch(() => null);
    if (!b || typeof b !== "object") return NextResponse.json({ error: "Send the withdrawal details." }, { status: 400 });
    const w = await requestWithdrawal(user.id, { method: b.method, amountUsdt: b.amount, code: String(b.code ?? "") });
    let sep24: Sep24InteractiveSession | null = null;
    if (w.method === "ngn_bank") {
      try {
        sep24 = await initiateSep24Withdrawal({
          withdrawalId: w.id,
          amount: w.amount_usdt,
          anchorDomain: typeof b.anchorDomain === "string" ? b.anchorDomain : undefined,
        });
      } catch (err) {
        if (!(err instanceof StellarConfigError)) throw err;
      }
    }
    return NextResponse.json({
      ok: true,
      withdrawal: { id: w.id, status: w.status, stuck: (w as unknown as { admin_note?: string }).admin_note === STUCK },
      ...(sep24 ? { sep24 } : {}),
    });
  } catch (e) { return oops(e); }
}
