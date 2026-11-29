import Link from "next/link";
import type { CastRow } from "@continuity/core";
import { app, campaignScope, scopeTitle } from "@/lib/server";
import { sceneLabel } from "@/lib/format";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ campaignId: string }> }) {
  return scopeTitle(await campaignScope((await params).campaignId), "Cast");
}

const CAST_FACTS = ["faction", "stance", "status", "home"];
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

function Row({ r, base }: { r: CastRow; base: string }) {
  const line = r.entity.summary.split("\n")[0]?.trim();
  // Gap list Phase 3: the facts that help tell people apart at a glance.
  const facts = r.facts.filter((f) => CAST_FACTS.includes(f.fact.field));
  return (
    <li className="flex flex-col gap-1 border-b border-line-soft px-5 py-3.5 last:border-b-0">
      <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
        <Link href={`${base}/e/${r.entity.slug}`} className="font-serif text-[18px] font-semibold text-ink hover:text-accent">
          {r.entity.name}
        </Link>
        {r.toPc && <span className="pill bg-accent-soft text-accent-ink">{r.toPc}</span>}
        {r.scenes > 0 && (
          <span className="text-xs text-faint">
            {r.scenes} scene{r.scenes === 1 ? "" : "s"} · last seen {sceneLabel(r.lastSeen)}
            {r.firstSeen && r.scenes > 1 && <> · first {sceneLabel(r.firstSeen)}</>}
          </span>
        )}
      </div>
      {line && <p className="text-[14px] text-muted">{line}</p>}
      {facts.length > 0 && (
        <p className="flex flex-wrap gap-x-3 gap-y-1 text-[13px]" aria-label="Quick facts">
          {facts.map((f) => (
            <span key={f.fact.field} className={f.fact.field === "status" && f.text === "dead" ? "font-semibold text-ink" : undefined}>
              <span className="text-faint">{f.label}: </span>
              {f.page ? (
                <Link href={`${base}/e/${f.page.slug}`} className="link">
                  {f.text}
                </Link>
              ) : (
                cap(f.text)
              )}
            </span>
          ))}
        </p>
      )}
      {r.latestStatus && (
        <p className="text-[13.5px]">
          <span className="font-semibold text-faint">{r.latestStatus.type === "death" ? "Died" : "Latest"}: </span>
          {r.latestStatus.bodyMd}
        </p>
      )}
    </li>
  );
}

/** Gap list Phase 1: who the PC has met, most recent first, then labelled characters not seen yet. Player view applies. */
export default async function CastPage({ params }: { params: Promise<{ campaignId: string }> }) {
  const { campaignId } = await params;
  const scope = await campaignScope(campaignId);
  const cast = (await (await app()).views.cast(scope))!;
  const base = `/c/${campaignId}`;
  return (
    <>
      <div>
        <h1 className="page-title">Cast</h1>
        <p className="mt-1.5 max-w-[70ch] text-muted">Everyone the PC has shared a scene with, most recently seen first, with what play last said about them.</p>
      </div>
      <section aria-label="Met" className="overflow-hidden rounded-xl border border-line bg-surface">
        <h2 className="border-b border-line bg-subtle px-5 py-3 font-serif text-xl font-semibold">Met in play</h2>
        {cast.met.length ? (
          <ul>
            {cast.met.map((r) => (
              <Row key={r.entity.id} r={r} base={base} />
            ))}
          </ul>
        ) : (
          <p className="px-5 py-4 text-[14px] text-faint">Nobody yet. Characters show here once the GM logs a scene they share with the PC.</p>
        )}
      </section>
      {cast.notSeen.length > 0 && (
        <section aria-label="Not seen yet" className="overflow-hidden rounded-xl border border-line bg-surface">
          <h2 className="border-b border-line bg-subtle px-5 py-3 font-serif text-xl font-semibold">Known, not seen in play yet</h2>
          <ul>
            {cast.notSeen.map((r) => (
              <Row key={r.entity.id} r={r} base={base} />
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
