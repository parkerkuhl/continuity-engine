/**
 * Timeline entries in an export (SPEC "Timelines"): `worlds/<world-slug>/timeline-entries.md` holds the world's,
 * `campaigns/<campaign-slug>/timeline-entries.md` the campaign's own. One `##` per entry, oldest first; the
 * heading is the title and carries the other fields, pages by slug:
 * `## The Night of No Lights  <!-- {when: Year 201, position: 3, pages: [the-spire]} -->`.
 * `position` is kept as is, so a campaign's entries land back between the same world entries.
 * Removed entries are not exported. (The world's `timeline.md` is the Timeline concept page, a different thing.)
 */
import { z } from "zod";
import { Kebab, Source, Visibility } from "../enums";
import type { Storage, TimelineEntry } from "../storage/types";
import { PageFormatError } from "./entity-page";
import { check, escapeBody, heading, sections, splitOptionalFrontMatter } from "./multi";

export const TIMELINE_FILE = "timeline-entries.md";

const Attrs = z.object({
  when: z.union([z.string(), z.number()]).transform(String).optional(),
  position: z.number(),
  pages: z.array(Kebab).default([]),
  visibility: Visibility.default("public"),
  source: Source.default("canon"),
});

export type TimelinePlan = { title: string; body: string; attrs: z.infer<typeof Attrs> }[];

/** The file for one layer (the world's entries, or one campaign's own), or null when it has none. */
export async function exportTimelineFile(storage: Storage, worldId: string, campaignId: string | null, slugOf: Map<string, string>): Promise<string | null> {
  const own = (await storage.listTimelineEntries(worldId, { campaignId })).filter((t: TimelineEntry) => t.campaignId === campaignId);
  if (!own.length) return null;
  const parts = own.map((t) => {
    const attrs = {
      when: t.when || undefined,
      position: t.position,
      pages: t.entityIds.map((id) => slugOf.get(id)).filter((s): s is string => !!s),
      visibility: t.visibility === "secret" ? "secret" : undefined,
      source: t.source === "canon" ? undefined : t.source,
    };
    return `${heading(t.title.replace(/\s+/g, " "), attrs)}\n${escapeBody(t.bodyMd)}`.trimEnd();
  });
  return `${parts.join("\n\n")}\n`;
}

export function parseTimelineFile(md: string, path: string): TimelinePlan {
  return sections(splitOptionalFrontMatter(md, path).body, path).map((s) => {
    if (!s.title.trim()) throw new PageFormatError(path, "a timeline entry needs a title");
    return { title: s.title.trim(), body: s.body, attrs: check(Attrs, s.attrs, path, `"${s.title}"`) };
  });
}

/** Every page an entry names must exist in the import. */
export function checkTimelinePages(plan: TimelinePlan, known: Set<string>, path: string): void {
  for (const t of plan) for (const p of t.attrs.pages) if (!known.has(p)) throw new PageFormatError(path, `"${t.title}" names page "${p}", which is not in this export`);
}

export async function applyTimeline(
  storage: Storage,
  plan: TimelinePlan,
  where: { worldId: string; campaignId: string | null },
  idOf: Map<string, string>,
  meta: Parameters<Storage["createTimelineEntry"]>[1],
): Promise<void> {
  for (const t of plan) {
    await storage.createTimelineEntry(
      {
        ...where,
        position: t.attrs.position,
        when: t.attrs.when ?? "",
        title: t.title,
        bodyMd: t.body,
        entityIds: t.attrs.pages.map((p) => idOf.get(p)!),
        visibility: t.attrs.visibility,
        source: t.attrs.source,
      },
      meta,
    );
  }
}
