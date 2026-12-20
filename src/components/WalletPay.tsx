"use client";

import { Check, Copy, ExternalLink, Loader2, Wallet } from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import { useState } from "react";

import type { WalletPay as Pay } from "@/lib/walletPay";

import { buttonClass } from "./ui/Button";

/** Stellar-native checkout panel: SEP-0007 deep link, QR code, address + memo copy, Horizon tx verifier, and practice simulator. */
export function WalletPay({
  pay,
  thanksUrl,
  payRef,
}: {
  pay: Pay;
  thanksUrl: string;
  payRef: string;
}) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [copied, setCopied] = useState<"addr" | "memo" | null>(null);
  const [txHash, setTxHash] = useState("");

  const displayAmount = pay.displayAmount || pay.amountUsdc;

  async function copy(val: string, kind: "addr" | "memo") {
    try {
      await navigator.clipboard.writeText(val);
      setCopied(kind);
      setTimeout(() => setCopied(null), 1500);
    } catch {
      /* ignore clipboard failures */
    }
  }

  async function simulate() {
    setBusy(true);
    setErr(null);
    const r = await fetch("/api/dev/simulate", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ref: payRef }),
    }).catch(() => null);
    if (!r?.ok) {
      setBusy(false);
      return setErr("Couldn't simulate the Stellar payment.");
    }
    window.location.assign(thanksUrl);
  }

  async function verifyHash(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    const r = await fetch("/api/stellar/verify", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ref: payRef, txHash: txHash.trim() }),
    }).catch(() => null);
    const j = await r?.json().catch(() => ({}));
    if (!r?.ok || !j?.confirmed) {
      setBusy(false);
      return setErr(j?.error ?? j?.message ?? "Transaction not confirmed on Stellar Horizon yet.");
    }
    window.location.assign(thanksUrl);
  }

  return (
    <div className="space-y-4 motion-safe:animate-dialog-in">
      <div className="rounded-xl border border-line bg-surface-2 px-4 py-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm text-muted">Send on {pay.networkName}</p>
          {pay.itemLabel && (
            <span className="rounded-full border border-line bg-surface px-2.5 py-0.5 text-[11px] font-semibold text-fg">
              {pay.itemLabel}
            </span>
          )}
        </div>
        <p className="data mt-0.5 text-2xl font-medium text-green">
          {displayAmount} {pay.asset}
        </p>
        <p className="mt-1 text-xs text-muted">
          7-decimal Stellar asset · ~5s finality · Include the exact memo below so your purchase credits automatically.
        </p>
        {pay.platformFee && pay.netCreator && (
          <div className="mt-2.5 space-y-1 border-t border-dashed border-line pt-2 text-[11px] text-muted">
            <div className="flex justify-between">
              <span>Platform fee</span>
              <span className="data">−{pay.platformFee} {pay.asset}</span>
            </div>
            <div className="flex justify-between">
              <span>Creator receives</span>
              <span className="data font-semibold text-fg">{pay.netCreator} {pay.asset}</span>
            </div>
          </div>
        )}
      </div>

      <div className="flex flex-col items-center gap-3 rounded-xl border border-line bg-surface p-4">
        <QRCodeSVG value={pay.payUri} size={156} includeMargin />
        <a href={pay.payUri} className={buttonClass("ghost", "w-full")}>
          <Wallet size={16} aria-hidden />
          Open in Stellar wallet (Freighter / Lobstr / xBull)
        </a>
      </div>

      <div className="space-y-2 text-xs">
        <div className="flex items-center justify-between gap-2 rounded-xl border border-line bg-surface-2 px-3 py-2">
          <div className="min-w-0">
            <div className="text-muted">Destination (Stellar G…)</div>
            <div className="data truncate font-medium">{pay.address}</div>
          </div>
          <button
            type="button"
            onClick={() => copy(pay.address, "addr")}
            className="shrink-0 rounded-lg border border-line bg-surface p-1.5"
            aria-label="Copy Stellar address"
          >
            {copied === "addr" ? <Check size={14} /> : <Copy size={14} />}
          </button>
        </div>
        <div className="flex items-center justify-between gap-2 rounded-xl border border-line bg-surface-2 px-3 py-2">
          <div className="min-w-0">
            <div className="text-muted">Required Memo (MEMO_TEXT)</div>
            <div className="data truncate font-semibold">{pay.memo}</div>
          </div>
          <button
            type="button"
            onClick={() => copy(pay.memo, "memo")}
            className="shrink-0 rounded-lg border border-line bg-surface p-1.5"
            aria-label="Copy payment memo"
          >
            {copied === "memo" ? <Check size={14} /> : <Copy size={14} />}
          </button>
        </div>
      </div>

      {pay.simulate ? (
        <button type="button" disabled={busy} onClick={simulate} className={buttonClass("primary", "w-full")}>
          {busy ? <Loader2 size={16} className="motion-safe:animate-spin" aria-hidden /> : <Wallet size={16} aria-hidden />}
          Simulate Stellar payment (Practice)
        </button>
      ) : (
        <form onSubmit={verifyHash} className="space-y-2">
          <input
            type="text"
            value={txHash}
            onChange={(e) => setTxHash(e.target.value)}
            placeholder="Paste 64-char Stellar tx hash to verify on Horizon"
            className="w-full rounded-xl border border-line bg-surface-2 px-3 py-2 text-xs"
            required
          />
          <button type="submit" disabled={busy || !txHash.trim()} className={buttonClass("primary", "w-full")}>
            {busy ? <Loader2 size={16} className="motion-safe:animate-spin" aria-hidden /> : null}
            Verify on Stellar Horizon
          </button>
        </form>
      )}

      {err && <p role="alert" className="text-sm text-danger">{err}</p>}

      <a
        href={pay.explorerUrl}
        target="_blank"
        rel="noreferrer"
        className="flex items-center justify-center gap-1 text-xs text-muted underline hover:text-fg"
      >
        View destination on Stellar Expert <ExternalLink size={12} aria-hidden />
      </a>
    </div>
  );
}
