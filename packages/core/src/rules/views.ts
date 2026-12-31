/**
 * Read models for the web app (SPEC "Web app screens" and "Spoiler model").
 * Everything here reads through the Storage interface; writes stay on RulesEngine.
 *
 * Player view (spoilers off) shows public sections, plus the secret sections and the updates
 * the PC knows (knowledge rows with the PC as holder), and no GM notes. GM view shows everything.
 */
import type { Campaign, Chapter, Entity, GmNote, PcSheet, Ruling, Scene, Section, Thread, TimelineEntry, Update, Version, VoiceAnchor, World } from "../storage/types";
import { slugify } from "../slug";
import { mentions } from "../autolink";
import { FACT_FIELDS, type FactField } from "../enums";
import { describeFacts, type FactView } from "./facts";
import { TIMELINE_SLUG, timelineLines } from "./timeline";
import { TO_PC_HEADING, TO_PC_KEY, findToPcSection, isToPcKey, type GmHealth, type RulesEngine } from "./engine";
import { GLOSSARY_SLUG, glossaryTerms, sortTerms, type GlossaryTerm } from "./glossary";

export interface Scope {
  world: World;
  campaign: Campaign | null;
  /** Spoilers on means GM view. A campaign keeps its own toggle; world-only screens pass it in. */
  spoilers: boolean;
  /** The PC's page, for the player view's "what the PC knows". */
  pc: Entity | null;
}

export interface UpdateView {
  update: Update;
  entities: Pick<Entity, "id" | "slug" | "name">[];
  knows: Pick<Entity, "id" | "slug" | "name">[];
  /** What a parked update clashes with, in words. */
  conflict: string | null;
  /** The same, split for a side-by-side view: what it clashes with, and that text. */
  conflictWith: { label: string; body: string } | null;
  /** Each tag's type: "time" for ch-NN, else the tagged entity's type ("other" if it no longer resolves). */
  tagTypes: { tag: string; type: Entity["type"] | "time" | "other" }[];
  /** Review queue only (UX review #22): whether the PC knows it, when it was written, and its scene. */
  pcKnows?: boolean;
  at?: string | null;
  scene?: ReviewScene | null;
}

/** The scene an update came from, as the review queue groups and labels it. */
export interface ReviewScene {
  id: string;
  chapter: number;
  number: number;
  place: Pick<Entity, "id" | "slug" | "name"> | null;
  summary: string;
}

/**
 * The standard outline of a page, by type. It is a display aid only: a page may have any sections,
 * and an outline slot the page lacks shows as empty, ready to write. Keys are slugified headings.
 */
export const OUTLINES: Record<Entity["type"], string[]> = {
  character: ["Background", "Appearance", "Personality", "Voice", "Wants", "Relationships", "Inventory"],
  place: ["Description", "History", "Notable people", "Dangers"],
  faction: ["Overview", "Goals", "Leadership", "Members", "Resources", "Rivals"],
  item: ["Description", "History", "Properties", "Current holder"],
  event: ["What happened", "Causes", "Who was involved", "Aftermath"],
  concept: ["Overview", "Details"],
  rule: ["Rule", "How it is applied"],
};

type Ref = Pick<Entity, "id" | "slug" | "name">;

/** What play has recorded about one entity in a campaign, for the entity page. */
export interface EntityProfile {
  /** Outline slots in order; `section` is null where the page has nothing under that heading yet. */
  outline: { key: string; heading: string; sectionId: string | null }[];
  /** Relationship updates that name this entity together with others. */
  relationships: { other: Ref; update: Update }[];
  /** Other entities present in the same logged scenes, most often first. */
  appearsWith: { other: Ref; scenes: number }[];
  /** Item updates that touch this entity. */
  items: Update[];
  /** Updates this entity is recorded as knowing (player view: only those the PC also knows). */
  knows: Update[];
  /** Logged scenes this entity was present in, or that took place here. */
  scenes: (Pick<Scene, "id" | "chapter" | "number" | "summaryMd"> & { place: Ref | null })[];
  /** Campaign threads tagged with this entity. */
  threads: Thread[];
  /** The PC sheet, when this entity is the PC. */
  pcSheet: PcSheet | null;
}

/** Who last wrote something, when, and in which scene (UX review #3). Read from `versions`. */
export interface Provenance {
  versionId: string;
  author: Version["author"];
  at: string;
  /** The scene in play when the GM made the change (the last one started at or before it), in a campaign. */
  scene: { chapter: number; number: number } | null;
}

/** An AI page edit made during play that the user hasn't reviewed yet (UX review #4). */
export interface PageChange {
  /** Every unreviewed AI version of this section or summary, oldest first. Keep marks them all reviewed. */
  versionIds: string[];
  /** The first of them: Undo restores the text from before it. */
  undoVersionId: string;
  entity: Pick<Entity, "id" | "slug" | "name">;
  /** The section's id, or null for the page's Current state. */
  sectionId: string | null;
  heading: string;
  before: string;
  after: string;
  at: string;
  scene: { chapter: number; number: number } | null;
}

export interface EntityView {
  page: Entity & { sections: (Section & { knownByPc: boolean; latest: Provenance | null })[] };
  /** The last change to the Current state (summary). */
  summaryLatest: Provenance | null;
  /** How many sections the player view left out. */
  hiddenSections: number;
  updates: UpdateView[];
  hiddenUpdates: number;
  /** Newest first: the entity's own versions, its sections', and what the user did to its updates. */
  history: (Version & { label: string; restorable: boolean; scene: { chapter: number; number: number } | null })[];
  profile: EntityProfile;
  /** Quick facts: the type's fields, the facts this view may show, and how many secret ones it left out. */
  facts: { fields: readonly FactField[]; shown: FactView[]; hidden: number; hiddenFields: string[] };
  /** Nested pages (SPEC "Nested pages"): the pages above this one, nearest first, and the pages directly inside it. */
  parents: PageRef[];
  children: PageRef[];
}

/** A summary's first line as plain text: `[[Page|text]]` reads as text and `[[Page]]` as Page. */
export const plainLine = (md: string) => (md.split("\n")[0] ?? "").replace(/\[\[([^\]|\n]+)\|([^\]\n]+)\]\]/g, "$2").replace(/\[\[([^\]\n]+)\]\]/g, "$1").trim();

export type PageRef = Pick<Entity, "id" | "slug" | "name" | "type" | "status">;
const pageRef = (e: Entity): PageRef => ({ id: e.id, slug: e.slug, name: e.name, type: e.type, status: e.status });

export interface Dashboard {
  campaign: Campaign;
  voiceAnchor: VoiceAnchor | null;
  pcSheet: PcSheet | null;
  openThreads: Thread[];
  resolvedThreads: Thread[];
  chapters: Chapter[];
  rulings: Ruling[];
  reviewCount: number;
  /** What the player view leaves out right now (all zero with spoilers on). */
  hidden: { gmNotes: number; secretSections: number; updates: number };
}

const summaryOf = (v: unknown): string => (v && typeof v === "object" && typeof (v as { summary?: unknown }).summary === "string" ? (v as { summary: string }).summary : "");
const bodyOf = (v: unknown): string => (v && typeof v === "object" && typeof (v as { bodyMd?: unknown }).bodyMd === "string" ? (v as { bodyMd: string }).bodyMd : "");

/** One timeline entry as a screen shows it: the row, its linked pages, and its layer. */
export interface TimelineEntryView {
  entry: TimelineEntry;
  entities: Ref[];
  /** A campaign's own entry (its addition to world history), not the world's. */
  campaignLayer: boolean;
  /** A secret entry the PC has learned in play (so the player view shows it). */
  knownByPc: boolean;
  /** Who in the story knows a secret entry. GM view only; empty in the player view. */
  knows: Ref[];
}

/** The world timeline (SPEC "Timelines"): world history entries in order, then the moment the story starts. */
export interface WorldTimeline {
  /** The world's Timeline page, if any: its summary is shown as the timeline's intro. */
  page: Pick<Entity, "id" | "slug" | "name" | "summary"> | null;
  entries: TimelineEntryView[];
  /** Secret entries the player view left out (the PC hasn't learned them). */
  hidden: number;
  /** Dated lines on the Timeline page ("- **Year 201**: ...") that could become entries; only while there are no entries. */
  pageLines: number;
  /** Event pages in this scope that no entry links yet. */
  unplacedEvents: Pick<Entity, "id" | "slug" | "name" | "summary">[];
  /** Where the story starts: the campaign's as-of moment, else the world's. */
  asOf: string | null;
  /** Entries taken off the timeline, newest first, so they can be put back (player view: public ones only). */
  removed: TimelineEntry[];
}

export interface TimelineScene {
  id: string;
  number: number;
  place: Ref | null;
  present: Ref[];
  summary: string;
  logged: boolean;
  updates: UpdateView[];
}

/** One chapter of a campaign timeline: its scenes in order, then saved updates that belong to no scene. */
export interface TimelineChapter {
  number: number;
  title: string | null;
  summary: string;
  closed: boolean;
  scenes: TimelineScene[];
  loose: UpdateView[];
}

export interface CampaignTimeline {
  /** World history (the world's entries and this campaign's own), shown as "Before the story". */
  world: WorldTimeline;
  /** Oldest first. */
  chapters: TimelineChapter[];
  /** Updates the player view left out. */
  hiddenUpdates: number;
  /** The last logged scene, for a "latest scene" jump. */
  latest: { chapter: number; number: number; id: string } | null;
}

/** One row of the Cast page: a character the PC has met (or has a To the PC label for), with play's latest on them. */
export interface CastRow {
  entity: Pick<Entity, "id" | "slug" | "name" | "summary">;
  toPc: string | null;
  /** Logged scenes this character was present in (with the PC, when the campaign has one). */
  scenes: number;
  firstSeen: { chapter: number; number: number } | null;
  lastSeen: { chapter: number; number: number } | null;
  /** The newest status-change or death update about them the view may show. */
  latestStatus: Pick<Update, "id" | "type" | "bodyMd" | "chapter"> | null;
  /** Quick facts the view may show (faction, stance and status among them). */
  facts: FactView[];
}

/** The top of a world's wiki (SPEC "World home"). */
export interface WorldHome {
  world: World;
  asOf: string | null;
  counts: { type: Entity["type"]; n: number }[];
  campaigns: Campaign[];
  /** The last few timeline entries the view may show, oldest first. */
  latestEntries: TimelineEntry[];
  proposedPages: number;
}

/** A page that names another page in text the view may show. */
export interface Mention {
  entity: Pick<Entity, "id" | "slug" | "name" | "type">;
  /** Where on that page: "Current state" for the summary, else the section heading. */
  where: string;
}

export const TYPE_ORDER: Entity["type"][] = ["character", "place", "faction", "item", "event", "concept", "rule"];

export class WebViews {
  constructor(readonly engine: RulesEngine) {}

  private get storage() {
    return this.engine.storage;
  }

  async scope(input: { worldId: string; campaignId?: string | null; spoilers?: boolean }): Promise<Scope | null> {
    const world = await this.storage.getWorld(input.worldId);
    if (!world) return null;
    const campaign = input.campaignId ? await this.storage.getCampaign(input.campaignId) : null;
    if (input.campaignId && (!campaign || campaign.worldId !== world.id)) return null;
    return {
      world,
      campaign,
      spoilers: input.spoilers ?? campaign?.spoilersOn ?? false,
      pc: campaign ? await this.engine.pcEntity(campaign) : null,
    };
  }

  async home(): Promise<{ world: World; campaigns: Campaign[]; entityCount: number }[]> {
    const rows = await this.engine.listWorlds();
    return Promise.all(rows.map(async (r) => ({ ...r, entityCount: (await this.storage.listEntities(r.world.id)).length })));
  }

  /** Entities grouped by type, optionally narrowed by full-text search and source. */
  async wiki(scope: Scope, filter: { query?: string; source?: Entity["source"] } = {}) {
    const campaignId = scope.campaign?.id ?? null;
    let rows: { entity: Entity; line: string }[];
    if (filter.query?.trim()) {
      rows = await this.engine.searchPages({ worldId: scope.world.id, campaignId, query: filter.query, view: scope.spoilers ? "gm" : "player" });
    } else {
      rows = (await this.storage.listEntities(scope.world.id, { campaignId })).map((e) => ({ entity: e, line: plainLine(e.summary) }));
    }
    if (filter.source) rows = rows.filter((r) => r.entity.source === filter.source);
    rows = rows.map((r) => ({ ...r, line: unescapeQuotes(r.line) }));
    const withPc = await Promise.all(
      rows.map(async (r) => ({ ...r, toPc: await this.toPc(scope, r.entity), match: filter.query?.trim() ? await this.whyMatched(scope, r.entity, filter.query) : null })),
    );
    return TYPE_ORDER.map((type) => ({ type, entities: withPc.filter((r) => r.entity.type === type).sort((a, b) => a.entity.name.localeCompare(b.entity.name)) })).filter(
      (g) => g.entities.length,
    );
  }

  /**
   * Why a search hit matched, when its name doesn't say so (UX review #11): the alias that matched, or a short
   * snippet of the section that did. Only text the current view may show is used.
   */
  async whyMatched(scope: Scope, e: Entity, query: string): Promise<{ alias: string } | { section: string; snippet: string } | null> {
    const terms = query.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
    if (!terms.length) return null;
    const has = (text: string) => {
      const words = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
      return terms.every((t) => words.some((w) => w.startsWith(t)));
    };
    if (has(e.name)) return null;
    const alias = e.aliases.find(has);
    if (alias) return { alias };
    if (has(e.summary)) return null;
    const page = await this.storage.getPage(e.id, { campaignId: scope.campaign?.id ?? null });
    for (const sec of page?.sections ?? []) {
      if (!scope.spoilers && sec.visibility === "secret" && !(await this.pcKnows(scope, "section", sec.id))) continue;
      const lower = sec.bodyMd.toLowerCase();
      const at = lower.search(new RegExp(`(?<![\\p{L}\\p{N}])${terms[0]!.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "u"));
      if (at < 0) continue;
      const from = Math.max(0, at - 50);
      const text = sec.bodyMd.slice(from, at + 90).replace(/\s+/g, " ").replace(/[#*_`>]/g, "").trim();
      return { section: sec.heading, snippet: `${from > 0 ? "…" : ""}${text}${at + 90 < sec.bodyMd.length ? "…" : ""}` };
    }
    return null;
  }

  /** A character's "To the PC" line in this campaign, or null (no campaign, not a character, no line, or hidden in the player view). */
  async toPc(scope: Scope, e: Entity): Promise<string | null> {
    if (!scope.campaign || e.type !== "character" || e.id === scope.pc?.id) return null;
    const page = await this.storage.getPage(e.id, { campaignId: scope.campaign.id });
    const s = page && findToPcSection(page.sections);
    if (!s) return null;
    if (!scope.spoilers && s.visibility === "secret" && !(await this.pcKnows(scope, "section", s.id))) return null;
    return toPcLabel(s.bodyMd);
  }

  private async pcKnows(scope: Scope, target: "update" | "section", id: string): Promise<boolean> {
    if (!scope.pc) return false;
    return (await this.storage.listKnowers(target, id)).includes(scope.pc.id);
  }

  private async describe(ids: string[]): Promise<Pick<Entity, "id" | "slug" | "name">[]> {
    const out = [];
    for (const id of ids) {
      const e = await this.storage.getEntity(id);
      if (e) out.push({ id: e.id, slug: e.slug, name: e.name });
    }
    return out;
  }

  async updateView(u: Update): Promise<UpdateView> {
    let conflict: string | null = null;
    let conflictWith: UpdateView["conflictWith"] = null;
    if (u.conflictsWith) {
      if (u.conflictsWith.type === "update") {
        const other = await this.storage.getUpdate(u.conflictsWith.id);
        conflict = other ? `Clashes with update #${other.seq} (${other.status}): ${other.bodyMd}` : "Clashes with another update.";
        if (other) conflictWith = { label: `Update #${other.seq} (${other.status})`, body: other.bodyMd };
      } else {
        const sec = await this.storage.getSection(u.conflictsWith.id);
        conflict = sec ? `Would change the locked section "${sec.heading}": ${sec.bodyMd}` : "Would change a locked section.";
        if (sec) conflictWith = { label: `Your locked section "${sec.heading}"`, body: sec.bodyMd };
      }
    }
    const campaign = await this.storage.getCampaign(u.campaignId);
    const tagTypes: UpdateView["tagTypes"] = [];
    for (const tag of u.tags) {
      if (/^ch-\d+$/.test(tag)) tagTypes.push({ tag, type: "time" });
      else {
        const e = campaign ? await this.storage.getEntityBySlug(campaign.worldId, tag) : null;
        tagTypes.push({ tag, type: e ? e.type : "other" });
      }
    }
    return { update: u, entities: await this.describe(u.entityIds), knows: await this.describe(await this.storage.listKnowers("update", u.id)), conflict, conflictWith, tagTypes };
  }

  /** Updates the current view may show: all of them in GM view, only what the PC knows in player view. */
  private async visibleUpdates(scope: Scope, updates: Update[]): Promise<{ shown: Update[]; hidden: number }> {
    if (scope.spoilers) return { shown: updates, hidden: 0 };
    const shown = [];
    for (const u of updates) if (await this.pcKnows(scope, "update", u.id)) shown.push(u);
    return { shown, hidden: updates.length - shown.length };
  }

  /**
   * A page reference from a URL that isn't a slug (UX review #26): an alias or name resolves to the page's
   * slug; otherwise the closest pages in this scope, for a "did you mean" list.
   */
  async lookup(scope: Scope, ref: string): Promise<{ slug: string } | { suggestions: Pick<Entity, "slug" | "name">[] }> {
    const r = await this.storage.resolveEntity(scope.world.id, ref.replace(/-/g, " "), { campaignId: scope.campaign?.id ?? null });
    const visible = (e: Entity) => !e.campaignId || e.campaignId === scope.campaign?.id;
    if (r.status === "resolved" && visible(r.entity)) return { slug: r.entity.slug };
    const list = r.status === "ambiguous" ? r.candidates : r.status === "unknown" ? r.suggestions : [];
    return { suggestions: list.filter(visible).slice(0, 5).map((e) => ({ slug: e.slug, name: e.name })) };
  }

  async entity(scope: Scope, slug: string): Promise<EntityView | null> {
    const e = await this.storage.getEntityBySlug(scope.world.id, slug);
    if (!e) return null;
    if (e.campaignId && e.campaignId !== scope.campaign?.id) return null;
    const page = (await this.storage.getPage(e.id, { campaignId: scope.campaign?.id ?? null }))!;
    const sceneAt = await this.sceneFinder(scope);
    const prov = (v: Version | undefined): Provenance | null => (v ? { versionId: v.id, author: v.author, at: v.createdAt, scene: v.author === "ai" ? sceneAt(v.createdAt) : null } : null);
    const newest = (vs: Version[]) => vs.reduce<Version | undefined>((m, v) => (!m || v.createdAt >= m.createdAt ? v : m), undefined);
    const sections = [];
    let hiddenSections = 0;
    const history: EntityView["history"] = [];
    for (const s of page.sections) {
      const knownByPc = s.visibility === "secret" && (await this.pcKnows(scope, "section", s.id));
      if (!scope.spoilers && s.visibility === "secret" && !knownByPc) {
        hiddenSections++;
        continue;
      }
      const vs = await this.storage.listVersions({ objectType: "section", objectId: s.id });
      sections.push({ ...s, knownByPc, latest: prov(newest(vs)) });
      for (const v of vs) history.push({ ...v, label: `Section "${s.heading}"`, restorable: v.after !== null, scene: v.author === "ai" ? sceneAt(v.createdAt) : null });
    }
    let updates: UpdateView[] = [];
    let hiddenUpdates = 0;
    if (scope.campaign) {
      const all = (await this.storage.listUpdates(scope.campaign.id, { entityId: e.id })).reverse();
      const v = await this.visibleUpdates(scope, all);
      updates = await Promise.all(v.shown.map((u) => this.updateView(u)));
      hiddenUpdates = v.hidden;
    }
    if (updates.length) {
      const seqOf = new Map(updates.map((u) => [u.update.id, u.update.seq]));
      for (const v of await this.storage.listVersions({ objectType: "update", author: "user" })) {
        const seq = seqOf.get(v.objectId);
        // Undo and Bring back live on the Updates tab, because they also settle the update this one replaced.
        if (seq !== undefined) history.push({ ...v, label: `Update #${seq}`, restorable: false, scene: null });
      }
    }
    const pageVersions = await this.storage.listVersions({ objectType: "entity", objectId: e.id });
    for (const v of pageVersions) history.push({ ...v, label: "Page", restorable: v.after !== null, scene: v.author === "ai" ? sceneAt(v.createdAt) : null });
    history.sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
    const summaryLatest = prov(newest(pageVersions.filter((v) => summaryOf(v.before) !== summaryOf(v.after))));
    const profile = await this.profile(scope, e, page.sections, sections);
    const allFacts = await describeFacts(this.storage, e, scope.campaign?.id ?? null, scope.pc?.id ?? null);
    const shownFacts = scope.spoilers ? allFacts : allFacts.filter((f) => !f.secret);
    const hiddenFields = allFacts.filter((f) => !shownFacts.includes(f)).map((f) => f.fact.field);
    const facts = { fields: FACT_FIELDS[e.type], shown: shownFacts, hidden: hiddenFields.length, hiddenFields };
    const parents = (await this.engine.parentChain(e)).filter((p) => !p.campaignId || p.campaignId === scope.campaign?.id).map(pageRef);
    const children = (await this.storage.listEntities(scope.world.id, { campaignId: scope.campaign?.id ?? null }))
      .filter((c) => c.parentId === e.id)
      .sort((a, b) => a.name.localeCompare(b.name))
      .map(pageRef);
    return { page: { ...page, sections }, summaryLatest, hiddenSections, updates, hiddenUpdates, history, profile, facts, parents, children };
  }

  /**
   * The Glossary screen (SPEC "Web app screens"): the world's Glossary page terms A to Z, with this campaign's
   * sections in a campaign. Player view: terms in secret sections show only once the PC knows the section.
   */
  async glossary(scope: Scope): Promise<{ page: PageRef | null; terms: GlossaryTerm[]; hidden: number }> {
    const e = await this.storage.getEntityBySlug(scope.world.id, GLOSSARY_SLUG);
    if (!e || e.status === "rejected" || (e.campaignId && e.campaignId !== scope.campaign?.id)) return { page: null, terms: [], hidden: 0 };
    const page = (await this.storage.getPage(e.id, { campaignId: scope.campaign?.id ?? null }))!;
    const shown = [];
    for (const sec of page.sections) {
      if (!scope.spoilers && sec.visibility === "secret" && !(await this.pcKnows(scope, "section", sec.id))) continue;
      shown.push(sec);
    }
    const all = glossaryTerms(page.sections);
    const terms = sortTerms(glossaryTerms(shown));
    return { page: pageRef(e), terms, hidden: all.length - terms.length };
  }

  /** Finds the scene in play at a moment: the campaign's last scene started at or before it. */
  private async sceneFinder(scope: Scope): Promise<(at: string) => { chapter: number; number: number } | null> {
    if (!scope.campaign) return () => null;
    const scenes = (await this.storage.listScenes(scope.campaign.id)).sort((a, b) => (a.startedAt < b.startedAt ? -1 : 1));
    return (at) => {
      let hit: Scene | undefined;
      for (const sc of scenes) if (sc.startedAt <= at) hit = sc;
      return hit ? { chapter: hit.chapter, number: hit.number } : null;
    };
  }

  /**
   * Page edits the GM made during play in this campaign that the user hasn't reviewed (UX review #4): AI versions
   * newer than `since` and not in `kept`, on sections and summaries the view shows, whose newest version is still
   * the GM's (an Undo or a later edit by the user takes it off the list). One row per section, newest first.
   */
  async pageChanges(scope: Scope, opts: { since?: string | null; kept?: string[] } = {}): Promise<PageChange[]> {
    if (!scope.campaign) return [];
    const kept = new Set(opts.kept ?? []);
    const prefix = `edit_entity in campaign "${scope.campaign.name}"`;
    const fresh = (await this.storage.listVersions({ author: "ai", ...(opts.since && { since: opts.since }) })).filter(
      (v) => (v.objectType === "section" || v.objectType === "entity") && v.reason?.startsWith(prefix) && !kept.has(v.id) && (!opts.since || v.createdAt > opts.since),
    );
    const byObject = new Map<string, Version[]>();
    for (const v of fresh) {
      if (v.objectType === "entity" && summaryOf(v.before) === summaryOf(v.after)) continue;
      byObject.set(v.objectId, [...(byObject.get(v.objectId) ?? []), v]);
    }
    const sceneAt = await this.sceneFinder(scope);
    const out: PageChange[] = [];
    for (const [objectId, list] of byObject) {
      list.sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1));
      const first = list[0]!;
      const last = list[list.length - 1]!;
      const all = await this.storage.listVersions({ objectType: first.objectType, objectId });
      const newest = all.reduce((m, v) => (v.createdAt >= m.createdAt ? v : m), all[0]!);
      if (newest.author !== "ai") continue;
      let entity: Entity | null;
      let sectionId: string | null = null;
      let heading = "Current state";
      let before: string;
      let after: string;
      if (first.objectType === "section") {
        const sec = (last.after ?? last.before) as Section;
        entity = await this.storage.getEntity(sec.entityId);
        if (!entity) continue;
        // "To the PC" labels are short bookkeeping the GM backfills; they show on every card and aren't page prose.
        if (isToPcKey(sec.key)) continue;
        if (sec.visibility === "secret" && !scope.spoilers && !(await this.pcKnows(scope, "section", objectId))) continue;
        sectionId = objectId;
        heading = sec.heading;
        before = bodyOf(first.before);
        after = bodyOf(last.after);
      } else {
        entity = await this.storage.getEntity(objectId);
        if (!entity) continue;
        before = summaryOf(first.before);
        after = summaryOf(last.after);
      }
      if (entity.status === "rejected" || (entity.campaignId && entity.campaignId !== scope.campaign.id) || entity.worldId !== scope.world.id) continue;
      if (before === after) continue;
      out.push({
        versionIds: list.map((v) => v.id),
        undoVersionId: first.id,
        entity: { id: entity.id, slug: entity.slug, name: entity.name },
        sectionId,
        heading,
        before,
        after,
        at: last.createdAt,
        scene: sceneAt(last.createdAt),
      });
    }
    return out.sort((a, b) => (a.at < b.at ? 1 : -1));
  }

  private async profile(scope: Scope, e: Entity, all: Section[], shown: Section[]): Promise<EntityProfile> {
    // A secret section the view hides still fills its outline slot, so the slot isn't offered as empty.
    // In a campaign, a character other than the PC also has a "To the PC" slot, first, written in the campaign layer.
    const headings = scope.campaign && e.type === "character" && e.id !== scope.pc?.id ? [TO_PC_HEADING, ...OUTLINES[e.type]] : OUTLINES[e.type];
    const outline = headings.map((heading) => {
      const key = slugify(heading);
      const sec = key === TO_PC_KEY ? findToPcSection(all) : all.find((s) => s.key === key);
      return { key, heading, sectionId: sec && shown.some((x) => x.id === sec.id) ? sec.id : sec ? "hidden" : null };
    });
    const empty: EntityProfile = { outline, relationships: [], appearsWith: [], items: [], knows: [], scenes: [], threads: [], pcSheet: null };
    const c = scope.campaign;
    if (!c) return empty;

    const refs = new Map<string, Ref | null>();
    const ref = async (id: string) => {
      if (!refs.has(id)) {
        const x = await this.storage.getEntity(id);
        refs.set(id, x ? { id: x.id, slug: x.slug, name: x.name } : null);
      }
      return refs.get(id)!;
    };
    const live = (u: Update) => u.status === "proposed" || u.status === "confirmed";

    const mine = (await this.visibleUpdates(scope, (await this.storage.listUpdates(c.id, { entityId: e.id })).filter(live))).shown;
    const relationships: EntityProfile["relationships"] = [];
    for (const u of mine.filter((x) => x.type === "relationship")) {
      for (const id of u.entityIds) {
        if (id === e.id) continue;
        const other = await ref(id);
        if (other) relationships.push({ other, update: u });
      }
    }
    const items = mine.filter((u) => u.type === "item");

    const knows: Update[] = [];
    const every = (await this.visibleUpdates(scope, (await this.storage.listUpdates(c.id)).filter(live))).shown;
    for (const u of every) if ((await this.storage.listKnowers("update", u.id)).includes(e.id)) knows.push(u);

    const scenes: EntityProfile["scenes"] = [];
    const together = new Map<string, number>();
    for (const sc of await this.storage.listScenes(c.id)) {
      if (!sc.loggedAt) continue;
      if (!sc.presentEntityIds.includes(e.id) && sc.placeEntityId !== e.id) continue;
      scenes.push({ id: sc.id, chapter: sc.chapter, number: sc.number, summaryMd: sc.summaryMd, place: sc.placeEntityId ? await ref(sc.placeEntityId) : null });
      if (sc.presentEntityIds.includes(e.id)) for (const id of sc.presentEntityIds) if (id !== e.id) together.set(id, (together.get(id) ?? 0) + 1);
    }
    const appearsWith: EntityProfile["appearsWith"] = [];
    for (const [id, n] of [...together].sort((a, b) => b[1] - a[1])) {
      const other = await ref(id);
      if (other) appearsWith.push({ other, scenes: n });
    }

    const threads = (await this.storage.listThreads(c.id)).filter((t) => t.tags.includes(e.slug));
    const pcSheet = scope.pc?.id === e.id ? await this.storage.getPcSheet(c.id) : null;
    return { outline, relationships, appearsWith, items, knows, scenes: scenes.reverse(), threads, pcSheet };
  }

  /** The review queue: proposed updates, conflicts first. Player view leaves out what the PC doesn't know. */
  async reviewQueue(scope: Scope): Promise<{ items: UpdateView[]; hidden: number }> {
    if (!scope.campaign) return { items: [], hidden: 0 };
    const v = await this.visibleUpdates(scope, await this.engine.reviewQueue(scope.campaign.id));
    const scenes = new Map<string, ReviewScene>();
    for (const sc of await this.storage.listScenes(scope.campaign.id)) {
      const place = sc.placeEntityId ? (await this.describe([sc.placeEntityId]))[0] ?? null : null;
      scenes.set(sc.id, { id: sc.id, chapter: sc.chapter, number: sc.number, place, summary: sc.summaryMd });
    }
    const items = await Promise.all(
      v.shown.map(async (u) => ({
        ...(await this.updateView(u)),
        pcKnows: await this.pcKnows(scope, "update", u.id),
        at: (await this.storage.listVersions({ objectType: "update", objectId: u.id }))[0]?.createdAt ?? null,
        scene: (u.sceneId && scenes.get(u.sceneId)) || null,
      })),
    );
    return { items, hidden: v.hidden };
  }

  /** Approve every update of one scene this view shows, skipping parked conflicts (UX review #23). */
  async approveVisibleScene(scope: Scope, sceneId: string): Promise<Update[]> {
    const { items } = await this.reviewQueue(scope);
    const out = [];
    for (const i of items.filter((x) => x.update.sceneId === sceneId && !x.update.conflictsWith)) {
      const r = await this.engine.approveUpdate(i.update.id);
      if (r.ok) out.push(r.value);
    }
    return out;
  }

  /** Pages Claude drafted that wait for approval: the world's own, plus this campaign's. Oldest layer first. */
  async pageQueue(scope: Scope): Promise<{ entity: Entity; line: string; sections: number }[]> {
    const out = [];
    for (const entity of await this.engine.proposedPages(scope.world.id, scope.campaign?.id ?? null)) {
      const page = await this.storage.getPage(entity.id, { campaignId: scope.campaign?.id ?? null });
      // The player view counts only public sections, so the count never hints that a page has a secret.
      const sections = (page?.sections ?? []).filter((s) => scope.spoilers || s.visibility === "public").length;
      out.push({ entity, line: plainLine(entity.summary), sections });
    }
    return out;
  }

  /** Bulk-approve the minor updates this view shows (never a parked conflict). */
  async approveVisibleMinor(scope: Scope): Promise<Update[]> {
    const { items } = await this.reviewQueue(scope);
    const out = [];
    for (const i of items.filter((x) => x.update.severity === "minor" && !x.update.conflictsWith)) {
      const r = await this.engine.approveUpdate(i.update.id);
      if (r.ok) out.push(r.value);
    }
    return out;
  }

  async dashboard(scope: Scope): Promise<Dashboard | null> {
    const c = scope.campaign;
    if (!c) return null;
    const threads = await this.storage.listThreads(c.id);
    const hidden = { gmNotes: 0, secretSections: 0, updates: 0 };
    if (!scope.spoilers) {
      hidden.gmNotes = (await this.storage.listGmNotes(c.id)).length;
      hidden.updates = (await this.visibleUpdates(scope, await this.storage.listUpdates(c.id))).hidden;
      for (const e of await this.storage.listEntities(c.worldId, { campaignId: c.id })) {
        const page = await this.storage.getPage(e.id, { campaignId: c.id });
        for (const s of page?.sections ?? []) if (s.visibility === "secret" && !(await this.pcKnows(scope, "section", s.id))) hidden.secretSections++;
      }
    }
    return {
      campaign: c,
      voiceAnchor: await this.storage.getVoiceAnchor(c.id),
      pcSheet: await this.storage.getPcSheet(c.id),
      openThreads: threads.filter((t) => t.state === "open"),
      resolvedThreads: threads.filter((t) => t.state === "resolved"),
      chapters: await this.storage.listChapters(c.id),
      rulings: await this.storage.listRulings(c.worldId, c.id),
      reviewCount: (await this.reviewQueue(scope)).items.length + (await this.pageQueue(scope)).length,
      hidden,
    };
  }

  /** The world timeline (SPEC "Timelines"): world entries plus this campaign's own, by position, with the player view applied. */
  async worldTimeline(scope: Scope): Promise<WorldTimeline> {
    const campaignId = scope.campaign?.id ?? null;
    const asOf = scope.campaign?.asOfStoryTime ?? scope.world.asOfStoryTime ?? null;
    const all = await this.storage.listTimelineEntries(scope.world.id, { campaignId });
    // Who knows a secret entry. Only this scope's characters count (another campaign's PC may know a world entry).
    const inScope = new Set((await this.storage.listEntities(scope.world.id, { campaignId })).map((e) => e.id));
    const knowersOf = async (id: string) => (await this.storage.listKnowers("timeline_entry", id)).filter((k) => inScope.has(k));
    const entries: TimelineEntryView[] = [];
    for (const t of all) {
      const knows = t.visibility === "secret" ? await knowersOf(t.id) : [];
      const knownByPc = !!scope.pc && knows.includes(scope.pc.id);
      if (!scope.spoilers && t.visibility === "secret" && !knownByPc) continue;
      entries.push({ entry: t, entities: await this.describe(t.entityIds), campaignLayer: !!t.campaignId, knownByPc, knows: scope.spoilers ? await this.describe(knows) : [] });
    }
    const linked = new Set(all.flatMap((t) => t.entityIds));
    const unplacedEvents = (await this.storage.listEntities(scope.world.id, { campaignId }))
      .filter((e) => e.type === "event" && !linked.has(e.id))
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((e) => ({ id: e.id, slug: e.slug, name: e.name, summary: e.summary }));
    const e = await this.storage.getEntityBySlug(scope.world.id, TIMELINE_SLUG);
    const pageOk = e && e.status !== "rejected" && (!e.campaignId || e.campaignId === campaignId);
    let pageLines = 0;
    if (pageOk && !all.length) {
      const page = await this.storage.getPage(e.id, { campaignId });
      for (const sec of page?.sections ?? []) if (scope.spoilers || sec.visibility === "public") pageLines += timelineLines(sec.bodyMd).entries.length;
    }
    const shown = entries.map((e) => e.entry);
    const removed = (await this.storage.listTimelineEntries(scope.world.id, { campaignId, includeRemoved: true }))
      .filter((t) => t.removed && (scope.spoilers || t.visibility === "public"))
      .reverse();
    return { page: pageOk ? { id: e.id, slug: e.slug, name: e.name, summary: e.summary } : null, entries, hidden: all.length - shown.length, pageLines, unplacedEvents, asOf, removed };
  }

  /**
   * A campaign's timeline (SPEC "Timelines"): world history first, then chapter > scene > what was saved in that
   * scene. Story time is free text, so play is ordered by chapter and scene number. Rejected updates are left
   * out; the player view shows only updates the PC knows.
   */
  async campaignTimeline(scope: Scope): Promise<CampaignTimeline | null> {
    const c = scope.campaign;
    if (!c) return null;
    const world = await this.worldTimeline(scope);
    const all = (await this.storage.listUpdates(c.id)).filter((u) => u.status !== "rejected");
    const { shown, hidden } = await this.visibleUpdates(scope, all);
    const views = await Promise.all(shown.map((u) => this.updateView(u)));
    const refs = new Map<string, Ref | null>();
    const ref = async (id: string) => {
      if (!refs.has(id)) refs.set(id, (await this.describe([id]))[0] ?? null);
      return refs.get(id)!;
    };
    const scenes = (await this.storage.listScenes(c.id)).sort((a, b) => a.chapter - b.chapter || a.number - b.number);
    const sceneIds = new Set(scenes.map((s) => s.id));
    const chapters = await this.storage.listChapters(c.id);
    const numbers = new Set<number>([...chapters.map((ch) => ch.number), ...scenes.map((s) => s.chapter), ...shown.map((u) => u.chapter ?? c.currentChapter)]);
    const out: TimelineChapter[] = [];
    for (const n of [...numbers].sort((a, b) => a - b)) {
      const ch = chapters.find((x) => x.number === n);
      const tlScenes: TimelineScene[] = [];
      for (const sc of scenes.filter((s) => s.chapter === n)) {
        const present = [];
        for (const id of sc.presentEntityIds) {
          const r = await ref(id);
          if (r) present.push(r);
        }
        tlScenes.push({
          id: sc.id,
          number: sc.number,
          place: sc.placeEntityId ? await ref(sc.placeEntityId) : null,
          present,
          summary: sc.summaryMd,
          logged: !!sc.loggedAt,
          updates: views.filter((v) => v.update.sceneId === sc.id),
        });
      }
      const loose = views.filter((v) => (!v.update.sceneId || !sceneIds.has(v.update.sceneId)) && (v.update.chapter ?? c.currentChapter) === n);
      out.push({ number: n, title: ch?.title ?? null, summary: ch?.summaryMd ?? "", closed: !!ch?.closedAt, scenes: tlScenes, loose });
    }
    const lastLogged = [...scenes].reverse().find((s) => s.loggedAt);
    return { world, chapters: out, hiddenUpdates: hidden, latest: lastLogged ? { chapter: lastLogged.chapter, number: lastLogged.number, id: lastLogged.id } : null };
  }

  /**
   * The Cast page (SPEC "Cast"): characters seen in logged scenes, with the PC when the campaign has one, plus
   * characters with a To the PC label not seen yet. Most recently seen first. The player view applies to labels
   * and status updates; a character the PC never met (and has no visible label for) is left out of it.
   */
  async cast(scope: Scope): Promise<{ met: CastRow[]; notSeen: CastRow[] } | null> {
    const c = scope.campaign;
    if (!c) return null;
    const pcId = scope.pc?.id ?? null;
    const scenes = (await this.storage.listScenes(c.id)).filter((sc) => sc.loggedAt && (!pcId || sc.presentEntityIds.includes(pcId))).sort((a, b) => a.chapter - b.chapter || a.number - b.number);
    const seen = new Map<string, { scenes: number; first: Scene; last: Scene }>();
    for (const sc of scenes)
      for (const id of sc.presentEntityIds) {
        if (id === pcId) continue;
        const cur = seen.get(id);
        seen.set(id, cur ? { scenes: cur.scenes + 1, first: cur.first, last: sc } : { scenes: 1, first: sc, last: sc });
      }
    const live = (u: Update) => u.status === "proposed" || u.status === "confirmed";
    const status = (await this.visibleUpdates(scope, (await this.storage.listUpdates(c.id)).filter((u) => live(u) && (u.type === "status-change" || u.type === "death")))).shown;
    const met: CastRow[] = [];
    const notSeen: CastRow[] = [];
    for (const e of await this.storage.listEntities(c.worldId, { campaignId: c.id })) {
      if (e.type !== "character" || e.id === pcId || e.status === "rejected") continue;
      const s = seen.get(e.id);
      const toPc = await this.toPc(scope, e);
      if (!s && !toPc) continue;
      const latest = [...status].reverse().find((u) => u.entityIds.includes(e.id)) ?? null;
      const allFacts = await describeFacts(this.storage, e, c.id, pcId);
      const facts = scope.spoilers ? allFacts : allFacts.filter((f) => !f.secret);
      const row: CastRow = {
        entity: { id: e.id, slug: e.slug, name: e.name, summary: e.summary },
        toPc,
        scenes: s?.scenes ?? 0,
        firstSeen: s ? { chapter: s.first.chapter, number: s.first.number } : null,
        lastSeen: s ? { chapter: s.last.chapter, number: s.last.number } : null,
        latestStatus: latest && { id: latest.id, type: latest.type, bodyMd: latest.bodyMd, chapter: latest.chapter },
        facts,
      };
      (s ? met : notSeen).push(row);
    }
    met.sort((a, b) => b.lastSeen!.chapter - a.lastSeen!.chapter || b.lastSeen!.number - a.lastSeen!.number || a.entity.name.localeCompare(b.entity.name));
    notSeen.sort((a, b) => a.entity.name.localeCompare(b.entity.name));
    return { met, notSeen };
  }

  /**
   * Pages that name this one (SPEC "Entity page", "Mentioned in"): in their summary or in a section the view may
   * show, by name, alias or [[link]]. One row per page, first place it is named.
   */
  async mentionedIn(scope: Scope, e: Entity): Promise<Mention[]> {
    const names = [e.name, ...e.aliases].filter((n) => n.trim().length >= 3);
    const campaignId = scope.campaign?.id ?? null;
    // The search index (name, aliases, summary and every section body, prefix match) narrows the pages to read:
    // any page that names this one is a hit for that name, so only hits are opened.
    const candidates = new Map<string, Entity>();
    for (const n of names) for (const h of await this.storage.search(scope.world.id, n, { campaignId, limit: 10_000 })) candidates.set(h.entity.id, h.entity);
    const out: Mention[] = [];
    for (const other of candidates.values()) {
      if (other.id === e.id || other.status === "rejected") continue;
      const page = await this.storage.getPage(other.id, { campaignId });
      if (!page) continue;
      const ref = { id: other.id, slug: other.slug, name: other.name, type: other.type };
      if (mentions(page.summary, names)) {
        out.push({ entity: ref, where: "Current state" });
        continue;
      }
      for (const sec of page.sections) {
        if (!mentions(sec.bodyMd, names)) continue;
        if (!scope.spoilers && sec.visibility === "secret" && !(await this.pcKnows(scope, "section", sec.id))) continue;
        out.push({ entity: ref, where: sec.heading });
        break;
      }
    }
    return out.sort((a, b) => TYPE_ORDER.indexOf(a.entity.type) - TYPE_ORDER.indexOf(b.entity.type) || a.entity.name.localeCompare(b.entity.name));
  }

  /** The top of a world's wiki (SPEC "World home"). Campaign-only pages are not counted. */
  async worldHome(scope: Scope): Promise<WorldHome> {
    const pages = await this.storage.listEntities(scope.world.id);
    const counts = TYPE_ORDER.map((type) => ({ type, n: pages.filter((p) => p.type === type).length })).filter((x) => x.n);
    const timeline = await this.worldTimeline(scope);
    const row = (await this.engine.listWorlds()).find((r) => r.world.id === scope.world.id);
    return {
      world: scope.world,
      asOf: scope.world.asOfStoryTime ?? null,
      counts,
      campaigns: row?.campaigns ?? [],
      latestEntries: timeline.entries.slice(-3).map((t) => t.entry),
      proposedPages: pages.filter((p) => p.status === "proposed").length,
    };
  }

  /** GM notes are visible only with spoilers on. */
  /** The GM health page (round C). GM view only, since it names agendas and secret-fact checks. */
  async gmHealth(scope: Scope): Promise<GmHealth | null> {
    if (!scope.campaign || !scope.spoilers) return null;
    return this.engine.health(scope.campaign);
  }

  async gmNotes(scope: Scope): Promise<GmNote[] | null> {
    if (!scope.campaign || !scope.spoilers) return null;
    return this.storage.listGmNotes(scope.campaign.id);
  }
}

/** A one-line label for display: no trailing comma, semicolon, colon, dash or full stop. */
/** The short label from a To the PC section: its first line, cut at the first sentence (a GM sometimes writes more). */
export function toPcLabel(body: string): string | null {
  const line = body.trim().split("\n")[0] ?? "";
  return cleanLabel(line.split(/(?<=[.!?;])\s/)[0] ?? "") || null;
}

export function cleanLabel(s: string): string {
  return s.trim().replace(/[\s,;:.\-\u2013\u2014]+$/u, "").trim();
}

/** Undo JSON-style escaped quotes (\\" becomes ") that sometimes reach stored text. */
export function unescapeQuotes(s: string): string {
  return s.replace(/\\(["'])/g, "$1");
}
