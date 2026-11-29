import { GlossaryScreen } from "@/components/glossary";
import { campaignScope, scopeTitle } from "@/lib/server";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ campaignId: string }> }) {
  return scopeTitle(await campaignScope((await params).campaignId), "Glossary");
}

export default async function CampaignGlossary({ params, searchParams }: { params: Promise<{ campaignId: string }>; searchParams: Promise<{ q?: string }> }) {
  const scope = await campaignScope((await params).campaignId);
  const { q } = await searchParams;
  return <GlossaryScreen scope={scope} {...(q && { query: q })} />;
}
