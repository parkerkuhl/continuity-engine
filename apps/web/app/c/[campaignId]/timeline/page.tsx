import Link from "next/link";
import type { TimelineChapter, UpdateView } from "@continuity/core";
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

function Chapter({ ch, base, current }: { ch: TimelineChapter; base: string; current: boolean }) {
  return (
    <section id={`ch-${ch.number}`} aria-label={`Chapter ${ch.number}`} className="overflow-hidden rounded-xl border border-line bg-surface">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 border-b border-line bg-subtle px-5 py-3">
        <h2 className="font-serif text-xl font-semibold">
          Chapter {ch.number}
          {ch.title && <span className="font-normal"> · {ch.title}</span>}
        </h2>
        {ch.closed ? <span className="pill bg-sunken text-muted">Closed</span> : current && <span className="pill bg-accent-soft text-accent-ink">Now playing</span>}
      </div>
      {ch.summary.trim() && (
        <div className="border-b border-line-soft px-5 py-3">
          <Markdown>{ch.summary}</Markdown>
        </div>
      )}
      <ol>
        {ch.scenes.map((sc) => (
          <li key={sc.id} id={`scene-${sc.id}`} className="flex flex-col gap-2 border-b border-line-soft px-5 py-4 last:border-b-0">
            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
              <h3 className="font-semibold">
                Scene {sc.number}
                {sc.place && (
                  <>
                    {" "}
                    at{" "}
                    <Link href={`${base}/e/${sc.place.slug}`} className="link">
                      {sc.place.name}
                    </Link>
                  </>
                )}
              </h3>
              <span className="text-xs text-faint">{sceneLabel({ chapter: ch.number, number: sc.number })}</span>
              {!sc.logged && <span className="pill bg-warn-soft text-warn">Not logged yet</span>}
            </div>
            {sc.present.length > 0 && (
              <div className="flex flex-wrap gap-x-2.5 gap-y-0.5 text-[12.5px]">
                <span className="text-faint">Present</span>
                {sc.present.map((p) => (
                  <Link key={p.id} href={`${base}/e/${p.slug}`} className="text-accent-ink underline decoration-accent/30 underline-offset-2 hover:text-accent">
                    {p.name}
                  </Link>
                ))}
              </div>
            )}
            {sc.summary.trim() && <Markdown>{sc.summary}</Markdown>}
            {(sc.logged || sc.updates.length > 0) && <Saved rows={sc.updates} base={base} />}
          </li>
        ))}
        {ch.loose.length > 0 && (
          <li className="flex flex-col gap-2 px-5 py-4">
            <h3 className="font-semibold text-muted">Outside a scene</h3>
            <Saved rows={ch.loose} base={base} />
          </li>
        )}
        {!ch.scenes.length && !ch.loose.length && <li className="px-5 py-4 text-[13px] text-faint">No scenes yet.</li>}
      </ol>
    </section>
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
        {t.latest && (
          <a href={`#scene-${t.latest.id}`} className="btn btn-sm">
            Latest scene: {sceneLabel(t.latest)}
          </a>
        )}
      </div>

      <details open={t.chapters.every((ch) => !ch.scenes.length)} className="group rounded-xl border border-line bg-surface px-6 py-4">
        <summary className="flex cursor-pointer list-none items-baseline gap-2 [&::-webkit-details-marker]:hidden">
          <h2 className="section-title">Before the story</h2>
          <span className="text-[13px] text-muted">
            {t.world.entries.length} entr{t.world.entries.length === 1 ? "y" : "ies"}
          </span>
          <span className="ml-auto text-[13px] text-accent group-open:hidden">Show</span>
          <span className="ml-auto hidden text-[13px] text-accent group-open:inline">Hide</span>
        </summary>
        <div className="mt-4">
          <HistoryList scope={scope} tl={t.world} path={`${base}/timeline`} />
        </div>
      </details>

      <StoryStarts asOf={t.world.asOf} />

      {t.chapters.length === 0 ? (
        <p className="text-muted">No scenes yet. They show here as the GM logs them.</p>
      ) : (
        t.chapters.map((ch) => <Chapter key={ch.number} ch={ch} base={base} current={ch.number === c.currentChapter} />)
      )}

      {t.hiddenUpdates > 0 && (
        <p className="flex items-center gap-1.5 text-[13px] text-faint">
          <LockIcon className="h-[12px] w-[12px]" /> {t.hiddenUpdates} saved update{t.hiddenUpdates === 1 ? " the PC doesn't know is" : "s the PC doesn't know are"} hidden in player view.
        </p>
      )}
    </>
  );
}
