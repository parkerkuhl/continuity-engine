import Link from "next/link";
import type { TimelineChapter, UpdateView } from "@continuity/core";
import { Fold, FoldControls } from "@/components/fold";
import { HistoryList, StoryStarts } from "@/components/timeline";
import { LockIcon } from "@/components/icons";
import { Markdown } from "@/components/markdown";
import { Severity, StatusPill } from "@/components/update-card";
import { app, campaignScope, scopeTitle } from "@/lib/server";
import { sceneLabel } from "@/lib/format";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ campaignId: string }> }) {
  return scopeTitle(await campaignScope((await params).campaignId), "Timeline");
}

function Saved({ rows, base }: { rows: UpdateView[]; base: string }) {
  if (!rows.length) return <p className="text-[13px] text-faint">Nothing saved.</p>;
  return (
    <ul className="flex flex-col gap-1.5">
      {rows.map((v) => {
        const u = v.update;
        const gone = u.status === "superseded" || u.status === "retconned";
        return (
          <li key={u.id} className={`flex flex-col gap-0.5 rounded-lg border px-3 py-2 ${u.status === "proposed" ? "border-warn-line bg-warn-tint" : "border-line-soft"}`}>
            <span className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-faint">
              <b className="text-[13px] text-ink">#{u.seq}</b>
              {u.status !== "confirmed" && <StatusPill status={u.status} />}
              <Severity severity={u.severity} />
              <span aria-hidden>·</span>
              <span>{u.type.replace(/-/g, " ")}</span>
              {u.storyTime && (
                <>
                  <span aria-hidden>·</span>
                  <span>{u.storyTime}</span>
                </>
              )}
              {v.entities.map((e) => (
                <Link key={e.id} href={`${base}/e/${e.slug}`} className="text-accent-ink hover:underline">
                  {e.name}
                </Link>
              ))}
            </span>
            <span className={`font-serif text-[15.5px] ${gone ? "text-faint line-through" : ""}`}>{u.bodyMd}</span>
            {u.status === "confirmed" && v.entities[0] && (
              <Link href={`${base}/e/${v.entities[0].slug}?tab=updates#u-${u.seq}`} className="link w-fit text-[12.5px]" aria-label={`Edit or undo update #${u.seq}`}>
                Edit or undo
              </Link>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** One chapter, folded to its title bar unless `open`. Its scenes fold too: only the latest logged one starts open. */
function Chapter({ ch, base, campaignId, current, open, latestId }: { ch: TimelineChapter; base: string; campaignId: string; current: boolean; open: boolean; latestId?: string }) {
  return (
    <section aria-label={`Chapter ${ch.number}`}>
      <Fold
        id={`ch-${ch.number}`}
        foldKey={`timeline:${campaignId}:${ch.number}`}
        defaultOpen={open}
        className="overflow-hidden rounded-xl border border-line bg-surface"
        summaryClassName="bg-subtle px-5 py-3"
        heading={
          <>
            <h2 className="font-serif text-xl font-semibold">
              Chapter {ch.number}
              {ch.title && <span className="font-normal"> · {ch.title}</span>}
            </h2>
            {ch.closed ? <span className="pill bg-sunken text-muted">Closed</span> : current && <span className="pill bg-accent-soft text-accent-ink">Now playing</span>}
            <span className="text-[13px] text-muted">
              {ch.scenes.length} scene{ch.scenes.length === 1 ? "" : "s"}
            </span>
          </>
        }
      >
        {ch.summary.trim() && (
          <div className="border-t border-line px-5 py-3">
            <Markdown>{ch.summary}</Markdown>
          </div>
        )}
        <ol className="border-t border-line">
          {ch.scenes.map((sc) => (
            <li key={sc.id} className="border-b border-line-soft last:border-b-0">
              <Fold
                id={`scene-${sc.id}`}
                foldKey={`timeline:${sc.id}`}
                defaultOpen={sc.id === latestId || !sc.logged}
                summaryClassName="px-5 py-3"
                heading={
                  <>
                    <h3 className="font-semibold">
                      Scene {sc.number}
                      {sc.place && <> at {sc.place.name}</>}
                    </h3>
                    <span className="hidden text-xs text-faint sm:inline">{sceneLabel({ chapter: ch.number, number: sc.number })}</span>
                    {sc.updates.length > 0 && <span className="text-xs text-faint">{sc.updates.length} saved</span>}
                    {!sc.logged && <span className="pill bg-warn-soft text-warn">Not logged yet</span>}
                  </>
                }
              >
                <div className="flex flex-col gap-2 px-5 pb-4">
                  {(sc.place || sc.present.length > 0) && (
                    <div className="flex flex-wrap gap-x-2.5 gap-y-0.5 text-[12.5px]">
                      {sc.place && (
                        <>
                          <span className="text-faint">Place</span>
                          <PageLink page={sc.place} base={base} />
                        </>
                      )}
                      {sc.present.length > 0 && <span className="text-faint">Present</span>}
                      {sc.present.map((p) => (
                        <PageLink key={p.id} page={p} base={base} />
                      ))}
                    </div>
                  )}
                  {sc.summary.trim() && <Markdown>{sc.summary}</Markdown>}
                  {(sc.logged || sc.updates.length > 0) && <Saved rows={sc.updates} base={base} />}
                </div>
              </Fold>
            </li>
          ))}
          {ch.loose.length > 0 && (
            <li>
              <Fold
                foldKey={`timeline:${campaignId}:${ch.number}:loose`}
                defaultOpen={false}
                summaryClassName="px-5 py-3"
                heading={
                  <>
                    <h3 className="font-semibold text-muted">Outside a scene</h3>
                    <span className="text-xs text-faint">{ch.loose.length} saved</span>
                  </>
                }
              >
                <div className="px-5 pb-4">
                  <Saved rows={ch.loose} base={base} />
                </div>
              </Fold>
            </li>
          )}
          {!ch.scenes.length && !ch.loose.length && <li className="px-5 py-4 text-[13px] text-faint">No scenes yet.</li>}
        </ol>
      </Fold>
    </section>
  );
}

function PageLink({ page, base }: { page: { name: string; slug: string }; base: string }) {
  return (
    <Link href={`${base}/e/${page.slug}`} className="text-accent-ink underline decoration-accent/30 underline-offset-2 hover:text-accent">
      {page.name}
    </Link>
  );
}

/**
 * The campaign timeline (SPEC "Timelines"): world history ("Before the story"), where the story starts, then
 * chapter > scene > what was saved in each scene. Player view shows only what the PC knows.
 */
export default async function CampaignTimelinePage({ params }: { params: Promise<{ campaignId: string }> }) {
  const { campaignId } = await params;
  const scope = await campaignScope(campaignId);
  const t = (await (await app()).views.campaignTimeline(scope))!;
  const base = `/c/${campaignId}`;
  const c = scope.campaign!;
  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="page-title">Timeline</h1>
          <p className="mt-1.5 max-w-[70ch] text-muted">The world&apos;s history, then every chapter and scene of this campaign with what was saved in it, in story order.</p>
        </div>
        {t.chapters.length > 0 && (
          <div className="flex flex-wrap gap-2">
            <FoldControls />
            {t.latest && (
              <a href={`#scene-${t.latest.id}`} className="btn btn-sm">
                Latest scene: {sceneLabel(t.latest)}
              </a>
            )}
          </div>
        )}
      </div>

      <Fold
        foldKey={`timeline:${campaignId}:before`}
        defaultOpen={t.chapters.every((ch) => !ch.scenes.length)}
        className="rounded-xl border border-line bg-surface px-6 py-4"
        heading={
          <>
            <h2 className="section-title">Before the story</h2>
            <span className="text-[13px] text-muted">
              {t.world.entries.length} entr{t.world.entries.length === 1 ? "y" : "ies"}
            </span>
          </>
        }
      >
        <div className="mt-4">
          <HistoryList scope={scope} tl={t.world} path={`${base}/timeline`} />
        </div>
      </Fold>

      <StoryStarts asOf={t.world.asOf} />

      {t.chapters.length === 0 ? (
        <p className="text-muted">No scenes yet. They show here as the GM logs them.</p>
      ) : (
        t.chapters.map((ch) => (
          <Chapter
            key={ch.number}
            ch={ch}
            base={base}
            campaignId={campaignId}
            current={ch.number === c.currentChapter}
            open={ch.number === c.currentChapter || ch.number === t.latest?.chapter}
            latestId={t.latest?.id}
          />
        ))
      )}

      {t.hiddenUpdates > 0 && (
        <p className="flex items-center gap-1.5 text-[13px] text-faint">
          <LockIcon className="h-[12px] w-[12px]" /> {t.hiddenUpdates} saved update{t.hiddenUpdates === 1 ? " the PC doesn't know is" : "s the PC doesn't know are"} hidden in player view.
        </p>
      )}
    </>
  );
}
