"use client";

import { Heart } from "lucide-react";
import { useEffect, useState } from "react";

/** Example settlements, shown as a ledger: the hero's one moving part. Not real activity. */
const ROWS = [
  { img: "meat.svg", to: "ada_grill", treat: "Meat", qty: 3, ngn: 1500, usdt: "1.00", net: "Stellar USDC", tx: "4a8f…c21e" },
  { img: "meathouse.svg", to: "tobi.codes", treat: "Meathouse Stuff", qty: 2, ngn: 3000, usdt: "2.00", net: "Stellar USDC", tx: "9d2c…v7Lm" },
  { img: "tokens.svg", to: "kemi_draws", treat: "Tokens", qty: 5, ngn: 2500, usdt: "1.67", net: "Stellar XLM", tx: "1b77…9a04" },
  { img: "meat.svg", to: "lagos_lens", treat: "Meat", qty: 4, ngn: 6000, usdt: "4.00", net: "Stellar USDC", tx: "7f21…pQ8s" },
  { img: "tokens.svg", to: "chidi_plays", treat: "Tokens", qty: 5, ngn: 2500, usdt: "1.67", net: "Stellar XLM", tx: "a45d…07be" },
];

const naira = (n: number) => `₦${n.toLocaleString("en-NG")}`;

export function LiveLedger() {
  const [shown, setShown] = useState(1);

  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return setShown(ROWS.length);
    const t = setInterval(() => setShown((n) => (n >= ROWS.length ? n : n + 1)), 900);
    return () => clearInterval(t);
  }, []);

  return (
    <figure className="w-full overflow-hidden rounded-2xl border border-line bg-surface/70 shadow-lift backdrop-blur">
      <figcaption className="flex items-center justify-between border-b border-line px-5 py-3 text-sm">
        <span className="font-semibold">Treats settling</span>
        <span className="inline-flex items-center gap-2 text-muted">
          <span className="h-2 w-2 rounded-full bg-accent motion-safe:animate-pulse" aria-hidden="true" />
          Example activity
        </span>
      </figcaption>
      <ol className="divide-y divide-line" aria-live="polite">
        {ROWS.slice(0, shown).map((r) => (
          <li key={r.tx} className="ledger-row grid grid-cols-[auto_1fr_auto] items-center gap-x-3 gap-y-1 px-5 py-3">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={`/treats/${r.img}`} alt="" className="row-span-2 h-10 w-10 rounded-full object-cover ring-1 ring-line" />
            <span className="truncate">
              <Heart size={14} className="mr-1 inline fill-love text-love align-[-2px]" aria-hidden />{r.qty} {r.treat} to <span className="font-semibold">@{r.to}</span>
            </span>
            <span className="data text-right font-medium text-green">+{r.usdt} USDC</span>
            <span className="data truncate text-xs text-muted">{r.tx}</span>
            <span className="text-right text-xs text-muted">
              <span className="data">{naira(r.ngn)}</span> on {r.net}
            </span>
          </li>
        ))}
      </ol>
    </figure>
  );
}
