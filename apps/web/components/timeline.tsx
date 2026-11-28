import Link from "next/link";
import type { Scope, WorldTimeline } from "@continuity/core";
import { entriesFromTimelinePage, moveTimelineEntry, removeTimelineEntry, restoreTimelineEntry, writeTimelineEntry } from "@/app/actions";
import { ActionForm } from "./action-form";
import { LockIcon } from "./icons";
import { Markdown } from "./markdown";
import { basePath, wikiView } from "@/lib/server";

type Entry = WorldTimeline["entries"][number];

/** Hidden fields every timeline form carries: where the entry lives, and the screen to refresh. */
function Where({ scope, path }: { scope: Scope; path: string }) {
  return (
    <>
      <input type="hidden" name="worldId" value={scope.world.id} />
      {scope.campaign && <input type="hidden" name="campaignId" value={scope.campaign.id} />}
      <input type="hidden" name="path" value={path} />
    </>
  );
}

/** The add / edit form. `entry` set: edit that entry. Otherwise a new one, placed after the chosen entry. */
function EntryForm({ scope, path, entry, entries }: { scope: Scope; path: string; entry?: Entry; entries: Entry[] }) {
  const t = entry?.entry;
  return (
    <ActionForm action={writeTimelineEntry} className="grid gap-2.5 sm:grid-cols-[160px_1fr]" keepInput={!t}>
      <Where scope={scope} path={path} />
      {t && <input type="hidden" name="entryId" value={t.id} />}
      <label className="flex flex-col gap-1 text-[13px] text-muted">
        When
        <input name="when" defaultValue={t?.when ?? ""} placeholder="Year 201" className="input" />
      </label>
      <label className="flex flex-col gap-1 text-[13px] text-muted">
        What happened
        <input name="title" defaultValue={t?.title ?? ""} placeholder="The Night of No Lights" required className="input" />
      </label>
      <label className="flex flex-col gap-1 text-[13px] text-muted sm:col-span-2">
        Detail <span className="text-faint">(optional, Markdown)</span>
        <textarea name="body" defaultValue={t?.bodyMd ?? ""} rows={3} className="input font-serif text-base" />
      </label>
      <label className="flex flex-col gap-1 text-[13px] text-muted sm:col-span-2">
        Pages it concerns <span className="text-faint">(names, comma separated)</span>
        <input name="entities" defaultValue={entry?.entities.map((e) => e.name).join(", ") ?? ""} placeholder="The Spire, Corwen Hale" className="input" />
      </label>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 sm:col-span-2">
        {!t && entries.length > 0 && (
          <label className="flex items-center gap-2 text-[13px] text-muted">
            Place after
            <select name="after" defaultValue={entries[entries.length - 1]!.entry.id} className="input w-auto py-1.5">
              <option value="start">At the start</option>
              {entries.map((e) => (
                <option key={e.entry.id} value={e.entry.id}>
                  {e.entry.when ? `${e.entry.when}: ` : ""}
                  {e.entry.title.slice(0, 60)}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="flex items-center gap-2 text-[13px] text-muted">
          <input type="checkbox" name="visibility" value="secret" defaultChecked={t?.visibility === "secret"} />
          Secret (GM view only)
        </label>
        <button className="btn-primary btn-sm ml-auto">{t ? "Save" : "Add to timeline"}</button>
      </div>
    </ActionForm>
  );
}

function MoveButton({ scope, path, entry, after, label }: { scope: Scope; path: string; entry: Entry; after: string; label: string }) {
  return (
    <ActionForm action={moveTimelineEntry}>
      <Where scope={scope} path={path} />
      <input type="hidden" name="entryId" value={entry.entry.id} />
      <input type="hidden" name="after" value={after} />
      <button className="btn btn-xs" aria-label={`${label}: ${entry.entry.title}`}>
        {label === "Move up" ? "↑ Move up" : "↓ Move down"}
      </button>
    </ActionForm>
  );
}

/**
 * World history as an ordered list on a vertical line: when, what happened, its pages, and badges for
 * secret entries and a campaign's own. With `editable`, each entry can be edited, moved or removed.
 */
export async function HistoryList({ scope, tl, path, editable = true }: { scope: Scope; tl: WorldTimeline; path: string; editable?: boolean }) {
  const base = basePath(scope);
  const links = (await wikiView(scope)).flatMap((g) => g.entities.map(({ entity: e }) => ({ href: `${base}/e/${e.slug}`, name: e.name, aliases: e.aliases, slug: e.slug })));
  const entries = tl.entries;
  return (
    <div className="flex flex-col gap-4">
      {tl.pageLines > 0 && editable && (
        <ActionForm action={entriesFromTimelinePage} className="flex flex-wrap items-center gap-3 rounded-xl border border-dashed border-accent/40 bg-accent-tint px-5 py-3.5 text-[14px]">
          <Where scope={scope} path={path} />
          <span className="min-w-0 flex-1">
            Your {tl.page?.name ?? "Timeline"} page has {tl.pageLines} dated line{tl.pageLines === 1 ? "" : "s"}. Turn them into timeline entries? The page stays as it is.
          </span>
          <button className="btn-primary btn-sm">Make {tl.pageLines} entries</button>
        </ActionForm>
      )}
      {entries.length === 0 ? (
        <p className="text-muted">No history on the timeline yet.{editable && " Add the first entry below, or ask the GM to write the world's history with write_timeline."}</p>
      ) : (
        <ol className="relative flex flex-col border-l-2 border-line pl-0">
          {entries.map((e, i) => {
            const t = e.entry;
            const secret = t.visibility === "secret";
            return (
              <li key={t.id} id={`entry-${t.id}`} className="relative flex flex-col gap-1 py-2.5 pl-6">
                <span aria-hidden className={`absolute top-[18px] -left-[7px] h-3 w-3 rounded-full border-2 border-surface ${secret ? "bg-secret" : e.campaignLayer ? "bg-pending" : "bg-accent"}`} />
                <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                  {t.when && <span className="shrink-0 text-[13px] font-semibold text-accent-ink tabular-nums">{t.when}</span>}
                  <span className="font-serif text-[17px] text-ink">{t.title}</span>
                  {secret && (
                    <span className="flex items-center gap-1 text-xs font-semibold text-secret">
                      <LockIcon className="h-[12px] w-[12px]" /> Secret
                    </span>
                  )}
                  {secret && e.knownByPc && <span className="pill bg-accent-tint text-accent-ink">PC knows</span>}
                  {e.campaignLayer && <span className="pill bg-warn-soft text-warn">This campaign</span>}
                  {t.source !== "canon" && <span className="pill bg-sunken text-muted">{t.source}</span>}
                </div>
                {t.bodyMd.trim() && <Markdown links={links}>{t.bodyMd}</Markdown>}
                {secret && editable && (
                  <p className="text-[12.5px] text-faint">
                    {e.knows.length > 0 ? `Known by ${e.knows.map((k) => k.name).join(", ")}` : "Nobody in the story knows this yet"}
                  </p>
                )}
                {e.entities.length > 0 && (
                  <div className="flex flex-wrap gap-x-2.5 gap-y-0.5 text-[12.5px]">
                    {e.entities.map((p) => (
                      <Link key={p.id} href={`${base}/e/${p.slug}`} className="text-accent-ink underline decoration-accent/30 underline-offset-2 hover:text-accent">
                        {p.name}
                      </Link>
                    ))}
                  </div>
                )}
                {editable && (
                  <details className="group/entry">
                    <summary className="btn-ghost -ml-2.5 cursor-pointer list-none text-faint sm:-ml-2 [&::-webkit-details-marker]:hidden">
                      <span className="group-open/entry:hidden">Edit</span>
                      <span className="hidden group-open/entry:inline">Close</span>
                    </summary>
                    <div className="mt-2 flex flex-col gap-3 rounded-xl border border-line bg-surface p-4">
                      <EntryForm scope={scope} path={path} entry={e} entries={entries} />
                      <div className="flex flex-wrap items-center gap-1.5 border-t border-line-soft pt-3 text-[13px] text-muted">
                        {i > 0 && <MoveButton scope={scope} path={path} entry={e} after={i > 1 ? entries[i - 2]!.entry.id : "start"} label="Move up" />}
                        {i < entries.length - 1 && <MoveButton scope={scope} path={path} entry={e} after={entries[i + 1]!.entry.id} label="Move down" />}
                        <ActionForm action={removeTimelineEntry} className="ml-auto">
                          <Where scope={scope} path={path} />
                          <input type="hidden" name="entryId" value={t.id} />
                          <button className="btn-danger btn-xs">Remove from timeline</button>
                        </ActionForm>
                      </div>
                    </div>
                  </details>
                )}
              </li>
            );
          })}
        </ol>
      )}
      {tl.hidden > 0 && (
        <p className="flex items-center gap-1.5 text-[13px] text-faint">
          <LockIcon className="h-[12px] w-[12px]" /> {tl.hidden} secret entr{tl.hidden === 1 ? "y is" : "ies are"} hidden in player view.
        </p>
      )}
      {editable && (
        <details className="rounded-xl border border-dashed border-line-strong px-5 py-3.5 open:border-solid open:border-line open:bg-surface">
          <summary className="cursor-pointer list-none font-semibold text-accent-ink [&::-webkit-details-marker]:hidden">
            + Add an entry{scope.campaign && <span className="font-normal text-muted"> (to this campaign&apos;s history)</span>}
          </summary>
          <div className="mt-3">
            <EntryForm scope={scope} path={path} entries={entries} />
          </div>
        </details>
      )}
      {editable && tl.removed.length > 0 && (
        <details className="text-[13px] text-muted">
          <summary className="cursor-pointer">Removed entries ({tl.removed.length})</summary>
          <ul className="mt-2 flex flex-col gap-1.5">
            {tl.removed.map((t) => (
              <li key={t.id} className="flex flex-wrap items-center gap-2">
                <span className="line-through">
                  {t.when ? `${t.when}: ` : ""}
                  {t.title}
                </span>
                <ActionForm action={restoreTimelineEntry}>
                  <Where scope={scope} path={path} />
                  <input type="hidden" name="entryId" value={t.id} />
                  <button className="btn btn-xs">Put back</button>
                </ActionForm>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

/** The line between history and play: where the story starts. */
export function StoryStarts({ asOf }: { asOf: string | null }) {
  return (
    <div className="flex items-center gap-3 text-[13px] font-semibold tracking-[0.6px] text-muted uppercase">
      <span className="h-px flex-1 bg-line-strong" />
      <span>
        Story starts{asOf && <span className="normal-case tracking-normal text-ink"> · {asOf}</span>}
      </span>
      <span className="h-px flex-1 bg-line-strong" />
    </div>
  );
}
