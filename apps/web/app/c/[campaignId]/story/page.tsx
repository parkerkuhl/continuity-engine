import Link from "next/link";
import { Markdown } from "@/components/markdown";
import { PrintButton } from "@/components/print-button";
import { RecapCard } from "@/components/recap-card";
import { app, campaignScope, pageLinks, scopeTitle } from "@/lib/server";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ campaignId: string }> }) {
  return scopeTitle(await campaignScope((await params).campaignId), "Story so far");
}

/**
 * Gap list Phase 1: the campaign as a readable recap, chapter by chapter, from the chapter and scene summaries
 * the GM logged. Built from the campaign timeline, so the player view applies. Prints as a plain document.
 */
export default async function StoryPage({ params }: { params: Promise<{ campaignId: string }> }) {
  const { campaignId } = await params;
  const scope = await campaignScope(campaignId);
  const t = (await (await app()).views.campaignTimeline(scope))!;
  const links = await pageLinks(scope);
  const chapters = t.chapters.filter((ch) => ch.summary.trim() || ch.scenes.some((s) => s.logged && s.summary.trim()));
  const c = scope.campaign!;
  // Drift reduction round 2: each closed chapter's recap, to approve or edit (SPEC "Chapter recaps").
  const recaps = new Map((await (await app()).engine.storage.listChapters(c.id)).filter((ch) => ch.recapMd.trim()).map((ch) => [ch.number, ch]));
  const path = `/c/${campaignId}/story`;
  return (
    <article className="flex max-w-[760px] flex-col gap-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="page-title">Story so far</h1>
          <p className="mt-1.5 text-muted">
            {c.name}
            {t.world.asOf && <> · starts {t.world.asOf}</>}
          </p>
        </div>
        {chapters.length > 0 && <PrintButton />}
      </div>
      {chapters.length === 0 ? (
        <p className="text-muted">Nothing to tell yet. The recap fills in as the GM logs scenes.</p>
      ) : (
        chapters.map((ch) => (
          <section key={ch.number} id={`ch-${ch.number}`} aria-label={`Chapter ${ch.number}`} className="flex flex-col gap-3">
            <h2 className="font-serif text-2xl font-semibold">
              Chapter {ch.number}
              {ch.title && <span className="font-normal"> · {ch.title}</span>}
            </h2>
            {ch.summary.trim() && <Markdown links={links}>{ch.summary}</Markdown>}
            {recaps.has(ch.number) && <RecapCard chapter={recaps.get(ch.number)!} path={path} links={links} />}
            {ch.scenes
              .filter((s) => s.logged && s.summary.trim())
              .map((s) => (
                <div key={s.id} className="flex flex-col gap-1">
                  <h3 className="text-[13px] font-semibold tracking-[0.6px] text-muted uppercase">
                    Scene {s.number}
                    {s.place && <> · {s.place.name}</>}
                  </h3>
                  <Markdown links={links}>{s.summary}</Markdown>
                </div>
              ))}
          </section>
        ))
      )}
      <p className="no-print text-[13px] text-faint">
        For every saved update, scene by scene, see the <Link href={`/c/${campaignId}/timeline`} className="link">Timeline</Link>.
      </p>
    </article>
  );
}
