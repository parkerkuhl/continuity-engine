/**
 * Timeline entries in an export (SPEC "Timelines"): `worlds/<world-slug>/timeline-entries.md` holds the world's,
 * `campaigns/<campaign-slug>/timeline-entries.md` the campaign's own. One `##` per entry, oldest first; the
 * heading is the title and carries the other fields, pages by slug:
 * `## The Night of No Lights  <!-- {when: Year 201, position: 3, pages: [the-spire]} -->`.
 * `position` is kept as is, so a campaign's entries land back between the same world entries.
 * Removed entries are not exported. (The world's `timeline.md` is the Timeline concept page, a different thing.)
 * Who knows a secret entry is campaign data, like section knowers: the campaign's file carries `knows` on its own
 * entries and, in its front matter, `world_knows` (world entry position to knower slugs) for the world's.
 */
import { z } from "zod";
import { Kebab, Source, Visibility } from "../enums";
import type { Storage, TimelineEntry } from "../storage/types";
import { PageFormatError, renderFrontMatter } from "./entity-page";
import { check, escapeBody, heading, sections, splitOptionalFrontMatter } from "./multi";

export const TIMELINE_FILE = "timeline-entries.md";

const Attrs = z.object({
  when: z.union([z.string(), z.number()]).transform(String).optional(),
  position: z.number(),
  pages: z.array(Kebab).default([]),
  visibility: Visibility.default("public"),
  source: Source.default("canon"),
  knows: z.array(Kebab).default([]),
});

const FrontMatter = z.object({ world_knows: z.record(z.string(), z.array(Kebab)).default({}) }).strict();

export type TimelinePlan = {
  entries: { title: string; body: string; attrs: z.infer<typeof Attrs> }[];
  /** World entry position (as written) to knower slugs. Campaign files only. */
  worldKnows: Record<string, string[]>;
};

export const EMPTY_TIMELINE: TimelinePlan = { entries: [], worldKnows: {} };

type KnowersOf = (entryId: string) => Promise<string[]>;

/**
 * The file for one layer (the world's entries, or one campaign's own), or null when it has nothing to say.
 * `knowersOf` (campaign export) gives the knower slugs of an entry; the world export leaves knowers out.
 */
export async function exportTimelineFile(
  storage: Storage,
  worldId: string,
  campaignId: string | null,
  slugOf: Map<string, string>,
  knowersOf?: KnowersOf,
): Promise<string | null> {
  const all = await storage.listTimelineEntries(worldId, { campaignId });
  const own = all.filter((t: TimelineEntry) => t.campaignId === campaignId);
  const worldKnows: Record<string, string[]> = {};
  if (knowersOf && campaignId) {
    for (const t of all.filter((x) => !x.campaignId && x.visibility === "secret")) {
      const who = await knowersOf(t.id);
      if (who.length) worldKnows[String(t.position)] = who;
    }
  }
  if (!own.length && !Object.keys(worldKnows).length) return null;
  const parts: string[] = [];
  for (const t of own) {
    const knows = knowersOf && t.visibility === "secret" ? await knowersOf(t.id) : [];
    const attrs = {
      when: t.when || undefined,
      position: t.position,
      pages: t.entityIds.map((id) => slugOf.get(id)).filter((s): s is string => !!s),
      visibility: t.visibility === "secret" ? "secret" : undefined,
      source: t.source === "canon" ? undefined : t.source,
      knows: knows.length ? knows : undefined,
    };
    parts.push(`${heading(t.title.replace(/\s+/g, " "), attrs)}\n${escapeBody(t.bodyMd)}`.trimEnd());
  }
  const fm = Object.keys(worldKnows).length ? renderFrontMatter({ world_knows: worldKnows }) : "";
  return `${fm}${parts.join("\n\n")}${parts.length ? "\n" : ""}`;
}

export function parseTimelineFile(md: string, path: string): TimelinePlan {
  const { data, body } = splitOptionalFrontMatter(md, path);
  const fm = check(FrontMatter, data ?? {}, path);
  const entries = sections(body, path).map((s) => {
    if (!s.title.trim()) throw new PageFormatError(path, "a timeline entry needs a title");
    const attrs = check(Attrs, s.attrs, path, `"${s.title}"`);
    if (attrs.knows.length && attrs.visibility !== "secret") throw new PageFormatError(path, `"${s.title}" has knows but is not secret`);
    return { title: s.title.trim(), body: s.body, attrs };
  });
  for (const k of Object.keys(fm.world_knows)) if (!Number.isFinite(Number(k))) throw new PageFormatError(path, `world_knows: "${k}" is not an entry position`);
  return { entries, worldKnows: fm.world_knows };
}

/**
 * Every page and knower an entry names must exist in the import. `worldSecrets` (campaign files): positions of
 * the world's secret entries, which `world_knows` must point at.
 */
export function checkTimelinePages(plan: TimelinePlan, known: Set<string>, path: string, worldSecrets?: Set<number>): void {
  for (const t of plan.entries) {
    for (const p of t.attrs.pages) if (!known.has(p)) throw new PageFormatError(path, `"${t.title}" names page "${p}", which is not in this export`);
    for (const p of t.attrs.knows) if (!known.has(p)) throw new PageFormatError(path, `"${t.title}" names knower "${p}", which is not in this export`);
  }
  for (const [pos, who] of Object.entries(plan.worldKnows)) {
    if (!worldSecrets?.has(Number(pos))) throw new PageFormatError(path, `world_knows: no secret world entry at position ${pos}`);
    for (const p of who) if (!known.has(p)) throw new PageFormatError(path, `world_knows: knower "${p}" is not in this export`);
  }
}

export async function applyTimeline(
  storage: Storage,
  plan: TimelinePlan,
  where: { worldId: string; campaignId: string | null },
  idOf: Map<string, string>,
  meta: Parameters<Storage["createTimelineEntry"]>[1],
): Promise<void> {
  for (const t of plan.entries) {
    const created = await storage.createTimelineEntry(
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
    if (t.attrs.knows.length) await storage.addTimelineEntryKnowers(created.id, t.attrs.knows.map((p) => idOf.get(p)!), meta);
  }
  const worldKnows = Object.entries(plan.worldKnows);
  if (!worldKnows.length) return;
  const worldEntries = (await storage.listTimelineEntries(where.worldId, { campaignId: null })).filter((t) => !t.campaignId);
  for (const [pos, who] of worldKnows) {
    const entry = worldEntries.find((t) => t.position === Number(pos))!;
    await storage.addTimelineEntryKnowers(entry.id, who.map((p) => idOf.get(p)!), meta);
  }
}

/** Positions of a world's secret entries: from a world plan's file, or from storage. */
export function secretPositions(entries: { position: number; visibility: string; removed?: boolean }[]): Set<number> {
  return new Set(entries.filter((t) => t.visibility === "secret" && !t.removed).map((t) => t.position));
}
