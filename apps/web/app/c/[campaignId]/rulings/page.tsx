import Link from "next/link";
import { RulingsCard } from "@/components/rulings-card";
import { campaignScope, dashboard, scopeTitle } from "@/lib/server";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ campaignId: string }> }) {
  return scopeTitle(await campaignScope((await params).campaignId), "Rulings");
}

/** Canon and how-we-play rulings (SPEC "Rulings"). Voice rulings sit on the Voice page, next to the sample they go with. */
export default async function RulingsPage({ params }: { params: Promise<{ campaignId: string }> }) {
  const { campaignId } = await params;
  const d = (await dashboard(await campaignScope(campaignId)))!;
  const base = `/c/${campaignId}`;
  return (
    <>
      <div>
        <h1 className="page-title">Rulings</h1>
        <p className="mt-1.5 max-w-[70ch] text-muted">
          Canon and how-we-play rulings. Voice rulings are on the{" "}
          <Link href={`${base}/voice`} className="link">
            Voice
          </Link>{" "}
          page.
        </p>
      </div>
      <section className="card" aria-label="Rulings in force">
        <RulingsCard campaignId={campaignId} path={`${base}/rulings`} rulings={d.rulings} only={["play", "canon", "character_inner_life"]} />
      </section>
    </>
  );
}
