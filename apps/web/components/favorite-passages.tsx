import type { VoicePassage } from "@continuity/core";
import { addPassage, updatePassage } from "@/app/actions";
import { ActionForm } from "@/components/action-form";

/**
 * Drift reduction round 2 (SPEC "Favorite passages"): the campaign's favorite passages on the Voice card. Pinned
 * ones come back in every scene; the rest rotate, two per scene. Retired ones stay listed but never come back.
 */
export function FavoritePassages({ campaignId, path, passages, maxWords }: { campaignId: string; path: string; passages: VoicePassage[]; maxWords: number }) {
  const live = passages.filter((p) => !p.retired);
  const retired = passages.filter((p) => p.retired);
  const flag = (p: VoicePassage, name: "pinned" | "retired", value: boolean, label: string) => (
    <ActionForm action={updatePassage}>
      <input type="hidden" name="passageId" value={p.id} />
      <input type="hidden" name="path" value={path} />
      <input type="hidden" name={name} value={value ? "1" : "0"} />
      <button className="link text-[13px]">{label}</button>
    </ActionForm>
  );
  return (
    <div className="flex flex-col gap-3 border-t border-line pt-3" aria-label="Favorite passages">
      <div>
        <h3 className="text-[13px] font-semibold tracking-[0.6px] text-muted uppercase">Favorite passages</h3>
        <p className="mt-1 text-[13px] text-muted">
          Style examples you picked. Say &ldquo;(OOC) favorite&rdquo; in play to save the GM&rsquo;s last passage. Two come back in every scene: pinned ones first, then the rest in turn.
        </p>
      </div>
      {live.length === 0 ? (
        <p className="text-[13px] text-faint">None yet.</p>
      ) : (
        <ul className="flex flex-col gap-3">
          {live.map((p) => (
            <li key={p.id} className="flex flex-col gap-1.5">
              <blockquote className="border-l-2 border-line-strong pl-3 font-serif text-[15px] whitespace-pre-line text-body italic">{p.bodyMd}</blockquote>
              <div className="flex flex-wrap items-center gap-3 pl-3">
                {p.pinned && <span className="text-[12px] font-semibold text-accent">Pinned</span>}
                {flag(p, "pinned", !p.pinned, p.pinned ? "Unpin" : "Pin")}
                {flag(p, "retired", true, "Retire")}
              </div>
            </li>
          ))}
        </ul>
      )}
      {retired.length > 0 && (
        <details>
          <summary className="link w-fit cursor-pointer list-none text-[13px]">Retired ({retired.length})</summary>
          <ul className="mt-2 flex flex-col gap-2">
            {retired.map((p) => (
              <li key={p.id} className="flex flex-col gap-1">
                <p className="pl-3 font-serif text-[14px] whitespace-pre-line text-muted">{p.bodyMd}</p>
                <div className="pl-3">{flag(p, "retired", false, "Bring back")}</div>
              </li>
            ))}
          </ul>
        </details>
      )}
      <details>
        <summary className="link w-fit cursor-pointer list-none text-[13px]">Add a favorite</summary>
        <ActionForm action={addPassage} keepInput className="mt-2 flex flex-col gap-2">
          <input type="hidden" name="campaignId" value={campaignId} />
          <input type="hidden" name="path" value={path} />
          <label className="grid gap-1 text-[13px] text-muted">
            Paste a passage (up to {maxWords} words)
            <textarea name="passage" required rows={4} className="input font-serif text-[15px] text-ink" />
          </label>
          <button className="btn btn-sm w-fit">Save favorite</button>
        </ActionForm>
      </details>
    </div>
  );
}
