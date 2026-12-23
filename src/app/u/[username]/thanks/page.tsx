import { notFound } from "next/navigation";

import { ThanksStatus } from "@/components/ThanksStatus";
import { paymentDetails } from "@/lib/checkout";
import { getCreatorByUsername } from "@/lib/creators";
import { practiceEnabled, stellarMode, stellarExplorerTxUrl, stellarExplorerAccountUrl, USDC_ISSUERS } from "@/lib/stellar";
import { getActiveCampaignByCreator } from "@/lib/stamps";

export const dynamic = "force-dynamic";

export default async function Thanks({ params, searchParams }: { params: Promise<{ username: string }>; searchParams: Promise<{ ref?: string }> }) {
  const { username } = await params;
  const { ref } = await searchParams;
  const s = ref && /^[A-Z0-9]{20}$/.test(ref) ? await paymentDetails(ref) : null;
  if (!ref || !s || s.creatorUsername?.toLowerCase() !== username.toLowerCase()) notFound();
  const owner = s.creatorUsername!;
  const creator = await getCreatorByUsername(owner);
  const stamp = creator ? await getActiveCampaignByCreator(creator.userId) : null;

  const mode = stellarMode();
  const asset = s.network === "stellar_xlm" ? "XLM" : "USDC";
  const fallbackAddress = creator?.payoutAddress || USDC_ISSUERS[mode === "mainnet" ? "mainnet" : "testnet"];
  const explorerUrl = stellarExplorerAccountUrl(fallbackAddress, mode);

  return (
    <main className="theme-paper mx-auto min-h-screen max-w-md bg-canvas px-4 py-12 text-fg">
      <ThanksStatus
        ref_={ref}
        username={owner}
        initial={s.status}
        amountNgn={s.amountNgn}
        asset={asset}
        explorerUrl={explorerUrl}
        canSimulate={practiceEnabled()}
        stampHref={stamp ? `/@${owner}/stamp` : null}
      />
    </main>
  );
}
