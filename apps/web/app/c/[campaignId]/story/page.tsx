import Link from "next/link";
import { Fold, FoldControls } from "@/components/fold";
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
        {chapters.length > 0 && (
          <div className="flex flex-wrap gap-2">
            <FoldControls />
            <PrintButton />
          </div>
        )}
      </div>
      {chapters.length === 0 ? (
        <p className="text-muted">Nothing to tell yet. The recap fills in as the GM logs scenes.</p>
      ) : (
        chapters.map((ch, i) => {
          const scenes = ch.scenes.filter((s) => s.logged && s.summary.trim());
          const recap = recaps.get(ch.number);
          return (
            <section key={ch.number} aria-label={`Chapter ${ch.number}`}>
              <Fold
                id={`ch-${ch.number}`}
                foldKey={`story:${c.id}:${ch.number}`}
                defaultOpen={i === chapters.length - 1}
                heading={
                  <>
                    <h2 className="font-serif text-2xl font-semibold">
                      Chapter {ch.number}
                      {ch.title && <span className="font-normal"> · {ch.title}</span>}
                    </h2>
                    {scenes.length > 0 && (
                      <span className="no-print text-[13px] text-muted">
                        {scenes.length} scene{scenes.length === 1 ? "" : "s"}
                      </span>
                    )}
                    {recap && recap.recapStatus !== "approved" && <span className="no-print pill bg-warn-soft text-warn">Recap waiting</span>}
                  </>
                }
              >
                <div className="mt-3 flex flex-col gap-3">
                  {ch.summary.trim() && <Markdown links={links}>{ch.summary}</Markdown>}
                  {recap && <RecapCard chapter={recap} path={path} links={links} />}
                  {scenes.map((s) => (
                    <Fold
                      key={s.id}
                      foldKey={`story:${s.id}`}
                      defaultOpen
                      heading={
                        <h3 className="text-[13px] font-semibold tracking-[0.6px] text-muted uppercase">
                          Scene {s.number}
                          {s.place && <> · {s.place.name}</>}
                        </h3>
                      }
                    >
                      <div className="mt-1">
                        <Markdown links={links}>{s.summary}</Markdown>
                      </div>
                    </Fold>
                  ))}
                </div>
              </Fold>
            </section>
          );
        })
      )}
      <p className="no-print text-[13px] text-faint">
        For every saved update, scene by scene, see the <Link href={`/c/${campaignId}/timeline`} className="link">Timeline</Link>.
      </p>
    </article>
  );
}
