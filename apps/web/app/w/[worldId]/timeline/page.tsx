import Link from "next/link";
import { HistoryList, StoryStarts } from "@/components/timeline";
import { app, scopeTitle, worldScope } from "@/lib/server";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ worldId: string }> }) {
  return scopeTitle(await worldScope((await params).worldId), "Timeline");
}

/** The world timeline (SPEC "Timelines"): world history in order, up to the world's as-of moment. */
export default async function WorldTimelinePage({ params }: { params: Promise<{ worldId: string }> }) {
  const { worldId } = await params;
  const scope = await worldScope(worldId);
  const tl = await (await app()).views.worldTimeline(scope);
  const base = `/w/${worldId}`;
  return (
    <>
      <div>
        <h1 className="page-title">Timeline</h1>
        <p className="mt-1.5 max-w-[70ch] text-muted">
          The history of {scope.world.name}, oldest first. Every campaign in this world starts after it. The GM reads it with read_timeline and adds to it with write_timeline.
          {tl.page && (
            <>
              {" "}
              How the world counts time is on the <Link href={`${base}/e/${tl.page.slug}`} className="link">{tl.page.name}</Link> page.
            </>
          )}
        </p>
      </div>
      <HistoryList scope={scope} tl={tl} path={`${base}/timeline`} />
      <StoryStarts asOf={tl.asOf} />
      {tl.unplacedEvents.length > 0 && (
        <section className="card">
          <h2 className="card-title">Event pages not on the timeline</h2>
          <p className="mt-1 text-[13px] text-muted">Add an entry and name the page under &quot;Pages it concerns&quot; to place it.</p>
          <ul className="mt-3 flex flex-col gap-1.5">
            {tl.unplacedEvents.map((e) => (
              <li key={e.id}>
                <Link href={`${base}/e/${e.slug}`} className="link font-semibold">
                  {e.name}
                </Link>
                {e.summary && <span className="text-muted">: {e.summary.split("\n")[0]}</span>}
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
