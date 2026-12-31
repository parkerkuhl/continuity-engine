import type { Thread } from "@continuity/core";
import { Card } from "@/components/card";
import { Fold } from "@/components/fold";
import { chapterTag } from "@/components/update-card";
import { campaignScope, dashboard, scopeTitle } from "@/lib/server";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ campaignId: string }> }) {
  return scopeTitle(await campaignScope((await params).campaignId), "Threads");
}

function ThreadRow({ t }: { t: Thread }) {
  const open = t.state === "open";
  const chapters = [t.openedChapter !== null && `Opened ${chapterTag(t.openedChapter)}`, !open && t.resolvedChapter !== null && `resolved ${chapterTag(t.resolvedChapter)}`];
  return (
    <li className={`border-l-[3px] pl-2.5 ${open ? "border-pending" : "border-line-strong"}`}>
      <b>{t.title}</b>
      <div className="text-[13px] text-muted">{[...chapters, t.tags.join(", ")].filter(Boolean).join(" · ")}</div>
      {t.bodyMd && <p className="text-[13px] text-body">{t.bodyMd}</p>}
    </li>
  );
}

/** The campaign's story threads: open ones first, then the resolved ones, folded. */
export default async function ThreadsPage({ params }: { params: Promise<{ campaignId: string }> }) {
  const { campaignId } = await params;
  const d = (await dashboard(await campaignScope(campaignId)))!;
  return (
    <>
      <div>
        <h1 className="page-title">Threads</h1>
        <p className="mt-1.5 max-w-[70ch] text-muted">The story&apos;s open questions, promises and debts. The GM opens and resolves them as it logs scenes.</p>
      </div>
      <Card title="Open" id="open" action={<span className="text-[13px] text-muted">{d.openThreads.length}</span>}>
        {d.openThreads.length === 0 ? (
          <p className="text-muted">None open.</p>
        ) : (
          <ul className="flex flex-col gap-3">
            {d.openThreads.map((t) => (
              <ThreadRow key={t.id} t={t} />
            ))}
          </ul>
        )}
      </Card>
      {d.resolvedThreads.length > 0 && (
        <section aria-labelledby="resolved-h" className="card">
          <Fold
            foldKey={`threads:${campaignId}:resolved`}
            defaultOpen={false}
            heading={
              <>
                <h2 id="resolved-h" className="card-title">
                  Resolved
                </h2>
                <span className="text-[13px] text-muted">{d.resolvedThreads.length}</span>
              </>
            }
          >
            <ul className="mt-3 flex flex-col gap-3">
              {d.resolvedThreads.map((t) => (
                <ThreadRow key={t.id} t={t} />
              ))}
            </ul>
          </Fold>
        </section>
      )}
    </>
  );
}
