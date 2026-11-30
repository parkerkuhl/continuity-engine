import Link from "next/link";
import type { ReactNode } from "react";
import { app, campaignScope, scopeTitle } from "@/lib/server";
import { sceneLabel } from "@/lib/format";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ campaignId: string }> }) {
  return scopeTitle(await campaignScope((await params).campaignId), "GM health");
}

function Card({ title, ok, children, hint }: { title: string; ok: boolean; children?: ReactNode; hint?: string }) {
  return (
    <section aria-label={title} className="rounded-xl border border-line bg-surface px-6 py-5">
      <h2 className="flex items-center gap-2 font-serif text-xl font-semibold">
        <span aria-hidden className={ok ? "text-faint" : "text-accent"}>
          {ok ? "✓" : "●"}
        </span>
        {title}
      </h2>
      {hint && <p className="mt-1 text-[13px] text-faint">{hint}</p>}
      {children && <div className="mt-3 text-[14px]">{children}</div>}
    </section>
  );
}

/**
 * Coherence round C: what the GM's bookkeeping has left undone in this campaign, from stored data only, so the user
 * can see at a glance whether Claude is keeping the wiki in shape. GM view only (it names agendas and secret facts).
 */
export default async function HealthPage({ params }: { params: Promise<{ campaignId: string }> }) {
  const { campaignId } = await params;
  const scope = await campaignScope(campaignId);
  const h = await (await app()).views.gmHealth(scope);
  const base = `/c/${campaignId}`;
  if (!h) {
    return (
      <div className="mx-auto max-w-lg rounded-xl border border-dashed border-secret-line bg-secret-tint px-8 py-12 text-center">
        <h1 className="font-serif text-2xl font-semibold">GM health is hidden</h1>
        <p className="mt-2 text-muted">Switch to GM view in the bar above. This page names off-screen agendas and secret facts.</p>
      </div>
    );
  }
  const page = (e: { slug: string; name: string }) => (
    <Link href={`${base}/e/${e.slug}`} className="link">
      {e.name}
    </Link>
  );
  const list = (items: ReactNode[]) => (
    <ul className="flex flex-col gap-1">
      {items.map((x, i) => (
        <li key={i}>{x}</li>
      ))}
    </ul>
  );
  const u = h.updates;
  return (
    <>
      <div>
        <h1 className="page-title">GM health</h1>
        <p className="mt-1.5 max-w-[70ch] text-muted">
          How well the GM is keeping this campaign&apos;s records, from {h.loggedScenes} logged scene{h.loggedScenes === 1 ? "" : "s"}. Each item is something Claude can fix in play; most
          also show up in what Claude reads before a scene.
        </p>
      </div>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(340px,1fr))] gap-3.5">
        <Card title="Continuity checks" ok={!h.checks.length} hint="Quick facts that disagree with what play logged.">
          {h.checks.length > 0 && list(h.checks.map((c) => <>{c.secret && <span className="pill mr-1.5 bg-secret-tint">secret</span>}{c.text}</>))}
        </Card>
        <Card title="Unlogged scene" ok={!h.unloggedScene} hint="A scene opened with get_context that was never logged.">
          {h.unloggedScene && <p>{sceneLabel(h.unloggedScene)} is open. Claude logs it at the start of the next chat.</p>}
        </Card>
        <Card title="Story time" ok={!h.missingStoryTime.length} hint="Logged scenes without a story time, so the story's clock can't move.">
          {h.missingStoryTime.length > 0 && (
            <p>
              {h.missingStoryTime.length} of {h.loggedScenes}: {h.missingStoryTime.slice(-8).map((s) => sceneLabel(s)).join("; ")}
              {h.missingStoryTime.length > 8 ? " …" : ""}
            </p>
          )}
        </Card>
        <Card title="Threads gone quiet" ok={!h.staleThreads.length} hint="Open threads untouched for six or more scenes.">
          {h.staleThreads.length > 0 && list(h.staleThreads.map((t) => <><span className="font-semibold">{t.thread.title}</span> <span className="text-faint">({t.scenesSince} scenes)</span></>))}
        </Card>
        <Card title="Voice cards" ok={!h.missingVoice.length} hint="Recurring characters with no Voice section on how they speak.">
          {h.missingVoice.length > 0 && list(h.missingVoice.map((m) => <>{page(m.entity)} <span className="text-faint">({m.scenes} scenes)</span></>))}
        </Card>
        <Card title="Off-screen agendas" ok={!h.missingAgendas.length} hint="Recurring characters with no agenda in the GM notes.">
          {h.missingAgendas.length > 0 && list(h.missingAgendas.map((m) => <>{page(m.entity)} <span className="text-faint">({m.scenes} scenes)</span></>))}
        </Card>
        <Card title="To the PC labels" ok={!h.missingToPc.length} hint="Characters with no short label for what they are to the PC.">
          {h.missingToPc.length > 0 && <p>{h.missingToPc.map((e, i) => <span key={e.id}>{i > 0 && ", "}{page(e)}</span>)}</p>}
        </Card>
        <Card title="Updates" ok={!u.proposed} hint="The review backlog, and how often the GM replaces old updates instead of stacking new ones.">
          {list([
            <>{u.live} live update{u.live === 1 ? "" : "s"}, {u.proposed ? <Link href={`${base}/review`} className="link">{u.proposed} waiting for review</Link> : "none waiting for review"}</>,
            <>{u.superseding} replace an older one; {u.superseded} superseded, {u.retracted} retracted or retconned</>,
            <>{u.missingStoryTime} live update{u.missingStoryTime === 1 ? "" : "s"} with no story time</>,
          ])}
        </Card>
        <Card title="Voice audit" ok={!h.voice || h.voice.scenesSinceAudit < h.voice.every} hint={h.voice ? `Due every ${h.voice.every} scenes and at each chapter opening.` : "No voice anchor set yet."}>
          {h.voice && <p>{h.voice.scenesSinceAudit} scene{h.voice.scenesSinceAudit === 1 ? "" : "s"} since the last audit.</p>}
        </Card>
      </div>
    </>
  );
}
