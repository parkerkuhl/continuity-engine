import Link from "next/link";
import type { Scope } from "@continuity/core";
import { app } from "@/lib/server";
import { TYPE_LABEL, TYPE_PLURAL } from "./wiki-browser";
import { ImageCard } from "./image-card";

/**
 * The top of a world's wiki (gap list Phase 1, SPEC "World home"): pages by type, the campaigns played in this
 * world, the latest world history, and drafted pages waiting for review. World pages only; player view applies.
 */
export async function WorldHome({ scope }: { scope: Scope }) {
  const home = await (await app()).views.worldHome(scope);
  const w = scope.world;
  return (
    <section aria-label="World home" className="grid gap-4 sm:grid-cols-3">
      <div className="sm:col-span-3">
        <ImageCard image={w.cover} target={{ worldId: w.id }} path={`/w/${w.id}`} name={w.name} kind="cover" />
      </div>
      <div className="card-sm flex flex-col gap-2">
        <h2 className="text-[15px] font-semibold">In this world</h2>
        {home.counts.length ? (
          <ul className="flex flex-col gap-1 text-[14px]">
            {home.counts.map((c) => (
              <li key={c.type}>
                <Link href={`/w/${w.id}?type=${c.type}`} className="link">
                  {c.n} {(c.n === 1 ? TYPE_LABEL : TYPE_PLURAL)[c.type].toLowerCase()}
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-[13px] text-faint">No pages yet.</p>
        )}
        {home.proposedPages > 0 && (
          <Link href={`/w/${w.id}/review`} className="mt-1 text-[13px] font-semibold text-warn">
            {home.proposedPages} drafted page{home.proposedPages === 1 ? "" : "s"} to review
          </Link>
        )}
      </div>
      <div className="card-sm flex flex-col gap-2">
        <h2 className="text-[15px] font-semibold">Campaigns</h2>
        {home.campaigns.length ? (
          <ul className="flex flex-col gap-1 text-[14px]">
            {home.campaigns.map((c) => (
              <li key={c.id}>
                <Link href={`/c/${c.id}`} className="link">
                  {c.name}
                </Link>
                <span className="text-[12.5px] text-faint"> · chapter {c.currentChapter}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-[13px] text-faint">None yet.</p>
        )}
        <Link href="/" className="mt-1 text-[13px] link">
          Start a campaign
        </Link>
      </div>
      <div className="card-sm flex flex-col gap-2">
        <h2 className="text-[15px] font-semibold">Latest history</h2>
        {home.latestEntries.length ? (
          <ol className="flex flex-col gap-1.5 text-[14px]">
            {home.latestEntries.map((e) => (
              <li key={e.id}>
                {e.when && <span className="text-[12.5px] text-faint">{e.when} · </span>}
                {e.title}
              </li>
            ))}
          </ol>
        ) : (
          <p className="text-[13px] text-faint">No timeline entries yet.</p>
        )}
        <Link href={`/w/${w.id}/timeline`} className="mt-1 text-[13px] link">
          Open the timeline
        </Link>
      </div>
    </section>
  );
}
