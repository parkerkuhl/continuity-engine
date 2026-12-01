import type { Chapter } from "@continuity/core";
import { saveRecap } from "@/app/actions";
import { ActionForm } from "@/components/action-form";
import { Markdown } from "@/components/markdown";

/**
 * Drift reduction round 2 (SPEC "Chapter recaps"): the recap the GM wrote when it closed a chapter, which the next
 * chat starts from. Approving is optional; an unapproved recap is used too, marked as not approved.
 */
export function RecapCard({ chapter, path, links }: { chapter: Chapter; path: string; links?: Parameters<typeof Markdown>[0]["links"] }) {
  const approved = chapter.recapStatus === "approved";
  return (
    <div className="no-print flex flex-col gap-2 rounded-lg border border-line bg-subtle p-4" aria-label={`Recap of chapter ${chapter.number}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-[13px] font-semibold tracking-[0.6px] text-muted uppercase">Recap for the next chat</h3>
        <span className={`text-[12px] font-semibold ${approved ? "text-ok" : "text-warn"}`}>{approved ? "Approved" : "Waiting for you"}</span>
      </div>
      <Markdown links={links}>{chapter.recapMd}</Markdown>
      <div className="flex flex-wrap items-start gap-4">
        {!approved && (
          <ActionForm action={saveRecap}>
            <input type="hidden" name="chapterId" value={chapter.id} />
            <input type="hidden" name="path" value={path} />
            <button className="btn-primary btn-sm">Approve recap</button>
          </ActionForm>
        )}
        <details className="basis-full">
          <summary className="link w-fit cursor-pointer list-none text-[13px]">Edit recap</summary>
          <ActionForm action={saveRecap} keepInput className="mt-2 flex flex-col gap-2">
            <input type="hidden" name="chapterId" value={chapter.id} />
            <input type="hidden" name="path" value={path} />
            <textarea name="recap" required rows={10} defaultValue={chapter.recapMd} className="input text-sm text-ink" aria-label="Recap" />
            <button className="btn btn-sm w-fit">Save and approve</button>
          </ActionForm>
        </details>
      </div>
    </div>
  );
}
