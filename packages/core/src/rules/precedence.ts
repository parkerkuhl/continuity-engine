/**
 * Precedence for context assembly (SPEC "Server-enforced rules", Precedence). Proposed pages rank with proposed updates:
 *   1 user edits and rulings
 *   2 campaign sections and confirmed updates
 *   3 world sections
 *   4 proposed updates
 *   5 unverified pages
 * A lower source never hides a higher one, and proposed or unverified material is always labeled.
 */
import type { Campaign, Entity, Ruling, Section, Storage, Update } from "../storage/types";
import { describeFacts, type FactView } from "./facts";

export type Rank = 1 | 2 | 3 | 4 | 5;

export const RANK_NAMES: Record<Rank, string> = {
  1: "user edit or ruling",
  2: "campaign canon",
  3: "world canon",
  4: "proposed",
  5: "unverified",
};

export type ContextItem =
  | { kind: "summary"; rank: Rank; label: string | null; text: string; secret: false }
  | { kind: "section"; rank: Rank; label: string | null; section: Section; layer: "world" | "campaign"; secret: boolean }
  | { kind: "update"; rank: Rank; label: string | null; update: Update; secret: boolean };

export interface EntityContext {
  entity: Entity;
  /** Sorted by rank, highest precedence first. */
  items: ContextItem[];
  /** Confirmed or proposed updates this entity knows about (knowledge rows with it as holder). */
  knows: Update[];
  /** Ids of updates in `items` or `knows` that the PC doesn't know (empty when there is no PC). */
  secretUpdateIds: Set<string>;
  /** Quick facts that apply in this campaign; `secret` ones go in the GM ONLY block. */
  facts: FactView[];
  /** The pages this one sits inside, nearest first (a tavern's city, then its region). */
  parents: Pick<Entity, "id" | "slug" | "name" | "type">[];
  /** With `digest`: the seqs of older updates left out of `items` and `knows` (read_entity shows them all). */
  folded: { updates: number[]; knows: number[] };
  /**
   * Set when get_context sends the page short because this chat already had it in full (SPEC "Short pages"): its
   * sections and the updates from before this chat are left out; these counts say how much.
   */
  short?: { sections: number; updates: number };
}

/**
 * A page this chat has already had in full, cut to what changed since: the summary, plus updates (and what the
 * character knows) logged in this chat's scenes. Sections and older updates are counted, not repeated; the voice
 * card and facts to honor still come in the Before you write block.
 */
export function shortContext(c: EntityContext, chatSceneIds: Set<string>): EntityContext {
  const fresh = (u: Update) => !!u.sceneId && chatSceneIds.has(u.sceneId);
  const items = c.items.filter((i) => i.kind === "summary" || (i.kind === "update" && fresh(i.update)));
  const sections = c.items.filter((i) => i.kind === "section").length;
  const updates = c.items.filter((i) => i.kind === "update" && !fresh(i.update)).length + c.knows.filter((u) => !fresh(u)).length;
  return { ...c, items, knows: c.knows.filter(fresh), folded: { updates: [], knows: [] }, short: { sections, updates: updates + c.folded.updates.length + c.folded.knows.length } };
}

/**
 * In a digest, the newest this many minor updates of each type are kept (per page, and in what a character knows);
 * majors are always kept. Per type, so a run of small new facts never pushes out an injury healing or a new bond.
 */
export const DIGEST_MINOR = 4;

/**
 * Which "current state" an update sets, for a digest: on a page's own list, its newest location and faction-shift
 * update (and, for an item, its newest item update) is the current one, so older ones fold. Anything else, or a
 * list not about one page (what a character knows), folds a state update only behind a newer one about the same pages.
 */
function stateKey(u: Update, subject: Pick<Entity, "type"> | null): string | null {
  if (u.type !== "location" && u.type !== "faction-shift" && u.type !== "item") return null;
  if (!subject) return `${u.type}:${[...u.entityIds].sort().join(",")}`;
  if (u.type === "item") return subject.type === "item" ? u.type : null;
  return subject.type === "character" ? u.type : null;
}

/**
 * The current-state digest of a list of updates (oldest first): state updates behind a newer one of the same kind
 * fold (see `stateKey`); of the rest, every major update, every update parked as a conflict, and the newest
 * DIGEST_MINOR minor ones of each type are kept. Returns the kept ids and the seqs of the rest.
 */
export function digestUpdates(updates: Update[], subject: Pick<Entity, "type"> | null): { keep: Set<string>; folded: number[] } {
  const newest = new Map<string, Update>();
  for (const u of updates) {
    const k = stateKey(u, subject);
    if (k) newest.set(k, u);
  }
  const current = updates.filter((u) => {
    const k = stateKey(u, subject);
    return !k || newest.get(k) === u || !!u.conflictsWith;
  });
  const recentMinor = new Set<string>();
  const byType = new Map<string, Update[]>();
  for (const u of current) if (u.severity === "minor" && !u.conflictsWith) byType.set(u.type, [...(byType.get(u.type) ?? []), u]);
  for (const list of byType.values()) for (const u of list.slice(-DIGEST_MINOR)) recentMinor.add(u.id);
  const keep = new Set(current.filter((u) => u.severity === "major" || !!u.conflictsWith || recentMinor.has(u.id)).map((u) => u.id));
  return { keep, folded: updates.filter((u) => !keep.has(u.id)).map((u) => u.seq) };
}

export function labelFor(rank: Rank, extra?: string): string | null {
  if (rank === 4) return extra ?? "PROPOSED (soft canon, not yet approved)";
  if (rank === 5) return "UNVERIFIED (from an established setting, not yet checked)";
  return null;
}

export const PROPOSED_PAGE = "PROPOSED PAGE (drafted by the GM, not yet approved)";

function sectionRank(section: Section, layer: "world" | "campaign", entity: Entity): Rank {
  if (section.lockedByUser) return 1;
  if (entity.source === "unverified") return 5;
  if (entity.status === "proposed") return 4;
  return layer === "campaign" ? 2 : 3;
}

/** A proposed page's rank-4 items carry the page label rather than the update one. */
function pageLabel(rank: Rank, entity: Entity): string | null {
  return rank === 4 && entity.status === "proposed" ? PROPOSED_PAGE : labelFor(rank);
}

function updateRank(u: Update): Rank {
  if (u.status === "proposed") return 4;
  return u.author === "user" ? 1 : 2;
}

const LIVE = ["confirmed", "proposed"] as const;

/**
 * `pcId` is the PC's entity (from the PC sheet). When it is given, an update the PC isn't listed as
 * knowing is secret (SPEC "Spoiler model": updates whose `knows` list excludes the PC), so it goes in
 * the GM ONLY block. With no PC on the sheet, updates aren't marked secret.
 */
export async function assembleEntityContext(
  storage: Storage,
  campaign: Campaign,
  entity: Entity,
  pcId: string | null = null,
  opts: { digest?: boolean } = {},
): Promise<EntityContext> {
  const items: ContextItem[] = [];

  const summaryRank: Rank =
    entity.source === "ruling" ? 1 : entity.source === "unverified" ? 5 : entity.status === "proposed" ? 4 : entity.campaignId ? 2 : 3;
  if (entity.summary) items.push({ kind: "summary", rank: summaryRank, label: pageLabel(summaryRank, entity), text: entity.summary, secret: false });

  // World and campaign layers, side by side. A campaign section replaces the world section with the same
  // key only when it ranks at least as high; otherwise both are kept so the higher one is never hidden.
  const worldPage = await storage.getPage(entity.id);
  const merged = await storage.getPage(entity.id, { campaignId: campaign.id });
  const world = new Map((worldPage?.sections ?? []).map((s) => [s.key, s]));
  for (const s of merged?.sections ?? []) {
    const layer = s.campaignId ? "campaign" : "world";
    const rank = sectionRank(s, layer, entity);
    items.push({ kind: "section", rank, label: pageLabel(rank, entity), section: s, layer, secret: s.visibility === "secret" });
    const under = layer === "campaign" ? world.get(s.key) : undefined;
    if (under) {
      const underRank = sectionRank(under, "world", entity);
      if (underRank < rank) {
        items.push({ kind: "section", rank: underRank, label: pageLabel(underRank, entity), section: under, layer: "world", secret: under.visibility === "secret" });
      }
    }
  }

  const allUpdates = await storage.listUpdates(campaign.id, { entityId: entity.id, status: [...LIVE] });
  const digest = opts.digest ? digestUpdates(allUpdates, entity) : null;
  const updates = digest ? allUpdates.filter((u) => digest.keep.has(u.id)) : allUpdates;
  for (const u of updates) {
    const rank = updateRank(u);
    const label = labelFor(rank, u.conflictsWith ? "PROPOSED, IN CONFLICT (parked for review; the confirmed fact stands)" : undefined);
    const secret = pcId ? !(await storage.listKnowers("update", u.id)).includes(pcId) : false;
    items.push({ kind: "update", rank, label, update: u, secret });
  }

  items.sort((a, b) => a.rank - b.rank); // stable: keeps page order and seq order within a rank

  let knows: Update[] = [];
  const secretUpdateIds = new Set(items.flatMap((i) => (i.kind === "update" && i.secret ? [i.update.id] : [])));
  const knowerSets = new Map<string, string[]>();
  for (const u of await storage.listUpdates(campaign.id, { status: [...LIVE] })) {
    const knowers = await storage.listKnowers("update", u.id);
    if (!knowers.includes(entity.id)) continue;
    knows.push(u);
    knowerSets.set(u.id, knowers);
  }
  let foldedKnows: number[] = [];
  if (opts.digest) {
    const d = digestUpdates(knows, null);
    foldedKnows = d.folded;
    knows = knows.filter((u) => d.keep.has(u.id));
  }
  for (const u of knows) if (pcId && !knowerSets.get(u.id)!.includes(pcId)) secretUpdateIds.add(u.id);
  const facts = await describeFacts(storage, entity, campaign.id, pcId);
  const parents: EntityContext["parents"] = [];
  const seen = new Set([entity.id]);
  for (let id = entity.parentId; id && !seen.has(id); ) {
    const p = await storage.getEntity(id);
    if (!p || p.status === "rejected") break;
    parents.push({ id: p.id, slug: p.slug, name: p.name, type: p.type });
    seen.add(p.id);
    id = p.parentId;
  }
  return { entity, items, knows, secretUpdateIds, facts, parents, folded: { updates: digest?.folded ?? [], knows: foldedKnows } };
}

/** Rulings rank 1 and are always listed first. */
export function rulingItems(rulings: Ruling[]): { rank: 1; ruling: Ruling }[] {
  return rulings.map((ruling) => ({ rank: 1 as const, ruling }));
}
