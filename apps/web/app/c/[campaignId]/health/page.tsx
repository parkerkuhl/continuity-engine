import Link from "next/link";
import type { ReactElement, ReactNode } from "react";
import type { GmHealth } from "@continuity/core";
import { app, campaignScope, scopeTitle } from "@/lib/server";
import { Fold } from "@/components/fold";
import { ago, sceneLabel } from "@/lib/format";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ campaignId: string }> }) {
  return scopeTitle(await campaignScope((await params).campaignId), "GM health");
}

const GRID = "grid grid-cols-[repeat(auto-fill,minmax(min(340px,100%),1fr))] gap-3.5";

type CardProps = { title: string; ok: boolean; children?: ReactNode; hint?: string };

function Card({ title, ok, children, hint }: CardProps) {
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

type Drift = GmHealth["drift"];

/**
 * Drift reduction round 3 (SPEC "Prose check"): stock and avoid-list phrases per 1,000 words in each scene the GM
 * passed its prose for, so drift shows as the bars growing within a chat and dropping after a fresh one.
 */
function DriftCard({ drift }: { drift: Drift }) {
  const last = drift.at(-1);
  const hits = (x: Drift[number]) => Object.values(x.stats.tells).reduce((a, b) => a + b, 0) + Object.values(x.stats.avoid).reduce((a, b) => a + b, 0);
  const clean = !last || (hits(last) === 0 && last.stats.copied.length === 0);
  const max = Math.max(1, ...drift.map((x) => x.stats.tellsPer1k));
  const totals = new Map<string, number>();
  for (const x of drift) for (const [p, n] of Object.entries({ ...x.stats.tells, ...x.stats.avoid })) totals.set(p, (totals.get(p) ?? 0) + n);
  const top = [...totals].sort((a, b) => b[1] - a[1]).slice(0, 6);
  const half = Math.floor(drift.length / 2);
  const rate = (xs: Drift) => {
    const w = xs.reduce((a, x) => a + x.stats.words, 0);
    const n = xs.reduce((a, x) => a + (x.stats.tellsPer1k * x.stats.words) / 1000, 0);
    return w ? Math.round((n / w) * 10000) / 10 : 0;
  };
  return (
    <Card
      title="Voice drift"
      ok={clean}
      hint="Stock phrases and avoid-list phrases per 1,000 words, in each scene the GM sent its prose with log_scene. Bars that grow mean the voice is slipping; a new chat should bring them down."
    >
      {drift.length === 0 ? (
        <p className="text-muted">No prose checked yet. It fills in once the GM passes each scene&apos;s narration to log_scene.</p>
      ) : (
        <div className="flex flex-col gap-3">
          {drift.length >= 4 && (
            <p>
              First half of the checked scenes: <b>{rate(drift.slice(0, half))}</b> per 1,000 words. Second half: <b>{rate(drift.slice(half))}</b>.
            </p>
          )}
          <ol className="flex flex-col gap-1" aria-label="Phrases per 1,000 words, scene by scene">
            {drift.map((x) => (
              <li key={x.scene.id} className="grid grid-cols-[72px_1fr_auto] items-center gap-3 text-[13px]">
                <span className="text-muted tabular-nums">{sceneLabel(x.scene)}</span>
                <span className="h-2.5 rounded-full bg-sunken" aria-hidden>
                  <span className="block h-full rounded-full bg-accent" style={{ width: `${Math.max(x.stats.tellsPer1k > 0 ? 2 : 0, (x.stats.tellsPer1k / max) * 100)}%` }} />
                </span>
                <span className="tabular-nums">
                  {x.stats.tellsPer1k} <span className="text-faint">· {x.stats.words} words{x.stats.copied.length ? ` · ${x.stats.copied.length} copied` : ""}</span>
                </span>
              </li>
            ))}
          </ol>
          {top.length > 0 && <p className="text-muted">Most used: {top.map(([p, n]) => `“${p}” ×${n}`).join(", ")}</p>}
        </div>
      )}
    </Card>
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
  const cards: ReactElement<CardProps>[] = [
    <Card key="Continuity checks" title="Continuity checks" ok={!h.checks.length} hint="Quick facts that disagree with what play logged.">
      {h.checks.length > 0 && list(h.checks.map((c) => <>{c.secret && <span className="pill mr-1.5 bg-secret-tint">secret</span>}{c.text}</>))}
    </Card>,
    <Card key="Unlogged scene" title="Unlogged scene" ok={!h.unloggedScene} hint="A scene opened with get_context that was never logged.">
      {h.unloggedScene && <p>{sceneLabel(h.unloggedScene)} is open. Claude logs it at the start of the next chat.</p>}
    </Card>,
    <Card key="Story time" title="Story time" ok={!h.missingStoryTime.length} hint="Logged scenes without a story time, so the story's clock can't move.">
      {h.missingStoryTime.length > 0 && (
        <p>
          {h.missingStoryTime.length} of {h.loggedScenes}: {h.missingStoryTime.slice(-8).map((s) => sceneLabel(s)).join("; ")}
          {h.missingStoryTime.length > 8 ? " …" : ""}
        </p>
      )}
    </Card>,
    <Card key="Threads gone quiet" title="Threads gone quiet" ok={!h.staleThreads.length} hint="Open threads untouched for six or more scenes.">
      {h.staleThreads.length > 0 && list(h.staleThreads.map((t) => <><span className="font-semibold">{t.thread.title}</span> <span className="text-faint">({t.scenesSince} scenes)</span></>))}
    </Card>,
    <Card key="Voice cards" title="Voice cards" ok={!h.missingVoice.length && !h.looseVoice.length} hint="Recurring characters with no Voice section, or a card that is too long or has no Humor line.">
      {h.missingVoice.length > 0 && list(h.missingVoice.map((m) => <>{page(m.entity)} <span className="text-faint">({m.scenes} scenes, no card)</span></>))}
      {h.looseVoice.length > 0 && list(h.looseVoice.map((m) => <>{page(m.entity)} <span className="text-faint">({m.issues.join("; ")})</span></>))}
    </Card>,
    <Card key="Off-screen agendas" title="Off-screen agendas" ok={!h.missingAgendas.length} hint="Recurring characters with no agenda in the GM notes.">
      {h.missingAgendas.length > 0 && list(h.missingAgendas.map((m) => <>{page(m.entity)} <span className="text-faint">({m.scenes} scenes)</span></>))}
    </Card>,
    <Card key="To the PC labels" title="To the PC labels" ok={!h.missingToPc.length} hint="Characters with no short label for what they are to the PC.">
      {h.missingToPc.length > 0 && <p>{h.missingToPc.map((e, i) => <span key={e.id}>{i > 0 && ", "}{page(e)}</span>)}</p>}
    </Card>,
    <Card key="Canon pages" title="Canon pages" ok={!h.thinCanon.length} hint="Canon characters whose page still lacks canon detail. Claude fills them from the setting's files before they next speak or act.">
      {h.thinCanon.length > 0 && list(h.thinCanon.map((x) => <>{page(x.entity)} <span className="text-faint">(missing {x.missing.join(", ")})</span></>))}
    </Card>,
    <Card
      key="Voice refreshes"
      title="Voice refreshes"
      ok={!h.voiceRefreshes.length || h.voiceRefreshes.some((x) => x.count > 0)}
      hint="How often Claude re-read the voice mid-scene with refresh_voice (it should every third reply in a long scene)."
    >
      {h.voiceRefreshes.length === 0 ? (
        <p className="text-muted">No scenes yet.</p>
      ) : (
        list(
          h.voiceRefreshes.slice(-8).map((x) => (
            <>
              {sceneLabel(x.scene)}
              {!x.scene.logged && " (open)"}: {x.count === 0 ? "none" : x.count === 1 ? "once" : `${x.count} times`}
              {x.last && <span className="text-faint"> (last {ago(x.last)})</span>}
            </>
          )),
        )
      )}
    </Card>,
    <Card key="Updates" title="Updates" ok={!u.proposed} hint="The review backlog, and how often the GM replaces old updates instead of stacking new ones.">
      {list([
        <>{u.live} live update{u.live === 1 ? "" : "s"}, {u.proposed ? <Link href={`${base}/review`} className="link">{u.proposed} waiting for review</Link> : "none waiting for review"}</>,
        <>{u.superseding} replace an older one; {u.superseded} superseded, {u.retracted} retracted or retconned</>,
        <>{u.missingStoryTime} live update{u.missingStoryTime === 1 ? "" : "s"} with no story time</>,
      ])}
    </Card>,
    <Card key="Voice audit" title="Voice audit" ok={!h.voice || h.voice.scenesSinceAudit < h.voice.every} hint={h.voice ? `Due every ${h.voice.every} scenes and at each chapter opening.` : "No voice anchor set yet."}>
      {h.voice && <p>{h.voice.scenesSinceAudit} scene{h.voice.scenesSinceAudit === 1 ? "" : "s"} since the last audit.</p>}
    </Card>,
  ];
  const problems = cards.filter((x) => !x.props.ok);
  const fine = cards.filter((x) => x.props.ok);
  return (
    <>
      <div>
        <h1 className="page-title">GM health</h1>
        <p className="mt-1.5 max-w-[70ch] text-muted">
          How well the GM is keeping this campaign&apos;s records, from {h.loggedScenes} logged scene{h.loggedScenes === 1 ? "" : "s"}. Each item is something Claude can fix in play; most
          also show up in what Claude reads before a scene.
        </p>
      </div>
      {problems.length > 0 ? (
        <div className={GRID}>{problems}</div>
      ) : (
        <p className="text-muted">Nothing needs fixing right now.</p>
      )}
      <DriftCard drift={h.drift} />
      {fine.length > 0 && (
        <Fold
          foldKey={`health:${campaignId}:fine`}
          defaultOpen={false}
          className="rounded-xl border border-line bg-surface px-6 py-4"
          heading={
            <>
              <h2 className="font-serif text-xl font-semibold">
                <span aria-hidden className="text-faint">
                  ✓
                </span>{" "}
                {fine.length} check{fine.length === 1 ? " is" : "s are"} fine
              </h2>
              <span className="min-w-0 text-[13px] text-muted">{fine.map((x) => x.props.title).join(", ")}</span>
            </>
          }
        >
          <div className={`mt-4 ${GRID}`}>{fine}</div>
        </Fold>
      )}
    </>
  );
}
