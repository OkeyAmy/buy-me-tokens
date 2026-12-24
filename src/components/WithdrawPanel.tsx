"use client";

import { ExternalLink, RefreshCw } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Tabs } from "@/components/ui/Tabs";

type StellarDest = { network: "stellar_usdc" | "stellar_xlm"; address: string } | null;
type Bank = { bankName: string; accountNumber: string; accountName: string } | null;
type Quote = { feeUsdt: string; receives: string; receivesNgn?: number };
type Sep24Session = { id: string; url: string; anchorDomain: string; simulated: boolean };
const input = "w-full rounded-xl border border-line bg-surface-2 px-3 py-2";
const short = (u: NonNullable<StellarDest>) =>
  `${u.network === "stellar_xlm" ? "Stellar XLM" : "Stellar USDC"} ${u.address.slice(0, 6)}…${u.address.slice(-4)}`;
const masked = (b: NonNullable<Bank>) => `${b.bankName} ••${b.accountNumber.slice(-4)}`;

async function call(url: string, method: string, body?: unknown) {
  const r = await fetch(url, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error ?? "Something went wrong.");
  return j;
}

export function WithdrawPanel({ available, stellar, bank }: { available: string; stellar: StellarDest; bank: Bank }) {
  const router = useRouter();
  const [modal, setModal] = useState<"dest" | "withdraw" | null>(null);
  const [tab, setTab] = useState<"stellar" | "bank">(stellar || !bank ? "stellar" : "bank");
  const [net, setNet] = useState<"stellar_usdc" | "stellar_xlm">(stellar?.network ?? "stellar_usdc");
  const [addr, setAddr] = useState(stellar?.address ?? "");
  const [b, setB] = useState({ bankName: bank?.bankName ?? "", accountNumber: bank?.accountNumber ?? "", accountName: bank?.accountName ?? "" });
  const [method, setMethod] = useState<"stellar" | "ngn_bank">(stellar || !bank ? "stellar" : "ngn_bank");
  const [amount, setAmount] = useState("");
  const [quote, setQuote] = useState<Quote | null>(null);
  const [sent, setSent] = useState(false);
  const [code, setCode] = useState("");
  const [msg, setMsg] = useState("");
  const [notice, setNotice] = useState("");
  const [sep24Session, setSep24Session] = useState<Sep24Session | null>(null);
  const [busy, setBusy] = useState(false);

  const run = async (f: () => Promise<void>) => {
    setBusy(true); setMsg("");
    try { await f(); } catch (e) { setMsg((e as Error).message); } finally { setBusy(false); }
  };
  const close = () => { setModal(null); setMsg(""); setSent(false); setCode(""); setQuote(null); };
  const getQuote = async (): Promise<Quote> => (await call(`/api/withdrawals?method=${method}&amount=${encodeURIComponent(amount)}`, "GET")).quote;
  const dest = method === "stellar" ? stellar : bank;
  const destLine = method === "stellar" ? (stellar ? short(stellar) : "") : bank ? masked(bank) : "";

  return (
    <>
      {notice && <p role="status" className="mb-3 rounded-xl border border-line bg-surface-2 p-3 text-sm">{notice}</p>}
      {sep24Session && (
        <div role="region" aria-label="SEP-24 interactive anchor" className="mb-3 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-surface-2 p-3 text-sm">
          <div>
            <div className="font-medium">SEP-24 anchor session ready ({sep24Session.anchorDomain})</div>
            <div className="text-muted text-xs">Complete KYC / bank payout details in the anchor window{sep24Session.simulated ? " (practice mode)" : ""}.</div>
          </div>
          <a href={sep24Session.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 font-medium underline">
            Open anchor window <ExternalLink size={14} />
          </a>
        </div>
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        <Card>
          <div className="flex items-center justify-between text-sm text-muted">Available
            <button aria-label="Refresh balance" onClick={() => router.refresh()}><RefreshCw size={16} /></button>
          </div>
          <div className="data mt-1 text-3xl font-medium text-green">{Number(available).toFixed(2)} <span className="text-base font-medium">USDC</span></div>
          <Button className="mt-4" onClick={() => setModal("withdraw")}>Make a withdrawal</Button>
        </Card>
        <Card>
          <div className="text-sm text-muted">Where it goes</div>
          <div className="mt-1 space-y-1">
            <div className="data">{stellar ? short(stellar) : "No Stellar wallet yet"}</div>
            <div>{bank ? masked(bank) : "No SEP-24/31 anchor bank yet"}</div>
          </div>
          <Button variant="ghost" className="mt-4" onClick={() => setModal("dest")}>Change</Button>
        </Card>
      </div>

      {modal && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center bg-fg/25 backdrop-blur-sm p-4 motion-safe:animate-scrim-in" onClick={close}>
          <div className="w-full max-w-md space-y-4 rounded-[18px] border border-line bg-surface p-6 shadow-paper-lift motion-safe:animate-dialog-in" onClick={(e) => e.stopPropagation()}>
            {modal === "dest" ? (
              <>
                <h2 className="text-xl font-semibold">Payout destination</h2>
                <Tabs label="Destination type" value={tab} onChange={setTab} tabs={[{ id: "stellar", label: "Stellar wallet" }, { id: "bank", label: "Anchor bank (NGN)" }]} />
                {tab === "stellar" ? (
                  <>
                    <select aria-label="Stellar asset" className={input} value={net} onChange={(e) => setNet(e.target.value as "stellar_usdc" | "stellar_xlm")}>
                      <option value="stellar_usdc">USDC on Stellar (7 decimals)</option>
                      <option value="stellar_xlm">XLM on Stellar (native)</option>
                    </select>
                    <input aria-label="Stellar wallet address" className={input} placeholder="G... Stellar public address" value={addr} onChange={(e) => setAddr(e.target.value)} />
                  </>
                ) : (
                  <>
                    <input aria-label="Bank name" className={input} placeholder="Bank name (SEP-24 / SEP-31 anchor)" value={b.bankName} onChange={(e) => setB({ ...b, bankName: e.target.value })} />
                    <input aria-label="Account number" className={input} inputMode="numeric" maxLength={10} placeholder="10-digit account number" value={b.accountNumber} onChange={(e) => setB({ ...b, accountNumber: e.target.value.replace(/\D/g, "") })} />
                    <input aria-label="Account name" className={input} placeholder="Account name" value={b.accountName} onChange={(e) => setB({ ...b, accountName: e.target.value })} />
                  </>
                )}
                {msg && <p role="alert" className="text-sm text-danger">{msg}</p>}
                <div className="flex gap-2">
                  <Button disabled={busy} onClick={() => run(async () => {
                    await call("/api/withdrawals/destination", "PUT", tab === "stellar" ? { kind: "stellar", network: net, address: addr } : { kind: "bank", ...b });
                    close(); router.refresh();
                  })}>Save</Button>
                  <Button variant="ghost" onClick={close}>Cancel</Button>
                </div>
              </>
            ) : (
              <>
                <h2 className="text-xl font-semibold">Withdraw</h2>
                <label className="block text-sm">Withdraw to
                  <select className={`${input} mt-1`} value={method} onChange={(e) => { setMethod(e.target.value as "stellar" | "ngn_bank"); setQuote(null); }}>
                    <option value="stellar">Stellar wallet (USDC / XLM)</option>
                    <option value="ngn_bank">Anchor bank (NGN via SEP-24/31)</option>
                  </select>
                </label>
                <div className="flex justify-between text-sm"><span>Available</span><b className="data">{Number(available).toFixed(2)} USDC</b></div>
                <label className="block text-sm">Amount (USDC)
                  <div className="mt-1 flex gap-2">
                    <input className={input} inputMode="decimal" value={amount} onChange={(e) => { setAmount(e.target.value); setQuote(null); }}
                      onBlur={() => { if (amount && dest) getQuote().then(setQuote, (e: Error) => setMsg(e.message)); }} />
                    <Button variant="ghost" type="button" onClick={() => { setAmount(available); setQuote(null); }}>Use full balance</Button>
                  </div>
                </label>
                <p className="text-sm">{dest ? `To ${destLine}` : "Add a payout destination first."}</p>
                {quote && (
                  <div className="rounded-xl border border-line bg-surface-2 p-3 text-sm">
                    <div className="flex justify-between"><span>Fee</span><span className="data">{quote.feeUsdt} USDC</span></div>
                    <div className="flex justify-between font-semibold"><span>Your destination receives</span>
                      <span>{method === "ngn_bank" && quote.receivesNgn !== undefined ? `₦${quote.receivesNgn.toLocaleString("en-NG")}` : `${quote.receives} USDC`}</span></div>
                  </div>
                )}
                {sent && <input aria-label="6-digit code" className={input} inputMode="numeric" maxLength={6} placeholder="6-digit code from your email" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} />}
                {msg && <p role="alert" className="text-sm text-danger">{msg}</p>}
                <div className="flex gap-2">
                  {!sent ? (
                    <Button disabled={busy || !dest || !amount} onClick={() => run(async () => {
                      setQuote(await getQuote());
                      const r = await call("/api/withdrawals/code", "POST", { method });
                      if (r.devCode) setCode(r.devCode);
                      setSent(true);
                    })}>Send code</Button>
                  ) : (
                    <Button disabled={busy || code.length !== 6} onClick={() => run(async () => {
                      const j = await call("/api/withdrawals", "POST", { method, amount, code });
                      const w = j.withdrawal ?? {};
                      if (j.sep24?.url) {
                        setSep24Session(j.sep24);
                        if (typeof window !== "undefined" && typeof window.open === "function") {
                          window.open(j.sep24.url, "_blank", "noopener,noreferrer");
                        }
                      }
                      setNotice(w.status === "failed" ? "Payout failed: nothing was sent and the money is back in your balance."
                        : w.stuck ? "Submitted to Stellar, but the outcome is unclear. Admins have been told and will check Horizon."
                        : "");
                      close(); router.refresh();
                    })}>Withdraw</Button>
                  )}
                  <Button variant="ghost" onClick={close}>Cancel</Button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </>
  );
}
