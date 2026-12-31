import { PASSAGE_WORDS } from "@continuity/core";
import { editVoiceAnchor } from "@/app/actions";
import { ActionForm } from "@/components/action-form";
import { Card } from "@/components/card";
import { FavoritePassages } from "@/components/favorite-passages";
import { cap } from "@/components/pc-sheet";
import { RulingsCard } from "@/components/rulings-card";
import { app, campaignScope, dashboard, scopeTitle } from "@/lib/server";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ campaignId: string }> }) {
  return scopeTitle(await campaignScope((await params).campaignId), "Voice");
}

const INTERIOR_LEVELS = [
  ["perception", "Perception only"],
  ["grounded", "Grounded"],
  ["deep", "Deep"],
] as const;

/** How the GM writes this campaign: the sample every scene is checked against, the voice rules, and the favorite passages. */
export default async function VoicePage({ params }: { params: Promise<{ campaignId: string }> }) {
  const { campaignId } = await params;
  const d = (await dashboard(await campaignScope(campaignId)))!;
  const c = d.campaign;
  const va = d.voiceAnchor;
  const passages = await (await app()).engine.storage.listPassages(c.id, { includeRetired: true });
  const path = `/c/${campaignId}/voice`;
  return (
    <>
      <div>
        <h1 className="page-title">Voice</h1>
        <p className="mt-1.5 max-w-[70ch] text-muted">
          The GM checks every scene against this sample before writing it. Your edits here and your voice rulings in play are the only ways it changes.
        </p>
      </div>
      <Card title="Sample" id="voice">
        {va ? (
          <>
            <blockquote className="border-l-[3px] border-accent-ink py-1 pl-4 font-serif text-[18px] leading-relaxed whitespace-pre-line text-ink italic">{va.sampleVerbatim}</blockquote>
            <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1.5">
              <dt className="text-muted">Interior voice</dt>
              <dd>{cap(va.interiorLevel)}</dd>
              {va.profileMd && (
                <>
                  <dt className="text-muted">Profile</dt>
                  <dd className="whitespace-pre-line">{va.profileMd}</dd>
                </>
              )}
              {va.avoidList.length > 0 && (
                <>
                  <dt className="text-muted">Avoid</dt>
                  <dd>
                    <ul className="list-disc pl-4">
                      {va.avoidList.map((x, i) => (
                        <li key={i}>{x}</li>
                      ))}
                    </ul>
                  </dd>
                </>
              )}
            </dl>
          </>
        ) : (
          <p className="text-muted">Set during intake, once you approve a sample. You can also write one here.</p>
        )}
        <details className="group" open={!va}>
          <summary className="link w-fit cursor-pointer list-none">{va ? "Edit voice" : "Write a voice sample"}</summary>
          <ActionForm action={editVoiceAnchor} className="mt-3 flex flex-col gap-3">
            <input type="hidden" name="campaignId" value={c.id} />
            <input type="hidden" name="path" value={path} />
            <label className="grid gap-1 text-[13px] text-muted">
              Sample (kept word for word)
              <textarea name="sample" required rows={5} defaultValue={va?.sampleVerbatim ?? ""} className="input font-serif text-[15px] text-ink" />
            </label>
            <label className="grid gap-1 text-[13px] text-muted">
              Interior voice
              <select name="interiorLevel" defaultValue={va?.interiorLevel ?? "deep"} className="input h-9 text-sm text-ink">
                {INTERIOR_LEVELS.map(([v, l]) => (
                  <option key={v} value={v}>
                    {l}
                  </option>
                ))}
                {va && !INTERIOR_LEVELS.some(([v]) => v === va.interiorLevel) && <option value={va.interiorLevel}>{cap(va.interiorLevel)}</option>}
              </select>
            </label>
            <label className="grid gap-1 text-[13px] text-muted">
              Profile (rhythm, diction, distance, how dialogue and violence are handled)
              <textarea name="profile" rows={4} defaultValue={va?.profileMd ?? ""} className="input text-sm text-ink" />
            </label>
            <label className="grid gap-1 text-[13px] text-muted">
              Avoid (one per line)
              <textarea name="avoidList" rows={4} defaultValue={va?.avoidList.join("\n") ?? ""} className="input text-sm text-ink" />
            </label>
            <button className="btn btn-sm w-fit">Save voice</button>
          </ActionForm>
        </details>
      </Card>
      <Card title="Voice rules" id="voice-rules">
        <p className="text-[13px] text-muted">What the GM checks every draft against. Keep them few and plain: fold overlapping ones into one and retire the rest.</p>
        <RulingsCard campaignId={c.id} path={path} rulings={d.rulings} only={["voice"]} />
      </Card>
      <Card title="Favorite passages" id="passages">
        <FavoritePassages campaignId={c.id} path={path} passages={passages} maxWords={PASSAGE_WORDS} />
      </Card>
    </>
  );
}
