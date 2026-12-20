"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

export function RefundForm({ pref }: { pref: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [address, setAddress] = useState("");
  const [network, setNetwork] = useState("stellar_usdc");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const label = network === "stellar_xlm" ? "Stellar XLM" : "Stellar USDC";
    if (!window.confirm(`This sends real ${label} to ${address}. It cannot be undone. Continue?`)) return;
    setBusy(true); setMsg("");
    const r = await fetch(`/api/admin/payments/${encodeURIComponent(pref)}/refund`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ address, network }),
    });
    const j = await r.json().catch(() => ({}));
    setBusy(false);
    if (!r.ok) return setMsg(j.error ?? "Something went wrong.");
    if (j.outcome === "unclear") setMsg("Refund sent — outcome unclear, check Stellar Expert / Horizon");
    else router.refresh();
  }

  if (!open) return <button className="rounded-full border border-line px-3 py-1 text-xs font-semibold" onClick={() => setOpen(true)}>Refund</button>;
  return (
    <form onSubmit={submit} className="space-y-1">
      <input required value={address} onChange={(e) => setAddress(e.target.value)} placeholder="Supporter G... Stellar address" className="w-full rounded-xl border border-line bg-surface-2 px-2 py-1 text-xs" />
      <select value={network} onChange={(e) => setNetwork(e.target.value)} className="rounded-xl border border-line bg-surface-2 px-2 py-1 text-xs">
        <option value="stellar_usdc">Stellar USDC</option>
        <option value="stellar_xlm">Stellar XLM</option>
      </select>
      <p className="text-xs text-muted">Stellar USDC/XLM will be sent to this address, minus the tiny network fee.</p>
      <button disabled={busy} className="rounded-full border border-line px-3 py-1 text-xs font-semibold disabled:opacity-50">Send refund</button>
      {msg && <p className="text-xs text-danger">{msg}</p>}
    </form>
  );
}
