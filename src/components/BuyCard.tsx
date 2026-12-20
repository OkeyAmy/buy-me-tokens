"use client";
import { useState } from "react";
import { ArrowLeft, Coins, Gift, Loader2, Sparkles } from "lucide-react";
import dynamic from "next/dynamic";

import { NAMED_ITEMS, previewTokenPurchase, type NamedItemId } from "@/lib/namedItems";
import type { StellarAssetCode } from "@/lib/stellar/config";
import type { WalletPay as Pay } from "@/lib/walletPay";

// Wallet libraries load only when a supporter reaches the pay step.
const WalletPay = dynamic(() => import("./WalletPay").then((m) => m.WalletPay), { ssr: false, loading: () => <p className="text-sm text-muted">Loading wallets…</p> });

export type BuyCardProps = { creatorName?: string; treatName: string; treatImage: string; unitPriceNgn: number; presets: number[]; mode: "preview" | "live"; username?: string; onSend?: (qty: number) => void };

const field = "w-full rounded-xl border border-line bg-surface px-3 py-2.5 text-sm text-fg placeholder:text-muted/70 outline-none transition-colors focus:border-accent focus:ring-2 focus:ring-accent/20";

function initialNamedItem(treatName: string): NamedItemId {
  const lower = treatName.trim().toLowerCase();
  if (lower.includes("meathouse") || lower.includes("platter") || lower.includes("rib") || lower.includes("grill")) return "meathouse";
  if (lower.includes("meat") || lower.includes("suya")) return "meat";
  if (lower.includes("token") || lower.includes("usdc") || lower.includes("xlm") || !lower) return "tokens";
  return "custom";
}

/** The supporter-facing named-item & Stellar token purchase box. Preview mode draws the same card, inert; live mode posts to /api/checkout. */
export function BuyCard({ creatorName, treatName, treatImage, unitPriceNgn, presets, mode, username, onSend }: BuyCardProps) {
  const defaultItemId = initialNamedItem(treatName);
  const [selectedItemId, setSelectedItemId] = useState<NamedItemId>(defaultItemId);
  const [qty, setQty] = useState(presets[0] ?? 1);
  const [custom, setCustom] = useState(false);
  const [amount, setAmount] = useState("");
  const [asset, setAsset] = useState<StellarAssetCode>("USDC");
  const [f, setF] = useState({ name: "", email: "", message: "", isPublic: true });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [pay, setPay] = useState<{ ref: string; url: string; wallet: Pay } | null>(null);

  const live = mode === "live";
  const selectedItem = NAMED_ITEMS.find((i) => i.id === selectedItemId) ?? NAMED_ITEMS[0];
  const activeName = selectedItemId === "custom" && defaultItemId === "custom" ? treatName : selectedItem.name;
  const activeImage = selectedItem.image ?? (selectedItemId === "custom" ? treatImage : null);
  const total = custom ? Math.floor(Number(amount) || 0) : unitPriceNgn * qty;
  const preview = previewTokenPurchase(total, asset);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const firstName = creatorName?.trim().split(/\s+/)[0];
  const itemLabelLower = activeName.toLowerCase();

  function selectItem(id: NamedItemId) {
    setSelectedItemId(id);
    if (id === "custom" && defaultItemId !== "custom") {
      setCustom(true);
    } else if (id !== "custom" && custom) {
      setCustom(false);
    }
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!live) return onSend?.(qty);
    setBusy(true); setErr("");
    try {
      const r = await fetch("/api/checkout", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({
          username,
          ...(custom ? { amountNgn: total } : { quantity: qty }),
          asset,
          itemLabel: `${activeName} (${selectedItem.subtitle})`,
          ...f,
        }),
      });
      const j = await r.json().catch(() => ({}));
      if (r.ok && j.url && j.wallet) { setPay(j); setBusy(false); return; }
      if (r.ok && j.url) { window.location.assign(j.url); return; }
      setErr(j.error ?? "Something went wrong. Please try again.");
    } catch { setErr("Couldn't reach the server. Please try again."); }
    setBusy(false);
  }

  if (pay) return (
    <section aria-label="Pay" className="rounded-[18px] border border-line bg-canvas p-4">
      <div className="mb-3 flex items-center justify-between gap-3">
        <h2 className="font-display text-lg font-bold tracking-tight">Complete Token Purchase on Stellar</h2>
        <button type="button" onClick={() => setPay(null)} className="inline-flex items-center gap-1 text-xs text-muted underline hover:text-fg"><ArrowLeft size={12} aria-hidden />Change order</button>
      </div>
      <WalletPay pay={pay.wallet} payRef={pay.ref} thanksUrl={`/@${username}/thanks?ref=${pay.ref}`} />
    </section>
  );

  return (
    <form onSubmit={submit} className="rounded-[18px] border border-line bg-[#FFFDF8] p-4 sm:p-5">
      <fieldset disabled={!live || busy} className="disabled:opacity-100">
        <div className="flex items-center gap-3">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {activeImage ? <img src={activeImage} alt="" className="h-14 w-14 shrink-0 rounded-2xl border border-line object-cover" /> : <span className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl bg-surface-2 text-accent"><Gift size={24} aria-hidden /></span>}
          <div className="min-w-0">
            <h2 className="font-display text-[19px] font-bold leading-tight tracking-[-0.025em]">Buy {firstName ?? "me"} {selectedItemId === "tokens" ? "Tokens" : activeName}</h2>
            <p className="mt-0.5 text-[11.5px] text-muted">₦{unitPriceNgn.toLocaleString("en-NG")} each · {selectedItem.subtitle}</p>
          </div>
        </div>

        {/* Named items picker */}
        <div className="mt-4">
          <span className="text-[10.5px] font-extrabold uppercase tracking-[0.12em] text-muted">Choose an item</span>
          <div className="mt-2 grid grid-cols-2 gap-1.5 sm:grid-cols-4" role="group" aria-label="Named items">
            {NAMED_ITEMS.map((item) => {
              const active = selectedItemId === item.id;
              const label = item.id === "custom" && defaultItemId === "custom" ? treatName : item.name;
              return (
                <button
                  key={item.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => selectItem(item.id)}
                  className={`flex flex-col items-start gap-1 rounded-xl border px-2.5 py-2 text-left transition-colors ${active ? "border-accent bg-accent/10 text-fg shadow-paper" : "border-line bg-surface text-muted hover:border-accent/50 hover:text-fg"}`}
                >
                  <div className="flex w-full items-center justify-between gap-1">
                    {item.image ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={item.image} alt="" className="h-6 w-6 rounded-lg object-cover" />
                    ) : (
                      <span className="flex h-6 w-6 items-center justify-center rounded-lg bg-surface-2 text-accent"><Sparkles size={13} aria-hidden /></span>
                    )}
                    {item.badge && (
                      <span className="rounded-full bg-accent/15 px-1.5 py-0.5 text-[8.5px] font-extrabold uppercase tracking-wider text-accent">{item.badge}</span>
                    )}
                  </div>
                  <span className="truncate text-[12px] font-bold leading-tight text-fg">{label}</span>
                  <span className="line-clamp-1 text-[9.5px] leading-tight text-muted">{item.subtitle}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Quantity & Stellar settlement token row */}
        <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
          <span className="text-[10.5px] font-extrabold uppercase tracking-[0.12em] text-muted">Quantity</span>
          <div className="flex overflow-hidden rounded-xl border border-line bg-surface" role="group" aria-label="Quantity">
            {presets.map((n) => (
              <button key={n} type="button" aria-pressed={!custom && n === qty} onClick={() => { setCustom(false); setQty(n); }}
                className={`border-r border-line px-3 py-1.5 text-[12.5px] font-bold transition-colors ${!custom && n === qty ? "bg-fg text-canvas" : "text-muted hover:text-fg"}`}>{n}x</button>
            ))}
            <button type="button" aria-pressed={custom} onClick={() => setCustom(true)}
              className={`px-3 py-1.5 text-[11px] font-bold transition-colors ${custom ? "bg-fg text-canvas" : "text-muted hover:text-fg"}`}>Custom</button>
          </div>
        </div>

        {custom && (
          <div className="mt-3">
            <input aria-label="Amount in naira" type="number" min={unitPriceNgn} step={1} inputMode="numeric" placeholder={`At least ₦${unitPriceNgn.toLocaleString("en-NG")}`} value={amount} onChange={(e) => setAmount(e.target.value)} className={field} />
            <p className="mt-1.5 text-[11px] text-muted">The full amount goes to {firstName ?? "the creator"}, minus the platform fee shown below.</p>
          </div>
        )}

        {/* Stellar settlement token toggle */}
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1 text-[10.5px] font-extrabold uppercase tracking-[0.12em] text-muted">
            <Coins size={12} aria-hidden /> Settle with
          </span>
          <div className="flex overflow-hidden rounded-xl border border-line bg-surface" role="group" aria-label="Stellar settlement token">
            {(["USDC", "XLM"] as const).map((code) => (
              <button
                key={code}
                type="button"
                aria-pressed={asset === code}
                onClick={() => setAsset(code)}
                className={`px-3.5 py-1.5 text-[12px] font-bold transition-colors first:border-r first:border-line ${asset === code ? "bg-fg text-canvas" : "text-muted hover:text-fg"}`}
              >
                {code === "USDC" ? "USDC (Stellar)" : "XLM (Native)"}
              </button>
            ))}
          </div>
        </div>

        {/* Live 7-decimal Stellar calculation & fee breakdown */}
        <div className="mt-3 rounded-xl border border-line bg-canvas px-3 py-2.5 text-[11.5px]">
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-muted">Live Stellar total</span>
            <span className="data font-bold text-green">{preview.gross7} {asset}</span>
          </div>
          <div className="mt-1.5 flex items-center justify-between gap-2 border-t border-dashed border-line pt-1.5 text-[10.5px] text-muted">
            <span>Platform fee ({preview.feePct}%)</span>
            <span className="data">−{preview.fee7} {asset}</span>
          </div>
          <div className="mt-1 flex items-center justify-between gap-2 text-[10.5px] text-muted">
            <span>Creator receives · ~0.00001 XLM net fee</span>
            <span className="data font-semibold text-fg">{preview.net7} {asset}</span>
          </div>
        </div>

        <div className="mt-4 grid gap-2">
          <input aria-label="Your name" placeholder="Your name (optional)" maxLength={50} value={f.name} onChange={set("name")} className={field} />
          <input aria-label="Your email" type="email" required placeholder="Email — for your receipt" value={f.email} onChange={set("email")} className={field} />
          <textarea aria-label="Message" placeholder={`Leave a note for ${firstName ?? "the creator"}`} maxLength={280} rows={2} value={f.message} onChange={set("message")} className={field} />
        </div>

        <label className="mt-3 flex items-start gap-2 text-[11.5px] leading-snug text-muted">
          <input type="checkbox" checked={f.isPublic} onChange={(e) => setF({ ...f, isPublic: e.target.checked })} className="mt-0.5 accent-accent" /> Show my note on the page
        </label>

        <button type="submit" className="mt-4 w-full rounded-xl bg-accent px-4 py-3 text-center font-extrabold text-on-accent shadow-[0_10px_24px_-14px_rgba(240,103,90,.9)] transition-[filter,transform] duration-150 hover:brightness-105 active:translate-y-px active:scale-[0.97] disabled:cursor-default">
          {busy ? <span className="inline-flex items-center justify-center gap-2"><Loader2 size={16} className="motion-safe:animate-spin" aria-hidden /> Opening Stellar checkout</span> : <>Buy {custom ? "custom" : `${qty}x`} {itemLabelLower} · <span key={`${total}-${asset}`} className="data inline-block motion-safe:animate-tick-up">{preview.gross7} {asset}</span></>}
        </button>
        <p className="mt-2 text-center text-[10.5px] text-muted">≈ ₦{total.toLocaleString("en-NG")} · SEP-0007 deep link, QR code, or Horizon verify</p>
        {err && <p role="alert" className="mt-2 text-sm text-danger">{err}</p>}
      </fieldset>
    </form>
  );
}
