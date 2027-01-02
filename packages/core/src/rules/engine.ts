/**
 * The rules engine (SPEC "Server-enforced rules"). Every write from the MCP server and the web app goes
 * through here; nothing above packages/core calls a `Storage` write method directly.
 *
 * Each rule is checked before anything is written, so a refused call changes nothing in storage.
 * AI calls carry a session id (opened by `openCampaign`); user calls come from the web app.
 */
import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  ApprovalMode,
  CampaignSettings,
  ClockData,
  Depth,
  EditKind,
  EntityType,
  GmNoteKind,
  PcSheetData,
  Source,
  FORCED_MAJOR_TYPES,
  Kebab,
  Severity,
  SeverityPolicy,
  UpdateType,
  Visibility,
  type ConflictRef,
  type Fact,
  IMAGE_TYPES,
  MAX_IMAGE_BYTES,
  type ImageRef,
  type ImageType,
  type PageStatus,
  type UpdateStatus,
  type VoiceStats,
  ProsePattern,
  type RulingKind,
} from "../enums";
import { hasLevel2Heading } from "../markdown/sections";
import { hideDeletedWorlds, type TrashAwareStorage } from "../storage/deleted";
import { exportWorld, exportWorldImages, importWorld, type Files } from "../markdown/world";
import { exportCampaign, exportCampaignImages, importCampaign } from "../markdown/campaign";
import type { ImageFiles } from "../markdown/images-file";
import { slugify } from "../slug";
import { measureProse, type ScenePace } from "./prose";
import { RULE_CHARS, ruleTargets, rulingText, shortId, similarRulings, slippingRules, sortRulings, splitAvoid, type SlippingRule } from "./rulings";
import { voiceCardIssues, DEFAULT_TELLS, PASSAGE_WORDS, factsToHonor, pickPassages, ruleLine, voiceCards, voiceReminder, wordCount, type BeforeYouWrite, type PassageExample, type RuleLine, type VoiceCard, type VoiceReminder } from "./anchor";
import { containsPhrase, presenceChecks, sharedPhrase, unreadChecks, updateChecks, type ContinuityCheck } from "./checks";
import { GLOSSARY_SLUG, glossaryTerms, sortTerms, termsNamedIn, type GlossaryTerm } from "./glossary";
import { MemoryFileStore, safeKey, type FileStore, type StoredFile } from "../files";
import type {
  Chapter,
  GmNote,
  PcSheet,
  Thread,
  TimelineEntry,
  VoiceAnchor,
  VoicePassage,
  World,
  Campaign,
  Entity,
  EntityPage,
  EntityPatch,
  NewUpdate,
  Ruling,
  RulingPatch,
  Scene,
  ScenePatch,
  Section,
  Session,
  Storage,
  Update,
  Version,
  WriteMeta,
} from "../storage/types";
import { assembleEntityContext, shortContext, type EntityContext } from "./precedence";
import { describeFacts, effectiveFacts, factFits, mergeFacts } from "./facts";
import { TIMELINE_SLUG, timelineLines } from "./timeline";
import { ok, refuse, type Refusal, type Result } from "./result";

const TIME_TAG = /^ch-\d{2,}$/;

// ---- inputs ----

export const UpdateInput = z.object({
  entities: z.array(z.string()).default([]),
  tags: z.array(z.string()).default([]),
  type: UpdateType,
  severity: Severity,
  body: z.string().min(1),
  story_time: z.string().optional(),
  /** seq of the update this one replaces */
  supersedes: z.number().int().positive().optional(),
  /** everyone who knows this; drives the player view */
  knows: z.array(z.string()).default([]),
  /** a section this update proposes changing, used when that section is locked by the user */
  proposes_section: z.object({ entity: z.string(), key: Kebab }).optional(),
});
export type UpdateInput = z.input<typeof UpdateInput>;

export const SectionEdit = z.object({
  key: Kebab,
  heading: z.string().min(1).optional(),
  body: z.string().optional(),
  visibility: Visibility.optional(),
});
export type SectionEdit = z.input<typeof SectionEdit>;

export interface ChangeGroup {
  /** null for changes not tied to one entity: the campaign, rulings, updates with no entity */
  entity: Entity | null;
  label: string;
  changes: Version[];
}

/**
 * Each stored tag and its type: `time` for ch-NN, otherwise the type of the entity it names. Tags are a
 * fixed set of types for now (Parker, 2026-11-24); free-form tags are planned for later.
 */
export type TagTypes = Record<string, "time" | Entity["type"]>;

export interface ChangelogEntry {
  at: string;
  author: "ai" | "user";
  editKind: "retcon" | "forward" | null;
  reason: string | null;
  objectType: Version["objectType"];
  objectId: string;
  /** Entity slugs the change touches, or a group name such as "rulings" or "scenes". */
  about: string[];
  action: "created" | "changed";
  /** Fields that differ between before and after; empty for a creation. */
  fields: string[];
  versionId: string;
}

export interface ImportItemInput {
  type: Entity["type"];
  name: string;
  aliases?: string[];
  summary?: string;
  sections?: { heading: string; body: string; key?: string; visibility?: "public" | "secret" }[];
}

export interface PendingImport {
  worldId: string;
  title: string;
  entities: ImportItemInput[];
}

/**
 * Where import_document keeps a pending import until confirm_import. In memory by default; the remote
 * server (M8) is stateless between requests, so it passes a store backed by the database.
 */
export interface ImportStore {
  get(id: string): Promise<PendingImport | null>;
  set(id: string, value: PendingImport): Promise<void>;
  delete(id: string): Promise<void>;
  listForWorld(worldId: string): Promise<[string, PendingImport][]>;
}

export function memoryImportStore(): ImportStore {
  const m = new Map<string, PendingImport>();
  return {
    get: async (id) => m.get(id) ?? null,
    set: async (id, v) => void m.set(id, v),
    delete: async (id) => void m.delete(id),
    listForWorld: async (worldId) => [...m.entries()].filter(([, p]) => p.worldId === worldId),
  };
}

export interface EngineOptions {
  /** The signed-in account (remote server). Its worlds are created with this owner. Without it, the install's single owner is used. */
  ownerId?: string;
  imports?: ImportStore;
  /** Where image files live (SPEC "Images"). Defaults to memory. */
  files?: FileStore;
}

export interface ImportReport {
  importId: string;
  title: string;
  items: {
    index: number;
    name: string;
    type: Entity["type"];
    /** slug of the existing entity this item seems to duplicate */
    duplicateOf: string | null;
    /** fields where the file disagrees with the existing page */
    disagreements: { field: string; existing: string; incoming: string }[];
    /** aliases this item adds to the existing page it duplicates */
    newAliases: string[];
    /** the same entity in another file of this world's pending imports, or earlier in this file */
    alsoIn: { importId: string; title: string; index: number; name: string; disagreements: { field: string; existing: string; incoming: string }[] }[];
  }[];
}

/** Where an incoming import item disagrees with an existing page or another file's item: type, summary, same-key sections. */
function compareItem(existing: { type: Entity["type"]; summary: string; sections: { key: string; body: string }[] }, e: ImportItemInput) {
  const out: { field: string; existing: string; incoming: string }[] = [];
  if (existing.type !== e.type) out.push({ field: "type", existing: existing.type, incoming: e.type });
  if (e.summary?.trim() && existing.summary.trim() && e.summary.trim() !== existing.summary.trim()) out.push({ field: "summary", existing: existing.summary, incoming: e.summary });
  for (const sec of e.sections ?? []) {
    const key = sec.key ?? slugify(sec.heading);
    const have = existing.sections.find((x) => x.key === key);
    if (have && have.body.trim() !== sec.body.trim()) out.push({ field: `section ${key}`, existing: have.body, incoming: sec.body });
  }
  return out;
}

export interface ChapterClosed {
  chapter: Chapter;
  /** entities touched this chapter whose summaries should be refreshed with edit_entity */
  refreshSummaries: { entity: Entity; updates: number }[];
  clocks: GmNote[];
  voiceAuditDue: boolean;
  scenesSinceAudit: number | null;
  /** Open threads left alone for a while: pay them off, move them, or resolve them. */
  staleThreads: StaleThread[];
  /** Off-screen agendas to advance: what each character did while the PC wasn't looking. GM only. */
  agendas: { note: GmNote; entity: Entity | null }[];
  /** Recurring characters with no agenda yet. */
  missingAgendas: { entity: Pick<Entity, "id" | "slug" | "name">; scenes: number }[];
  /** The chapter the next chat opens on; the GM tells the user to start a new chat for it (SPEC "Chapter recaps"). */
  nextChapter: number;
}

export interface CampaignOpened {
  session: Session;
  campaign: Campaign;
  world: World;
  voiceAnchor: VoiceAnchor | null;
  pcSheet: PcSheet | null;
  openThreads: Thread[];
  chapters: Chapter[];
  /** Logged scenes of the current chapter, oldest first, for a recap after a new chat. */
  chapterScenes: Scene[];
  /** Every ruling for this campaign and its world, oldest first. */
  rulings: Ruling[];
  /** User-authored changes since the last session, grouped by entity. Overrides chat memory. */
  changes: ChangeGroup[];
  unloggedScene: Scene | null;
  warnings: string[];
  /** Characters (other than the PC) with no "To the PC" line in this campaign yet, so the GM can fill them in. */
  missingToPc: Pick<Entity, "id" | "slug" | "name">[];
  /** Open threads nobody has touched for STALE_THREAD_SCENES or more logged scenes. */
  staleThreads: StaleThread[];
  /** Recurring characters with no voice card yet, with how many logged scenes they were in. */
  missingVoice: { entity: Pick<Entity, "id" | "slug" | "name">; scenes: number }[];
  /** Canon characters in this campaign whose page still lacks canon sections (SPEC "Canon pages"). */
  thinCanon: ThinCanonPage[];
  /** Recurring characters whose voice card is too long or has no Humor line (SPEC "Voice cards"). */
  looseVoice: { entity: Pick<Entity, "id" | "slug" | "name">; issues: string[] }[];
  /** The story's "now": the latest logged scene's story time, or the campaign's as-of moment. */
  storyNow: string | null;
  /** The voice anchor's lines with the phrases to avoid (built-in tells included unless off), shown last. */
  voice: VoiceReminder | null;
  /** The newest closed chapter's recap, word for word (SPEC "Chapter recaps"); null when none was written. */
  recap: Chapter | null;
  /** Favorite passages for this chat's first scene (SPEC "Favorite passages"). */
  passages: PassageExample[];
}

/** A canon character's page with the canon slots it still lacks. */
export interface ThinCanonPage {
  entity: Pick<Entity, "id" | "slug" | "name">;
  missing: string[];
}

/** What `RulesEngine.health` returns for the GM health page. */
export interface GmHealth {
  loggedScenes: number;
  missingStoryTime: Scene[];
  unloggedScene: Scene | null;
  missingVoice: { entity: Pick<Entity, "id" | "slug" | "name">; scenes: number }[];
  looseVoice: { entity: Pick<Entity, "id" | "slug" | "name">; issues: string[] }[];
  missingAgendas: { entity: Pick<Entity, "id" | "slug" | "name">; scenes: number }[];
  missingToPc: Pick<Entity, "id" | "slug" | "name">[];
  thinCanon: ThinCanonPage[];
  /** How often `refresh_voice` ran in each scene that has started, oldest first. */
  voiceRefreshes: { scene: { id: string; chapter: number; number: number; logged: boolean }; count: number; last: string | null }[];
  staleThreads: StaleThread[];
  updates: { live: number; proposed: number; superseding: number; superseded: number; retracted: number; missingStoryTime: number };
  voice: { scenesSinceAudit: number; every: number } | null;
  checks: ContinuityCheck[];
  /** Prose check counts per logged scene that had one, oldest first (the GM health drift card). */
  drift: ScenePace[];
}

/** An open thread left alone for a while, with how many logged scenes have passed since it last changed. */
export interface StaleThread {
  thread: Thread;
  scenesSince: number;
}

export interface SceneContext {
  scene: Scene;
  entities: EntityContext[];
  rulings: Ruling[];
  /** The campaign's voice anchor, so the GM checks its prose against the sample before every scene. */
  voiceAnchor: VoiceAnchor | null;
  /** Glossary terms named in what this context returns (SPEC `get_context`); `secret` ones go in GM ONLY. */
  glossary: GlossaryTerm[];
  warnings: string[];
  /** Where the story left off: the story's "now", the campaign's as-of moment, and the last logged scenes, newest first. */
  recap: { now: string | null; asOf: string | null; recent: SceneRef[] };
  /** Open threads in play: the ones asked for by name, plus every open thread tagged with someone or somewhere in the scene. */
  threads: { thread: Thread; why: string }[];
  /** For each returned entity (by id): the last logged scene it shared with the PC (for a place: the last scene there), or null. */
  lastWithPc: Record<string, SceneRef | null>;
  /** Continuity checks against quick facts (SPEC "Continuity checks"). */
  checks: ContinuityCheck[];
  /** Off-screen agendas of the characters present (GM notes of kind `agenda`). GM only. */
  agendas: { entity: Pick<Entity, "id" | "slug" | "name">; note: GmNote }[];
  /** Where the scene sits in the story's rhythm, from logged scenes only. */
  pacing: Pacing;
  /** The closing block (SPEC "Re-anchoring"): voice, voice cards of those present, facts to honor. */
  beforeYouWrite: BeforeYouWrite;
}

/** The pacing line in get_context. Counts are of logged scenes; null where there is nothing to count yet. */
export interface Pacing {
  chapter: number;
  /** This scene's number in the chapter. */
  scene: number;
  /** Average number of logged scenes in a closed chapter. */
  avgChapterScenes: number | null;
  /** Logged scenes since the last one with a major update (0: the last scene had one). */
  sinceMajor: number | null;
  /** How many of the latest logged scenes in a row were at this scene's place. */
  samePlace: number;
  /** The campaign's pacing setting from intake, if any. */
  setting: string | null;
}

/** A logged scene with its place's name, for recaps. */
export interface SceneRef {
  scene: Scene;
  place: Pick<Entity, "id" | "slug" | "name"> | null;
}

/** What `who_knows` returns: each secret or knowledge-tracked item about one page, with who knows it. */
export interface WhoKnows {
  subject: Entity;
  /** The character asked about, if any; `known` on each item is then about them. */
  character: Entity | null;
  pc: Entity | null;
  items: {
    kind: "section" | "fact" | "update";
    label: string;
    text: string;
    knowers: Pick<Entity, "id" | "slug" | "name">[];
    /** The PC knows it (or it is public). */
    pcKnows: boolean;
    /** The asked-about character knows it; null when no character was given. */
    known: boolean | null;
  }[];
}

export type UpdateResult =
  | { index: number; ok: true; update: Update; status: UpdateStatus; forcedMajor: boolean; tagTypes: TagTypes }
  | { index: number; ok: false; refusal: Refusal };

export interface SceneLogged {
  scene: Scene;
  results: UpdateResult[];
  threads: Thread[];
  pcSheet: PcSheet | null;
  /** Secret sections someone learned this scene, with everyone who now knows each. */
  secretsLearned: { entity: Entity; section: Section; knowers: Entity[] }[];
  /** Secret timeline entries someone learned this scene, with everyone who now knows each. */
  historyLearned: { entry: TimelineEntry; knowers: Entity[] }[];
  factsLearned: { entity: Entity; fact: Fact; knowers: Entity[] }[];
  /** A voice audit lands on this scene (every VOICE_AUDIT_SCENES logged scenes in a chapter). */
  voiceAuditDue: boolean;
  /** Continuity checks on who was present and on the stored updates (SPEC "Continuity checks"). */
  checks: ContinuityCheck[];
  /** The voice lines that close the result when no `next` scene is loaded (SPEC "Re-anchoring"). */
  voice: VoiceReminder | null;
  /** The voice cards of the characters in the logged scene (not the PC), shown with the voice lines: the cast often carries on. */
  voiceCards: VoiceCard[];
  /** Counts from the prose check when `prose` was passed (SPEC "Prose check"); the prose itself isn't stored. */
  voiceStats: VoiceStats | null;
  /** When a voice audit is due: the prose check numbers over the scenes since the last one. */
  drift: { scenes: number; words: number; tellsPer1k: number; copied: number } | null;
  /** The voice rules and avoid-list habits the prose check flagged in this scene, with hit counts (SPEC "Prose check"). */
  ruleHits: (RuleLine & { hits: number })[];
  /** Rules that keep slipping, counting this scene (SPEC "Repeat slips"). */
  slipping: SlippingRule[];
  /** Every active voice rule, so the GM audits the scene against each one (SPEC "Voice check"). */
  voiceRules: RuleLine[];
  /** Why the prose check didn't run or may be short; null when it ran on a full scene. */
  proseNote: string | null;
  /** log_scene `slips` refs that matched no active ruling. */
  unknownSlips: string[];
  /** log_scene `voice_check`: the speakers checked against their card and what the GM fixed (SPEC "Voice check on log_scene"). */
  voiceChecked: { entity: Entity; fixed: string }[];
  /** Characters in the scene (not the PC) with a voice card that `voice_check` didn't name. */
  voiceUnchecked: Entity[];
  /** `voice_check` speakers that matched no page. */
  unknownSpeakers: string[];
}

/** What record_ruling and edit_ruling return. */
export interface RulingRecorded {
  ruling: Ruling;
  /** Rulings retired by `replaces`. */
  retired: Ruling[];
  /** Active rulings of the same kind with overlapping wording: likely restatements to merge. */
  similar: Ruling[];
  /** Active rulings of this kind now, this one included. */
  active: number;
}

/** A ruling by full id or a unique id prefix of at least 6 characters (the short id the GM is shown). */
export function findRuling(all: Ruling[], ref: string): Ruling | null {
  const k = ref.trim().replace(/^\[|\]$/g, "").replace(/^r:/i, "").toLowerCase();
  if (k.length < 6) return null;
  const hits = all.filter((r) => r.id.toLowerCase().startsWith(k));
  return hits.length === 1 ? hits[0]! : null;
}

/** Narration shorter than this many words looks like part of a scene, not all of it. */
export const PARTIAL_PROSE_WORDS = 100;

/** A secret someone learned this scene: a secret section of a page (entity + section), or a secret timeline entry. */
export const SecretLearned = z
  .object({
    entity: z.string().min(1).optional(),
    section: Kebab.optional(),
    fact: Kebab.optional(),
    timeline_entry: z.string().min(1).optional(),
    by: z.array(z.string().min(1)).min(1),
  })
  .refine((x) => (x.timeline_entry ? !x.entity && !x.section && !x.fact : !!x.entity && !!x.section !== !!x.fact), {
    message: "give entity and section for a secret section, entity and fact for a secret quick fact, or timeline_entry for a secret timeline entry",
  });
export type SecretLearned = z.input<typeof SecretLearned>;

export const ThreadChange = z.object({
  /** id or exact title of an existing thread; leave out to open a new one */
  thread: z.string().optional(),
  title: z.string().min(1).optional(),
  body: z.string().optional(),
  state: z.enum(["open", "resolved"]).optional(),
  tags: z.array(Kebab).optional(),
});
export type ThreadChange = z.input<typeof ThreadChange>;

/** How many logged scenes between voice audits (close_chapter flags the audit when reached). */
export const VOICE_AUDIT_EVERY = 6;
/** log_scene flags a voice audit every this many logged scenes in a chapter (the play module audits every 3 to 5). */
export const VOICE_AUDIT_SCENES = 4;
/** How many logged scenes `get_context` returns as "where we left off". */
export const RECAP_SCENES = 2;
/** An open thread untouched for this many logged scenes is flagged in open_campaign and close_chapter. */
export const STALE_THREAD_SCENES = 6;

/**
 * The section that says who a character is to the PC, such as "Older brother". It belongs to one playthrough,
 * so during play it is always written in the campaign layer, even on a world character.
 */
export const TO_PC_KEY = "to-the-pc";

/**
 * A character's voice card (coherence round A): how they speak, a few verbal habits and one sample line. A section
 * like any other; `get_context` shows it first, and `open_campaign` lists recurring characters without one.
 */
export const VOICE_KEY = "voice";
/** Recurring characters (this many logged scenes) without an off-screen agenda are listed at close_chapter. */
export const AGENDA_SCENES = 3;
const VOICE_VARIANTS = new Set(["voice", "voice-card", "speech", "how-they-speak", "speaks-like", "manner-of-speech"]);
/** A character in this many logged scenes should have a voice card. */
export const VOICE_CARD_SCENES = 3;

export function findVoiceSection<S extends { key: string; visibility?: string }>(sections: S[]): S | undefined {
  return sections.find((x) => x.key === VOICE_KEY && x.visibility !== "secret") ?? sections.find((x) => VOICE_VARIANTS.has(x.key) && x.visibility !== "secret");
}
export const TO_PC_HEADING = "To the PC";

/**
 * The sections a canon character's page should hold once they enter the story (SPEC "Canon pages"): the GM fills
 * them from the setting's own files, so the page carries what canon says, not a one-line stub. Inventory is left out:
 * it comes from play.
 */
export const CANON_SLOTS = ["Background", "Appearance", "Personality", "Voice", "Wants", "Relationships"] as const;

/** Source values that mean "drawn from the established setting", so canon pages get the fill nudge. */
const CANON_SOURCES = new Set(["canon", "unverified"]);

/**
 * The canon slots a page still lacks (no section with text under that key, or under `<key>-secret`), plus "Summary"
 * when it is empty and "To the PC" when `toPc` asks for it. Null when the page isn't a canon character.
 */
export function canonGaps(page: EntityPage, opts: { toPc?: boolean } = {}): string[] | null {
  if (page.type !== "character" || !CANON_SOURCES.has(page.source) || page.status === "rejected") return null;
  const filled = new Set(page.sections.filter((x) => x.bodyMd.trim()).map((x) => x.key.replace(/-secret$/, "")));
  const out: string[] = [];
  if (!page.summary.trim()) out.push("Summary");
  if (opts.toPc && !findToPcSection(page.sections.filter((x) => x.bodyMd.trim()))) out.push(TO_PC_HEADING);
  for (const slot of CANON_SLOTS) {
    const key = slugify(slot);
    const has = slot === "Voice" ? !!findVoiceSection(page.sections.filter((x) => x.bodyMd.trim())) || filled.has(key) : filled.has(key);
    if (!has) out.push(slot);
  }
  return out;
}

/**
 * Keys Claude has used for the same idea, such as "to-pc" from a "To PC" heading. A new section with one of them
 * is written as `to-the-pc`, and a page that already has one reads it as its To the PC label.
 */
const TO_PC_VARIANTS = new Set(["to-pc", "to-the-pc", "to-player", "to-the-player", "to-player-character", "to-the-player-character", "relation-to-pc", "relation-to-the-pc", "relationship-to-pc", "relationship-to-the-pc"]);

/** A To the PC label is a few words ("Little sister"), not a sentence: longer ones crowd the wiki card. */
export const TO_PC_MAX_WORDS = 5;

function toPcTooLong(body: string): string | null {
  const words = body.trim().split(/\s+/).filter(Boolean).length;
  if (words <= TO_PC_MAX_WORDS && body.trim().length <= 40 && !body.trim().includes("\n")) return null;
  return `The "To the PC" label is ${TO_PC_MAX_WORDS} words at most, from the PC's side, such as "Little sister" or "Mother-in-law". Put more detail in the Relationships section.`;
}

export function isToPcKey(key: string): boolean {
  return TO_PC_VARIANTS.has(key);
}

/** A character's To the PC section: the canonical key first, else an older variant such as "to-pc". */
export function findToPcSection<S extends { key: string }>(sections: S[]): S | undefined {
  return sections.find((x) => x.key === TO_PC_KEY) ?? sections.find((x) => isToPcKey(x.key));
}

const AI = (reason?: string): WriteMeta => ({ author: "ai", reason: reason ?? null });

export class RulesEngine {
  /** The storage every rule reads and writes through: deleted worlds and their campaigns read as missing here. */
  readonly storage: TrashAwareStorage;
  /** The storage underneath, which still sees deleted worlds: only the Deleted worlds list and restore use it. */
  private readonly all: Storage;

  constructor(storage: Storage, opts: EngineOptions = {}) {
    this.all = storage;
    this.storage = hideDeletedWorlds(storage);
    this.ownerId = opts.ownerId ?? null;
    this.imports = opts.imports ?? memoryImportStore();
    this.files = opts.files ?? new MemoryFileStore();
  }

  // ================= sessions =================

  /** Opens a new session (the first call of every chat) and reports what changed since the last one. */
  async openCampaign(campaignId: string): Promise<Result<CampaignOpened>> {
    const campaign = await this.storage.getCampaign(campaignId);
    if (!campaign) return refuse("not_found", `No campaign with id ${campaignId}. Call list_worlds to see campaigns.`);
    const { session, previous } = await this.storage.openSession(campaignId);
    const since = previous ? (previous.closedAt ?? previous.openedAt) : await this.campaignCreatedAt(campaignId);
    const changes = await this.changeFeed(campaign, since);
    const unloggedScene = await this.unloggedScene(campaignId);
    const anchor = await this.storage.getVoiceAnchor(campaignId);
    return ok({
      session,
      campaign: (await this.storage.getCampaign(campaignId))!,
      world: (await this.storage.getWorld(campaign.worldId))!,
      voiceAnchor: anchor,
      pcSheet: await this.storage.getPcSheet(campaignId),
      openThreads: await this.storage.listThreads(campaignId, "open"),
      chapters: await this.storage.listChapters(campaignId),
      chapterScenes: (await this.storage.listScenes(campaignId)).filter((sc) => sc.chapter === campaign.currentChapter && sc.loggedAt),
      rulings: await this.storage.listRulings(campaign.worldId, campaignId),
      changes,
      unloggedScene,
      warnings: [...(await this.pcWarning(campaign)), ...(unloggedScene ? [unloggedWarning(unloggedScene)] : [])],
      missingToPc: await this.missingToPc(campaign),
      staleThreads: await this.staleThreads(campaign),
      storyNow: await this.storyNow(campaign),
      missingVoice: await this.missingVoice(campaign),
      thinCanon: await this.thinCanon(campaign),
      looseVoice: await this.looseVoice(campaign),
      voice: voiceReminder(anchor, campaign.settings, await this.storage.listRulings(campaign.worldId, campaignId)),
      recap: [...(await this.storage.listChapters(campaignId))].reverse().find((ch) => ch.recapMd.trim()) ?? null,
      passages: await this.passagesFor(campaign),
    });
  }

  /** Favorite passages for the next scene: pinned first, then a rotation by how many scenes are logged. */
  private async passagesFor(campaign: Campaign): Promise<PassageExample[]> {
    const all = await this.storage.listPassages(campaign.id);
    if (!all.length) return [];
    const logged = (await this.storage.listScenes(campaign.id)).filter((x) => x.loggedAt).length;
    return pickPassages(all, logged);
  }

  /**
   * The prose check of one scene's narration: the built-in tells (unless the campaign's `tells` setting is off),
   * the anchor's avoid list, and runs copied from the voice sample or any favorite, retired ones included.
   */
  private async proseCheck(campaign: Campaign, prose: string): Promise<VoiceStats> {
    const anchor = await this.storage.getVoiceAnchor(campaign.id);
    const passages = await this.storage.listPassages(campaign.id, { includeRetired: true });
    const rulings = await this.storage.listRulings(campaign.worldId, campaign.id);
    return measureProse(prose, {
      tells: campaign.settings?.tells === "off" ? [] : DEFAULT_TELLS.phrases,
      avoid: splitAvoid(anchor?.avoidList ?? []).phrases,
      examples: [...(anchor ? [anchor.sampleVerbatim] : []), ...passages.map((x) => x.bodyMd)],
      targets: ruleTargets(rulings, anchor),
    });
  }

  /** Rules that keep slipping over the recent checked scenes (SPEC "Repeat slips"). */
  private async slipping(campaign: Campaign, rulings: Ruling[], anchor: VoiceAnchor | null): Promise<SlippingRule[]> {
    return slippingRules(await this.checkedScenes(campaign), ruleTargets(rulings, anchor));
  }

  /** The Before you write block (SPEC "Re-anchoring") for these pages, in facts-to-honor order. */
  private async closingBlock(campaign: Campaign, entities: EntityContext[], honorOrder: EntityContext[], pcId: string | null, rulings: Ruling[], anchor: VoiceAnchor | null): Promise<BeforeYouWrite> {
    const here = new Map(entities.map((c) => [c.entity.id, c.entity]));
    const onPages = sortRulings(rulings, new Set(here.keys())).onPages;
    return {
      voice: voiceReminder(anchor, campaign.settings, rulings),
      passages: anchor ? await this.passagesFor(campaign) : [],
      voiceCards: voiceCards(entities, pcId, findVoiceSection),
      facts: factsToHonor(honorOrder),
      lastProse: await this.lastProse(campaign),
      slipping: anchor ? await this.slipping(campaign, rulings, anchor) : [],
      canon: onPages.map((r) => ({ entity: r.entityIds.filter((id) => here.has(id)).map((id) => ({ id, slug: here.get(id)!.slug, name: here.get(id)!.name })), rule: ruleLine(r) })),
    };
  }

  /** Logged scenes with a prose check, oldest first. */
  private async checkedScenes(campaign: Campaign): Promise<ScenePace[]> {
    return (await this.storage.listScenes(campaign.id))
      .filter((x) => x.loggedAt && x.voiceStats)
      .sort((a, b) => a.chapter - b.chapter || a.number - b.number)
      .map((x) => ({ scene: { id: x.id, chapter: x.chapter, number: x.number }, stats: x.voiceStats! }));
  }

  /** The newest logged scene's prose check, for the next Before you write block (null when it had none). */
  private async lastProse(campaign: Campaign): Promise<ScenePace | null> {
    const logged = (await this.storage.listScenes(campaign.id)).filter((x) => x.loggedAt).sort((a, b) => b.chapter - a.chapter || b.number - a.number)[0];
    return logged?.voiceStats ? { scene: { id: logged.id, chapter: logged.chapter, number: logged.number }, stats: logged.voiceStats } : null;
  }

  /** Prose check totals over the last `n` checked scenes, for the voice audit nudge. */
  private async driftSince(campaign: Campaign, n: number): Promise<SceneLogged["drift"]> {
    const recent = (await this.checkedScenes(campaign)).filter((x) => x.stats.words > 0).slice(-n);
    if (!recent.length) return null;
    const words = recent.reduce((a, x) => a + x.stats.words, 0);
    const hits = recent.reduce((a, x) => a + Math.round((x.stats.tellsPer1k * x.stats.words) / 1000), 0);
    return { scenes: recent.length, words, tellsPer1k: words ? Math.round((hits / words) * 10000) / 10 : 0, copied: recent.reduce((a, x) => a + x.stats.copied.length, 0) };
  }

  /** The story's "now": the story time of the latest logged scene that has one, else the campaign's as-of moment. */
  async storyNow(campaign: Campaign): Promise<string | null> {
    const logged = (await this.storage.listScenes(campaign.id)).filter((x) => x.loggedAt && x.storyTime);
    logged.sort((a, b) => b.chapter - a.chapter || b.number - a.number);
    return logged[0]?.storyTime ?? campaign.asOfStoryTime ?? null;
  }

  /**
   * Open threads whose last change (their newest `versions` row) is older than the last STALE_THREAD_SCENES
   * logged scenes. Most-forgotten first.
   */
  async staleThreads(campaign: Campaign): Promise<StaleThread[]> {
    const logged = (await this.storage.listScenes(campaign.id)).filter((x) => x.loggedAt);
    logged.sort((a, b) => a.chapter - b.chapter || a.number - b.number);
    const out: StaleThread[] = [];
    for (const thread of await this.storage.listThreads(campaign.id, "open")) {
      const versions = await this.storage.listVersions({ objectType: "thread", objectId: thread.id });
      const last = versions.reduce<(typeof versions)[number] | null>((m, v) => (!m || v.createdAt >= m.createdAt ? v : m), null);
      // A change made in log_scene names its scene in the reason, so "since" counts scenes, not clock ticks.
      const tag = last?.reason?.match(/^log_scene ch-(\d+)-s(\d+)$/);
      const scenesSince = tag
        ? logged.filter((x) => x.chapter > Number(tag[1]) || (x.chapter === Number(tag[1]) && x.number > Number(tag[2]))).length
        : logged.filter((x) => x.loggedAt! > (last?.createdAt ?? "")).length;
      if (scenesSince >= STALE_THREAD_SCENES) out.push({ thread, scenesSince });
    }
    return out.sort((a, b) => b.scenesSince - a.scenesSince);
  }

  /**
   * Recurring characters (other than the PC, in VOICE_CARD_SCENES or more logged scenes) whose page has no voice card:
   * a `voice` section on how they speak. Most-seen first.
   */
  async missingVoice(campaign: Campaign): Promise<{ entity: Pick<Entity, "id" | "slug" | "name">; scenes: number }[]> {
    const out: { entity: Pick<Entity, "id" | "slug" | "name">; scenes: number }[] = [];
    for (const { entity: e, scenes } of await this.recurringCharacters(campaign, VOICE_CARD_SCENES)) {
      const page = await this.storage.getPage(e.id, { campaignId: campaign.id });
      if (!findVoiceSection(page?.sections ?? [])?.bodyMd.trim()) out.push({ entity: { id: e.id, slug: e.slug, name: e.name }, scenes });
    }
    return out;
  }

  /** Recurring characters (VOICE_CARD_SCENES or more logged scenes) whose voice card needs tightening. */
  async looseVoice(campaign: Campaign): Promise<{ entity: Pick<Entity, "id" | "slug" | "name">; issues: string[] }[]> {
    const out: { entity: Pick<Entity, "id" | "slug" | "name">; issues: string[] }[] = [];
    for (const { entity: e } of await this.recurringCharacters(campaign, VOICE_CARD_SCENES)) {
      const page = await this.storage.getPage(e.id, { campaignId: campaign.id });
      const issues = voiceCardIssues(findVoiceSection(page?.sections ?? [])?.bodyMd ?? "");
      if (issues.length) out.push({ entity: { id: e.id, slug: e.slug, name: e.name }, issues });
    }
    return out;
  }

  /** Characters other than the PC in at least `min` logged scenes, most-seen first. */
  private async recurringCharacters(campaign: Campaign, min: number): Promise<{ entity: Entity; scenes: number }[]> {
    const pc = await this.pcEntity(campaign);
    const counts = new Map<string, number>();
    for (const sc of await this.storage.listScenes(campaign.id)) if (sc.loggedAt) for (const id of new Set(sc.presentEntityIds)) counts.set(id, (counts.get(id) ?? 0) + 1);
    const out: { entity: Entity; scenes: number }[] = [];
    for (const [id, scenes] of counts) {
      if (scenes < min || id === pc?.id) continue;
      const e = await this.storage.getEntity(id);
      if (e && e.type === "character" && e.status !== "rejected") out.push({ entity: e, scenes });
    }
    return out.sort((a, b) => b.scenes - a.scenes || a.entity.name.localeCompare(b.entity.name));
  }

  /**
   * Off-screen agendas (GM notes of kind `agenda`, keyed by the character's slug) with their characters, and the
   * recurring characters (AGENDA_SCENES or more logged scenes) who have none yet. Nudged at close_chapter.
   */
  async agendas(campaign: Campaign): Promise<{ agendas: { note: GmNote; entity: Entity | null }[]; missing: { entity: Pick<Entity, "id" | "slug" | "name">; scenes: number }[] }> {
    const notes = (await this.storage.listGmNotes(campaign.id)).filter((n) => n.kind === "agenda");
    const agendas: { note: GmNote; entity: Entity | null }[] = [];
    for (const note of notes) agendas.push({ note, entity: await this.storage.getEntityBySlug(campaign.worldId, note.key) });
    const have = new Set(notes.map((n) => n.key));
    const missing = (await this.recurringCharacters(campaign, AGENDA_SCENES))
      .filter((r) => !have.has(r.entity.slug))
      .map((r) => ({ entity: { id: r.entity.id, slug: r.entity.slug, name: r.entity.name }, scenes: r.scenes }));
    return { agendas, missing };
  }

  /**
   * GM health (round C): what play has left undone, from stored data only. Logged scenes without a story time, an
   * unlogged scene, recurring characters with no voice card or agenda, characters with no To the PC label, threads
   * gone quiet, the review backlog, how often updates supersede, the voice audit count, and standing continuity
   * checks (the newest death, item and faction-shift updates against quick facts, and the last scene's cast).
   */
  async health(campaign: Campaign): Promise<GmHealth> {
    const pcId = (await this.pcEntity(campaign))?.id ?? null;
    const scenes = (await this.storage.listScenes(campaign.id)).sort((a, b) => a.chapter - b.chapter || a.number - b.number);
    const logged = scenes.filter((x) => x.loggedAt);
    const updates = await this.storage.listUpdates(campaign.id);
    const live = updates.filter((u) => u.status === "confirmed" || u.status === "proposed");
    const checks: ContinuityCheck[] = [];
    const newest = new Map<string, (typeof live)[number]>();
    for (const u of live) {
      if (u.type === "death") checks.push(...(await updateChecks(this.storage, campaign, u, pcId)));
      else if (u.type === "item" || u.type === "faction-shift") for (const id of u.entityIds) { const k = `${u.type}:${id}`; if ((newest.get(k)?.seq ?? -1) < u.seq) newest.set(k, u); }
    }
    for (const u of new Set(newest.values())) checks.push(...(await updateChecks(this.storage, campaign, u, pcId)));
    const last = logged.at(-1);
    if (last) {
      const present: Entity[] = [];
      for (const id of last.presentEntityIds) { const e = await this.storage.getEntity(id); if (e) present.push(e); }
      const place = last.placeEntityId ? await this.storage.getEntity(last.placeEntityId) : null;
      checks.push(...(await presenceChecks(this.storage, campaign, present, place, pcId)));
    }
    const seen = new Set<string>();
    const standing = checks.filter((c) => { const k = `${c.kind}:${c.entity.id}`; if (seen.has(k)) return false; seen.add(k); return true; });
    const anchor = await this.storage.getVoiceAnchor(campaign.id);
    const ag = await this.agendas(campaign);
    return {
      loggedScenes: logged.length,
      missingStoryTime: logged.filter((x) => !x.storyTime?.trim()),
      unloggedScene: await this.unloggedScene(campaign.id),
      missingVoice: await this.missingVoice(campaign),
      looseVoice: await this.looseVoice(campaign),
      missingAgendas: ag.missing,
      missingToPc: await this.missingToPc(campaign),
      thinCanon: await this.thinCanon(campaign),
      voiceRefreshes: scenes.map((x) => ({ scene: { id: x.id, chapter: x.chapter, number: x.number, logged: !!x.loggedAt }, count: x.voiceRefreshes.length, last: x.voiceRefreshes.at(-1) ?? null })),
      staleThreads: await this.staleThreads(campaign),
      updates: {
        live: live.length,
        proposed: live.filter((u) => u.status === "proposed").length,
        superseding: live.filter((u) => u.supersedesId).length,
        superseded: updates.filter((u) => u.status === "superseded").length,
        retracted: updates.filter((u) => u.status === "retconned").length,
        missingStoryTime: live.filter((u) => !u.storyTime?.trim()).length,
      },
      voice: anchor ? { scenesSinceAudit: anchor.scenesSinceAudit, every: VOICE_AUDIT_SCENES } : null,
      drift: (await this.checkedScenes(campaign)).filter((x) => x.stats.words > 0),
      checks: standing,
    };
  }

  /**
   * The canon slots a page lacks, read with this campaign's layer when there is one (SPEC "Canon pages"); null when
   * the page isn't a canon character. A character other than the PC also needs a To the PC line in a campaign.
   */
  async canonGapsOf(entityId: string, campaignId: string | null): Promise<string[] | null> {
    const page = await this.storage.getPage(entityId, { campaignId });
    if (!page) return null;
    const campaign = campaignId ? await this.storage.getCampaign(campaignId) : null;
    const pc = campaign ? await this.pcEntity(campaign) : null;
    return canonGaps(page, { toPc: !!campaign && page.id !== pc?.id });
  }

  /** Canon characters in the campaign (other than the PC) whose page still lacks canon slots, by name. */
  async thinCanon(campaign: Campaign): Promise<ThinCanonPage[]> {
    const pc = await this.pcEntity(campaign);
    const out: ThinCanonPage[] = [];
    for (const e of await this.storage.listEntities(campaign.worldId, { campaignId: campaign.id, type: "character" })) {
      if (e.id === pc?.id || !CANON_SOURCES.has(e.source)) continue;
      const page = await this.storage.getPage(e.id, { campaignId: campaign.id });
      const missing = page ? canonGaps(page, { toPc: true }) : null;
      if (missing?.length) out.push({ entity: { id: e.id, slug: e.slug, name: e.name }, missing });
    }
    return out.sort((a, b) => a.entity.name.localeCompare(b.entity.name));
  }

  /** Characters other than the PC whose page has no "To the PC" section in this campaign. */
  private async missingToPc(campaign: Campaign): Promise<Pick<Entity, "id" | "slug" | "name">[]> {
    const pc = await this.pcEntity(campaign);
    const out = [];
    for (const e of await this.storage.listEntities(campaign.worldId, { campaignId: campaign.id, type: "character" })) {
      if (e.id === pc?.id) continue;
      const page = await this.storage.getPage(e.id, { campaignId: campaign.id });
      if (!page || !findToPcSection(page.sections)?.bodyMd.trim()) out.push({ id: e.id, slug: e.slug, name: e.name });
    }
    return out;
  }

  async closeSession(sessionId: string): Promise<Result<Session>> {
    const s = await this.storage.getSession(sessionId);
    if (!s) return refuse("not_found", `No session ${sessionId}.`);
    return ok(await this.storage.closeSession(sessionId));
  }

  private async campaignCreatedAt(campaignId: string): Promise<string> {
    const [v] = await this.storage.listVersions({ objectType: "campaign", objectId: campaignId });
    return v?.createdAt ?? "";
  }

  private async openSession(sessionId: string): Promise<Result<{ session: Session; campaign: Campaign }>> {
    const session = await this.storage.getSession(sessionId);
    if (!session) return refuse("not_found", `No session ${sessionId}. Call open_campaign first.`);
    if (session.closedAt) return refuse("session_closed", "This session was closed by a newer open_campaign. Call open_campaign again.");
    return ok({ session, campaign: (await this.storage.getCampaign(session.campaignId))! });
  }

  // ================= change feed =================

  /** Every user-authored version after `since` that belongs to this campaign or its world, grouped by entity. */
  async changeFeed(campaign: Campaign, since: string): Promise<ChangeGroup[]> {
    const groups = new Map<string, ChangeGroup>();
    for (const v of await this.storage.listVersions({ author: "user", since })) {
      for (const place of await this.placesOf(v, campaign)) {
        const g = groups.get(place.key) ?? { entity: place.entity, label: place.label, changes: [] };
        g.changes.push(v);
        groups.set(place.key, g);
      }
    }
    return [...groups.values()];
  }

  /**
   * The changelog: every change, AI and user, to this campaign and its world, oldest first.
   * Built from `versions`, so nothing is ever missing from it.
   */
  async changelog(campaignId: string, opts: { since?: string; author?: "ai" | "user" } = {}): Promise<Result<ChangelogEntry[]>> {
    const campaign = await this.storage.getCampaign(campaignId);
    if (!campaign) return refuse("not_found", `No campaign ${campaignId}.`);
    const entries: ChangelogEntry[] = [];
    for (const v of await this.storage.listVersions({ ...(opts.since && { since: opts.since }), ...(opts.author && { author: opts.author }) })) {
      const places = await this.placesOf(v, campaign);
      if (!places.length) continue;
      entries.push({
        at: v.createdAt,
        author: v.author,
        editKind: v.editKind,
        reason: v.reason,
        objectType: v.objectType,
        objectId: v.objectId,
        about: places.map((p) => p.label),
        action: v.before === null ? "created" : "changed",
        fields: changedFields(v.before, v.after),
        versionId: v.id,
      });
    }
    return ok(entries);
  }

  /** Where a version belongs for this campaign: one entry per entity it touches, or none if out of scope. */
  private async placesOf(v: Version, campaign: Campaign): Promise<{ key: string; entity: Entity | null; label: string }[]> {
    const snap = (v.after ?? v.before) as Record<string, unknown> | null;
    const inScope = (e: Entity | null): e is Entity =>
      !!e && e.worldId === campaign.worldId && (e.campaignId === null || e.campaignId === campaign.id);
    const forEntity = (e: Entity) => [{ key: e.id, entity: e, label: e.slug }];
    switch (v.objectType) {
      case "entity": {
        const e = await this.storage.getEntity(v.objectId);
        return inScope(e) ? forEntity(e) : [];
      }
      case "section": {
        const sec = snap as unknown as Section;
        if (sec.campaignId && sec.campaignId !== campaign.id) return [];
        const e = await this.storage.getEntity(sec.entityId);
        return inScope(e) ? forEntity(e) : [];
      }
      case "update": {
        const u = snap as unknown as Update;
        if (u.campaignId !== campaign.id) return [];
        if (!u.entityIds.length) return [{ key: "(updates)", entity: null, label: "updates" }];
        const out = [];
        for (const id of u.entityIds) {
          const e = await this.storage.getEntity(id);
          if (e) out.push(...forEntity(e));
        }
        return out;
      }
      case "ruling": {
        const r = snap as unknown as Ruling;
        return r.worldId === campaign.worldId && (r.campaignId === null || r.campaignId === campaign.id)
          ? [{ key: "(rulings)", entity: null, label: "rulings" }]
          : [];
      }
      case "scene":
        return (snap as unknown as Scene).campaignId === campaign.id ? [{ key: "(scenes)", entity: null, label: "scenes" }] : [];
      case "timeline_entry": {
        const t = snap as unknown as TimelineEntry;
        return t.worldId === campaign.worldId && (t.campaignId === null || t.campaignId === campaign.id) ? [{ key: "(timeline)", entity: null, label: "timeline" }] : [];
      }
      case "campaign":
        return v.objectId === campaign.id ? [{ key: "(campaign)", entity: null, label: "campaign settings" }] : [];
      case "world":
        return v.objectId === campaign.worldId ? [{ key: "(world)", entity: null, label: "world" }] : [];
      case "chapter":
        return (snap as unknown as Chapter).campaignId === campaign.id ? [{ key: "(chapters)", entity: null, label: "chapter recaps" }] : [];
      case "voice_passage":
        return (snap as unknown as VoicePassage).campaignId === campaign.id ? [{ key: "(passages)", entity: null, label: "favorite passages" }] : [];
      case "voice_anchor": {
        // The audit count ticks on every logged scene; that bookkeeping alone isn't a change worth listing.
        const real = v.before === null || changedFields(v.before, v.after).some((f) => f !== "scenesSinceAudit");
        return v.objectId === campaign.id && real ? [{ key: "(voice)", entity: null, label: "voice" }] : [];
      }
      default:
        return [];
    }
  }

  // ================= reads =================

  /** Context for a scene. Logs every returned entity as read; starts a scene unless the last one is unlogged. */
  async getContext(input: { sessionId: string; present: string[]; place?: string; threads?: string[]; full?: boolean }): Promise<Result<SceneContext>> {
    const open = await this.openSession(input.sessionId);
    if (!open.ok) return open;
    const { campaign, session } = open.value;

    const present = await this.resolveAll(campaign, input.present);
    if (!present.ok) return present;
    let place: Entity | null = null;
    if (input.place) {
      const r = await this.resolve(campaign, input.place);
      if (!r.ok) return r;
      place = r.value;
    }

    const warnings: string[] = [];
    let scene = await this.unloggedScene(campaign.id);
    if (scene) warnings.push(unloggedWarning(scene));
    else {
      scene = await this.storage.createScene(
        { campaignId: campaign.id, chapter: campaign.currentChapter, placeEntityId: place?.id ?? null, presentEntityIds: present.value.map((e) => e.id) },
        AI("get_context"),
      );
    }

    const all = dedupe([...(place ? [place] : []), ...present.value]);
    // Short pages (SPEC "Short pages"): a page that was in an earlier scene of this chat and was read in it.
    const chatScenes = (await this.storage.listScenes(campaign.id)).filter((x) => x.startedAt >= session.openedAt && x.id !== scene!.id);
    const chatSceneIds = new Set(chatScenes.map((x) => x.id));
    const inChat = new Set(chatScenes.flatMap((x) => [...x.presentEntityIds, ...(x.placeEntityId ? [x.placeEntityId] : [])]));
    const seen = new Set<string>();
    if (!input.full) for (const e of all) if (inChat.has(e.id) && (await this.storage.hasRead(input.sessionId, e.id))) seen.add(e.id);
    await this.storage.recordReads(input.sessionId, all.map((e) => e.id));
    const entities = [];
    const pcId = (await this.pcEntity(campaign))?.id ?? null;
    for (const e of all) entities.push(await assembleEntityContext(this.storage, campaign, e, pcId, { digest: true }));
    const rulings = await this.storage.listRulings(campaign.worldId, campaign.id);
    const anchor = await this.storage.getVoiceAnchor(campaign.id);
    // Facts to honor: the PC first, then the others present, then the place.
    const honorOrder = [
      ...entities.filter((c) => c.entity.id === pcId),
      ...entities.filter((c) => c.entity.id !== pcId && c.entity.id !== place?.id),
      ...entities.filter((c) => c.entity.id === place?.id),
    ];
    const texts = [
      ...rulings.map((r) => r.text),
      ...entities.flatMap((c) => [
        c.entity.summary,
        ...c.items.map((i) => (i.kind === "summary" ? i.text : i.kind === "section" ? i.section.bodyMd : i.update.bodyMd)),
        ...c.knows.map((u) => u.bodyMd),
      ]),
    ];
    // Where we left off, threads in play, and who last shared a scene with the PC.
    const logged = (await this.storage.listScenes(campaign.id)).filter((x) => x.loggedAt && x.id !== scene!.id);
    logged.sort((a, b) => b.chapter - a.chapter || b.number - a.number);
    const recent: SceneRef[] = [];
    for (const x of logged.slice(0, RECAP_SCENES)) recent.push(await this.sceneRef(x));
    const lastWithPc: Record<string, SceneRef | null> = {};
    for (const e of all) {
      if (e.id === pcId) continue;
      const hit = place && e.id === place.id
        ? logged.find((x) => x.placeEntityId === e.id)
        : logged.find((x) => x.presentEntityIds.includes(e.id) && (!pcId || x.presentEntityIds.includes(pcId)));
      lastWithPc[e.id] = hit ? await this.sceneRef(hit) : null;
    }
    const openThreads = (await this.storage.listThreads(campaign.id)).filter((t) => t.state === "open");
    const threads: SceneContext["threads"] = [];
    for (const q of input.threads ?? []) {
      const t = findThread(openThreads, q);
      if (!t) {
        warnings.push(`No open thread "${q}". Open threads: ${openThreads.map((t) => `"${t.title}"`).join(", ") || "none"}.`);
        continue;
      }
      if (!threads.some((x) => x.thread.id === t.id)) threads.push({ thread: t, why: "asked for" });
    }
    const slugs = new Map(all.map((e) => [e.slug, e.name]));
    for (const t of openThreads) {
      if (threads.some((x) => x.thread.id === t.id)) continue;
      const hits = t.tags.filter((tag) => slugs.has(tag)).map((tag) => slugs.get(tag)!);
      if (hits.length) threads.push({ thread: t, why: `tagged ${hits.join(", ")}` });
    }
    const sorted = sortRulings(rulings, new Set(entities.map((c) => c.entity.id)));
    return ok({
      scene,
      entities: entities.map((c) => (seen.has(c.entity.id) ? shortContext(c, chatSceneIds) : c)),
      rulings: [...sorted.play, ...sorted.canon],
      voiceAnchor: anchor,
      glossary: sortTerms(termsNamedIn(await this.glossary(campaign.worldId, campaign.id), texts)),
      warnings,
      recap: { now: await this.storyNow(campaign), asOf: campaign.asOfStoryTime ?? null, recent },
      threads,
      lastWithPc,
      checks: await presenceChecks(this.storage, campaign, present.value, place, pcId),
      agendas: await this.presentAgendas(campaign, present.value),
      pacing: await this.pacing(campaign, scene, place),
      beforeYouWrite: await this.closingBlock(campaign, entities, honorOrder, pcId, rulings, anchor),
    });
  }

  /**
   * The Before you write block for the scene in progress, without opening a new one (MCP `refresh_voice`, SPEC
   * "Re-anchoring"): a scene runs several turns, so the GM re-reads it mid-scene. Uses the unlogged scene's cast and
   * place, or the last logged scene's when none is open. Records no reads and writes no content: it stamps the call on
   * that scene (`voiceRefreshes`, bookkeeping without a `versions` row) so GM health and log_scene can show it ran.
   */
  async refreshVoice(input: { sessionId: string; count?: boolean; present?: string[]; place?: string }): Promise<Result<{ scene: Scene | null; beforeYouWrite: BeforeYouWrite; pcCard: VoiceCard | null }>> {
    const open = await this.openSession(input.sessionId);
    if (!open.ok) return open;
    const { campaign } = open.value;
    const latest = (await this.storage.getLatestScene(campaign.id)) ?? null;
    // write_scene reads the voice for another model; that isn't the GM refreshing it.
    const scene = latest && input.count !== false ? await this.storage.noteVoiceRefresh(latest.id) : latest;
    const pcId = (await this.pcEntity(campaign))?.id ?? null;
    // write_scene names its own cast: the open scene may be an earlier one, with other people in it.
    const named: string[] = [];
    for (const name of input.present ? [...input.present, ...(input.place ? [input.place] : [])] : []) {
      const r = await this.storage.resolveEntity(campaign.worldId, name, { campaignId: campaign.id });
      if (r.status === "resolved" && !named.includes(r.entity.id)) named.push(r.entity.id);
    }
    const ids = input.present ? named : scene ? [...new Set([...(pcId && scene.presentEntityIds.includes(pcId) ? [pcId] : []), ...scene.presentEntityIds, ...(scene.placeEntityId ? [scene.placeEntityId] : [])])] : [];
    const entities: EntityContext[] = [];
    for (const id of ids) {
      const e = await this.storage.getEntity(id);
      if (e && e.status !== "rejected") entities.push(await assembleEntityContext(this.storage, campaign, e, pcId, { digest: true }));
    }
    const anchor = await this.storage.getVoiceAnchor(campaign.id);
    const rulings = await this.storage.listRulings(campaign.worldId, campaign.id);
    // The block leaves the PC's own card out, because the GM never speaks for them. Another model telling the scene from inside the PC needs it.
    const pcCard = voiceCards(entities.filter((c) => c.entity.id === pcId), null, findVoiceSection)[0] ?? null;
    return ok({ scene, beforeYouWrite: await this.closingBlock(campaign, entities, entities, pcId, rulings, anchor), pcCard });
  }

  private async presentAgendas(campaign: Campaign, present: Entity[]): Promise<SceneContext["agendas"]> {
    const notes = (await this.storage.listGmNotes(campaign.id)).filter((n) => n.kind === "agenda");
    const out: SceneContext["agendas"] = [];
    for (const e of present) {
      const note = notes.find((n) => n.key === e.slug);
      if (note && e.type === "character") out.push({ entity: { id: e.id, slug: e.slug, name: e.name }, note });
    }
    return out;
  }

  /** The pacing line: chapter and scene number, chapter length so far, scenes since a major turn, and a place run. */
  private async pacing(campaign: Campaign, scene: Scene, place: Entity | null): Promise<Pacing> {
    const logged = (await this.storage.listScenes(campaign.id)).filter((x) => x.loggedAt && x.id !== scene.id);
    logged.sort((a, b) => b.chapter - a.chapter || b.number - a.number);
    const closed = (await this.storage.listChapters(campaign.id)).filter((c) => c.closedAt);
    const sizes = closed.map((c) => logged.filter((x) => x.chapter === c.number).length).filter((n) => n > 0);
    const majors = new Set(
      (await this.storage.listUpdates(campaign.id, { status: ["confirmed", "proposed"] })).filter((u) => u.severity === "major" && u.sceneId).map((u) => u.sceneId!),
    );
    const at = logged.findIndex((x) => majors.has(x.id));
    let samePlace = 0;
    if (place) while (samePlace < logged.length && logged[samePlace]!.placeEntityId === place.id) samePlace++;
    return {
      chapter: scene.chapter,
      scene: scene.number,
      avgChapterScenes: sizes.length ? Math.round((sizes.reduce((a, b) => a + b, 0) / sizes.length) * 10) / 10 : null,
      sinceMajor: at === -1 ? null : at,
      samePlace,
      setting: campaign.settings?.pacing?.trim() || null,
    };
  }

  private async sceneRef(scene: Scene): Promise<SceneRef> {
    const p = scene.placeEntityId ? await this.storage.getEntity(scene.placeEntityId) : null;
    return { scene, place: p ? { id: p.id, slug: p.slug, name: p.name } : null };
  }

  /**
   * Who knows what about one page (SPEC `who_knows`): its secret sections, secret quick facts and the live updates
   * about it, each with its knowers. With `character`, each item says whether that character knows it. `about`
   * keeps the items whose text names any of its words. Marks the subject (and the character) as read.
   */
  async whoKnows(input: { sessionId: string; subject: string; character?: string; about?: string }): Promise<Result<WhoKnows>> {
    const open = await this.openSession(input.sessionId);
    if (!open.ok) return open;
    const { campaign } = open.value;
    const r = await this.resolve(campaign, input.subject);
    if (!r.ok) return r;
    const subject = r.value;
    let character: Entity | null = null;
    if (input.character) {
      const c = await this.resolve(campaign, input.character);
      if (!c.ok) return c;
      character = c.value;
    }
    await this.storage.recordReads(input.sessionId, [subject.id, ...(character ? [character.id] : [])]);
    const pc = await this.pcEntity(campaign);
    const names = async (ids: string[]) => {
      const out: WhoKnows["items"][number]["knowers"] = [];
      for (const id of ids) {
        const e = await this.storage.getEntity(id);
        if (e) out.push({ id: e.id, slug: e.slug, name: e.name });
      }
      return out.sort((a, b) => a.name.localeCompare(b.name));
    };
    const items: WhoKnows["items"] = [];
    const add = (kind: WhoKnows["items"][number]["kind"], label: string, text: string, ids: string[], everyone: boolean, knowers: WhoKnows["items"][number]["knowers"]) =>
      items.push({
        kind,
        label,
        text,
        knowers,
        pcKnows: everyone || (!!pc && ids.includes(pc.id)),
        known: character ? everyone || ids.includes(character.id) || character.id === subject.id : null,
      });
    for (const it of await this.secretItems(campaign, subject, pc?.id ?? null)) add(it.kind, it.label, it.text, it.knowers, false, await names(it.knowers));
    const words = (input.about ?? "").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2);
    const kept = words.length ? items.filter((i) => words.some((w) => `${i.label} ${i.text}`.toLowerCase().includes(w))) : items;
    return ok({ subject, character, pc, items: kept });
  }

  /** A page's secret sections, secret quick facts and live updates, each with its knowers' ids. Used by who_knows and the leak check. */
  private async secretItems(campaign: Campaign, subject: Entity, pcId: string | null): Promise<{ kind: "section" | "fact" | "update"; id: string; label: string; text: string; knowers: string[] }[]> {
    const out: { kind: "section" | "fact" | "update"; id: string; label: string; text: string; knowers: string[] }[] = [];
    const page = await this.storage.getPage(subject.id, { campaignId: campaign.id });
    for (const sec of page?.sections ?? []) {
      if (sec.visibility !== "secret") continue;
      out.push({ kind: "section", id: sec.id, label: `Secret section "${sec.heading}"`, text: sec.bodyMd, knowers: await this.storage.listKnowers("section", sec.id) });
    }
    for (const f of await describeFacts(this.storage, subject, campaign.id, pcId)) {
      if (f.fact.visibility !== "secret") continue;
      out.push({ kind: "fact", id: f.fact.id, label: `Secret quick fact ${f.label}`, text: f.text, knowers: await this.storage.listKnowers("fact", f.fact.id) });
    }
    for (const u of await this.storage.listUpdates(campaign.id, { entityId: subject.id, status: ["confirmed", "proposed"] })) {
      out.push({ kind: "update", id: u.id, label: `Update #${u.seq} (${u.type}${u.status === "proposed" ? ", proposed" : ""})`, text: u.bodyMd, knowers: await this.storage.listKnowers("update", u.id) });
    }
    return out;
  }

  /**
   * Leak check (SPEC "Continuity checks"): wording the PC can see (the scene summary and updates the PC knows) that
   * repeats a phrase from something about the scene's pages the PC doesn't know. Built from stored text only.
   */
  private async leakChecks(campaign: Campaign, pages: Entity[], shown: { label: string; text: string }[], skip: Set<string>, pcId: string | null): Promise<ContinuityCheck[]> {
    if (!pcId) return [];
    const out: ContinuityCheck[] = [];
    for (const e of pages) {
      for (const it of await this.secretItems(campaign, e, pcId)) {
        if (skip.has(it.id) || it.knowers.includes(pcId)) continue;
        for (const s of shown) {
          const phrase = it.kind === "fact" ? containsPhrase(s.text, it.text) : sharedPhrase(s.text, it.text);
          if (!phrase) continue;
          out.push({
            kind: "possible_leak",
            entity: { id: e.id, slug: e.slug, name: e.name },
            secret: true,
            text: `${s.label} repeats "${phrase}" from ${e.name}'s ${it.label.charAt(0).toLowerCase()}${it.label.slice(1)}, which the PC doesn't know. If the PC didn't learn it, reword it (amend_log); if they did, name the PC in secrets_learned or the update's knows.`,
          });
          break;
        }
      }
    }
    return out;
  }

  /**
   * Wording in a scene brief that repeats something the PC doesn't know about a page in the scene (MCP `write_scene`):
   * the prose writer sees the whole brief, so such a line could end up in front of the player. Reads only.
   */
  async briefLeaks(input: { sessionId: string; pages: string[]; text: string }): Promise<Result<ContinuityCheck[]>> {
    const open = await this.openSession(input.sessionId);
    if (!open.ok) return open;
    const { campaign } = open.value;
    const pages: Entity[] = [];
    for (const name of input.pages) {
      const r = await this.storage.resolveEntity(campaign.worldId, name, { campaignId: campaign.id });
      if (r.status === "resolved" && !pages.some((p) => p.id === r.entity.id)) pages.push(r.entity);
    }
    const pcId = (await this.pcEntity(campaign))?.id ?? null;
    return ok(await this.leakChecks(campaign, pages, [{ label: "The brief", text: input.text }], new Set(), pcId));
  }

  /** Every term on the world's Glossary page, with this campaign's sections when given (secret ones marked). */
  async glossary(worldId: string, campaignId: string | null): Promise<GlossaryTerm[]> {
    const e = await this.storage.getEntityBySlug(worldId, GLOSSARY_SLUG);
    if (!e || e.status === "rejected" || (e.campaignId && e.campaignId !== campaignId)) return [];
    const page = await this.storage.getPage(e.id, { campaignId });
    return page ? glossaryTerms(page.sections) : [];
  }

  async readEntity(input: { sessionId: string; ref: string }): Promise<Result<{ page: EntityPage; context: EntityContext }>> {
    const open = await this.openSession(input.sessionId);
    if (!open.ok) return open;
    const { campaign } = open.value;
    const r = await this.resolve(campaign, input.ref);
    if (!r.ok) return r;
    await this.storage.recordReads(input.sessionId, [r.value.id]);
    return ok({
      page: (await this.storage.getPage(r.value.id, { campaignId: campaign.id }))!,
      context: await assembleEntityContext(this.storage, campaign, r.value, (await this.pcEntity(campaign))?.id ?? null),
    });
  }

  // ================= AI writes =================

  /**
   * AI edit of a page during play. Needs a read this session; refused on user-locked sections.
   * Edits apply directly to the page (Parker's call, 2026-11-24): an existing section is changed where it
   * lives, and a new section joins the entity's own layer. Every edit is a `versions` row, so it shows in
   * `changelog`.
   *
   * During worldbuilding there is no campaign session: pass `worldId` instead to edit a world page. No read is
   * required then, and a confirmed page Claude changes goes back to proposed unless the world runs on autopilot,
   * so nothing Claude drafts in Phase 0 skips the approval mode. `source` moves a page between canon, invention
   * and unverified (for instance, to canon once the user confirms an unverified page); rulings come only from the user.
   */
  async editEntity(input: {
    sessionId?: string;
    worldId?: string;
    entity: string;
    summary?: string;
    source?: Entity["source"];
    sections?: SectionEdit[];
    /**
     * During play: who in the story knows the new text (UX review #1). When the PC isn't among them, a change to a
     * public section is written to a secret companion section (key `<key>-secret`) known to these characters, so
     * the player view keeps the old text until log_scene secrets_learned names the PC. Left out, everyone knows.
     */
    knows?: string[];
    /** Quick facts to set (field → value; null or "" clears it). During play they go to the campaign layer. */
    facts?: Record<string, string | null>;
    /** The page this one sits inside (a reference); null or "" takes it out of its parent. */
    parent?: string | null;
  }): Promise<Result<EntityPage>> {
    let campaign: Campaign | null = null;
    let world: World | null = null;
    let entity: Entity;
    if (input.sessionId) {
      const open = await this.openSession(input.sessionId);
      if (!open.ok) return open;
      campaign = open.value.campaign;
      const r = await this.resolve(campaign, input.entity);
      if (!r.ok) return r;
      entity = r.value;
      const read = await this.requireRead(input.sessionId, entity);
      if (!read.ok) return read;
    } else if (input.worldId) {
      world = await this.storage.getWorld(input.worldId);
      if (!world) return refuse("not_found", `No world ${input.worldId}. Call list_worlds.`);
      const r = await this.resolveIn(world.id, null, input.entity);
      if (!r.ok) return r;
      entity = r.value;
    } else {
      return refuse("invalid", "Give campaign_id during play, or world_id while building the world.");
    }
    if (input.source !== undefined) {
      if (!Source.safeParse(input.source).success || input.source === "ruling") {
        return refuse("invalid", "source must be canon, invention or unverified; rulings come from the user (record_ruling).");
      }
    }
    const where = campaign ? `in campaign "${campaign.name}"` : `while building world "${world!.name}"`;

    // Who knows the new text. Only during play; the PC knowing it (or no list) means a normal edit.
    let knowers: Entity[] | null = null;
    if (input.knows !== undefined) {
      if (!campaign) return refuse("invalid", "knows is for edits during play (campaign_id); while building the world everything is GM knowledge.");
      const r = await this.resolveAll(campaign, input.knows);
      if (!r.ok) return r;
      const pc = await this.pcEntity(campaign);
      if (!pc || !r.value.some((e) => e.id === pc.id)) knowers = r.value;
      if (knowers && input.summary !== undefined) {
        return refuse(
          "invalid",
          `The summary is public and the PC doesn't know this. Leave the summary as the PC would see it, and put the new fact in a section (with knows), or log it with log_scene as an update with knows.`,
        );
      }
    }

    const edits = [];
    for (const raw of input.sections ?? []) {
      const p = SectionEdit.safeParse(raw);
      if (!p.success) return refuse("invalid", `Section edit: ${p.error.issues.map((i) => i.message).join("; ")}`);
      const edit = p.data;
      if (entity.type === "character" && isToPcKey(edit.key)) {
        edit.key = TO_PC_KEY;
        if (edit.heading) edit.heading = TO_PC_HEADING;
      }
      const long = edit.key === TO_PC_KEY && entity.type === "character" && edit.body !== undefined ? toPcTooLong(edit.body) : null;
      if (long) return refuse("invalid", long);
      if (edit.body !== undefined && hasLevel2Heading(edit.body)) {
        return refuse("invalid", `Section "${edit.key}": use ### or deeper inside a section body, not ##.`);
      }
      const base = await this.findSection(entity.id, edit.key, null);
      const overlay = campaign ? await this.findSection(entity.id, edit.key, campaign.id) : null;
      const locked = [overlay, base].find((s) => s?.lockedByUser);
      if (locked) {
        return refuse(
          "locked_by_user",
          `Section "${edit.key}" of ${entity.slug} is locked because the user edited it. Don't edit it; log an update with proposes_section {entity: "${entity.slug}", key: "${edit.key}"} to propose the change for the user to review.`,
          { ref: entity.slug },
        );
      }
      if (!overlay && !base && !edit.heading && edit.key !== TO_PC_KEY) {
        return refuse("invalid", `${entity.slug} has no section "${edit.key}". Give a heading to add it.`);
      }
      const current = overlay ?? base;
      const visibility = edit.visibility ?? current?.visibility ?? "public";
      if (knowers && visibility === "public" && edit.body !== undefined && edit.key !== TO_PC_KEY) {
        // The PC doesn't know this yet: keep the public text and write the new text as a secret beside it.
        const key = `${edit.key}-secret`;
        const heading = `${edit.heading ?? current?.heading ?? edit.key} (secret)`;
        const existing = await this.findSection(entity.id, key, campaign!.id);
        if (existing?.lockedByUser) {
          return refuse("locked_by_user", `Section "${key}" of ${entity.slug} is locked because the user edited it. Log an update with proposes_section instead.`, { ref: entity.slug });
        }
        edits.push({ edit: { key, heading, body: edit.body, visibility: "secret" as const }, base: null, overlay: existing, secretFor: knowers });
        continue;
      }
      edits.push({ edit, base, overlay, secretFor: knowers && visibility === "secret" ? knowers : null });
    }

    // Quick facts: during play the campaign layer, while building the world the world layer. A fact the PC
    // doesn't know (knows without the PC) is stored as secret with those knowers.
    let facts: { facts: Fact[]; set: Fact[] } | null = null;
    if (input.facts && Object.keys(input.facts).length) {
      const merged = await mergeFacts(entity, input.facts, campaign?.id ?? null, knowers ? "secret" : "public", (ref) =>
        this.resolveIn(entity.worldId, campaign?.id ?? null, ref),
      );
      if (!merged.ok) return merged;
      facts = merged.value;
    }

    let parentId: string | null | undefined;
    if (input.parent !== undefined) {
      const p = await this.parentFor(entity, input.parent, campaign?.id ?? null);
      if (!p.ok) return p;
      if (p.value !== entity.parentId) parentId = p.value;
    }

    // In worldbuilding, a changed page goes back through the approval mode.
    const contentChange = input.summary !== undefined || edits.length > 0 || !!facts || parentId !== undefined;
    const reopen = !campaign && contentChange && entity.status === "confirmed" && pageStatusFor(world!) === "proposed";
    const entityPatch = {
      ...(input.summary !== undefined && { summary: input.summary }),
      ...(input.source !== undefined && input.source !== entity.source && { source: input.source }),
      ...(reopen && { status: "proposed" as const }),
      ...(facts && { facts: facts.facts }),
      ...(parentId !== undefined && { parentId }),
    };
    if (Object.keys(entityPatch).length) {
      await this.storage.updateEntity(entity.id, entityPatch, AI(`edit_entity ${where}`));
    }
    if (facts && knowers?.length) {
      for (const f of facts.set) await this.storage.addFactKnowers(entity.id, f.id, knowers.map((e) => e.id), AI(`edit_entity ${where}: who knows`));
    }
    for (const { edit, base, overlay, secretFor } of edits) {
      // A secret companion (knows without the PC) lives in this campaign only, like any fact from play.
      const perCampaign = !!campaign && (edit.key === TO_PC_KEY || (!!secretFor && edit.key.endsWith("-secret") && !base));
      const target = perCampaign ? overlay : (overlay ?? base);
      let sectionId: string;
      if (target) {
        sectionId = (
          await this.storage.updateSection(
            target.id,
            { ...(edit.heading && { heading: edit.heading }), ...(edit.body !== undefined && { bodyMd: edit.body }), ...(edit.visibility && { visibility: edit.visibility }) },
            AI(`edit_entity ${where}`),
          )
        ).id;
      } else {
        sectionId = (
          await this.storage.addSection(
            entity.id,
            { campaignId: perCampaign ? campaign!.id : entity.campaignId, key: edit.key, heading: edit.heading ?? TO_PC_HEADING, bodyMd: edit.body ?? "", visibility: edit.visibility ?? "public" },
            AI(`edit_entity ${where}`),
          )
        ).id;
      }
      if (secretFor?.length) await this.storage.addSectionKnowers(sectionId, secretFor.map((e) => e.id), AI(`edit_entity ${where}: who knows`));
    }
    return ok((await this.storage.getPage(entity.id, { campaignId: campaign?.id ?? null }))!);
  }

  /** Main write path. The scene is logged; each update is accepted or refused on its own. */
  async logScene(input: {
    sessionId: string;
    summary: string;
    present: string[];
    place?: string;
    updates: UpdateInput[];
    threadChanges?: ThreadChange[];
    pcChanges?: Record<string, unknown>;
    /** Secret sections a character learned in the scene; the PC learning one shows it in the player view. */
    secretsLearned?: SecretLearned[];
    /** When the scene happens in the story. Moves the campaign's "now"; updates without their own story time take it. */
    storyTime?: string;
    /** The scene's narration as posted, for the prose check (SPEC "Prose check"). Counted, never stored. */
    prose?: string;
    /** Rules the GM's own audit found broken in this scene (short ruling ids); counted toward repeat slips. */
    slips?: string[];
    /** Each speaker whose lines the GM checked against their voice card, and what it changed (SPEC "Voice check on log_scene"). */
    voiceCheck?: { speaker: string; fixed: string }[];
  }): Promise<Result<SceneLogged>> {
    const open = await this.openSession(input.sessionId);
    if (!open.ok) return open;
    const { campaign } = open.value;
    const present = await this.resolveAll(campaign, input.present);
    if (!present.ok) return present;
    let place: Entity | null = null;
    if (input.place) {
      const r = await this.resolve(campaign, input.place);
      if (!r.ok) return r;
      place = r.value;
    }
    // Everyone in the scene and its place count as read: the GM just narrated them.
    const inScene = new Set([...present.value.map((e) => e.id), ...(place ? [place.id] : [])]);
    const unreadPages = new Map<string, Entity>();

    // Thread and PC sheet changes are checked up front too; a bad one refuses the whole call.
    const threadPlan: { existing: Thread | null; change: z.infer<typeof ThreadChange> }[] = [];
    const threads = await this.storage.listThreads(campaign.id);
    for (const raw of input.threadChanges ?? []) {
      const p = ThreadChange.safeParse(raw);
      if (!p.success) return refuse("invalid", `Thread change: ${p.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
      const c = p.data;
      if (c.thread) {
        const t = findThread(threads, c.thread);
        if (!t) {
          return refuse("not_found", `No thread "${c.thread}". Open threads: ${threads.filter((t) => t.state === "open").map((t) => `"${t.title}"`).join(", ") || "none"}. Leave out "thread" to open a new one.`);
        }
        threadPlan.push({ existing: t, change: c });
      } else {
        if (!c.title) return refuse("invalid", "A new thread needs a title.");
        threadPlan.push({ existing: null, change: c });
      }
    }
    let pcData: Record<string, unknown> | null = null;
    if (input.pcChanges) {
      const current = (await this.storage.getPcSheet(campaign.id))?.data ?? {};
      const merged = { ...current, ...input.pcChanges };
      const p = PcSheetData.passthrough().safeParse(merged);
      if (!p.success) return refuse("invalid", `PC sheet: ${p.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
      pcData = merged;
    }
    const secretPlan: { entity: Entity; section: Section; by: Entity[] }[] = [];
    const historyPlan: { entry: TimelineEntry; by: Entity[] }[] = [];
    const factPlan: { entity: Entity; fact: Fact; by: Entity[] }[] = [];
    for (const raw of input.secretsLearned ?? []) {
      const p = SecretLearned.safeParse(raw);
      if (!p.success) return refuse("invalid", `Secret learned: ${p.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
      if (p.data.timeline_entry) {
        const entry = await this.storage.getTimelineEntry(p.data.timeline_entry);
        if (!entry || entry.removed || entry.worldId !== campaign.worldId || (entry.campaignId && entry.campaignId !== campaign.id)) {
          return refuse("not_found", `No timeline entry ${p.data.timeline_entry} in this campaign. Call read_timeline for entry ids.`);
        }
        if (entry.visibility !== "secret") {
          return refuse("invalid", `Timeline entry "${entry.title}" is public, so there is nothing to learn. Only list secret entries in secrets_learned.`);
        }
        const by = await this.resolveAll(campaign, p.data.by);
        if (!by.ok) return by;
        historyPlan.push({ entry, by: by.value });
        continue;
      }
      const r = await this.resolve(campaign, p.data.entity!);
      if (!r.ok) return r;
      if (!inScene.has(r.value.id) && !(await this.storage.hasRead(input.sessionId, r.value.id))) unreadPages.set(r.value.id, r.value);
      if (p.data.fact) {
        const fact = effectiveFacts(r.value, campaign.id).find((f) => f.field === p.data.fact);
        if (!fact) return refuse("not_found", `${r.value.slug} has no quick fact "${p.data.fact}".`, { ref: r.value.slug });
        if (fact.visibility !== "secret") {
          return refuse("invalid", `Quick fact "${fact.field}" of ${r.value.slug} is public, so there is nothing to learn. Only list secret facts in secrets_learned.`);
        }
        const by = await this.resolveAll(campaign, p.data.by);
        if (!by.ok) return by;
        factPlan.push({ entity: r.value, fact, by: by.value });
        continue;
      }
      const page = await this.storage.getPage(r.value.id, { campaignId: campaign.id });
      const section = page?.sections.find((s) => s.key === p.data.section);
      if (!section) {
        return refuse("not_found", `${r.value.slug} has no section "${p.data.section}". Its sections: ${page?.sections.map((s) => s.key).join(", ") || "none"}.`, { ref: r.value.slug });
      }
      if (section.visibility !== "secret") {
        return refuse("invalid", `Section "${section.key}" of ${r.value.slug} is public, so there is nothing to learn. Only list secret sections in secrets_learned.`);
      }
      const by = await this.resolveAll(campaign, p.data.by);
      if (!by.ok) return by;
      secretPlan.push({ entity: r.value, section, by: by.value });
    }

    // Check every update before writing anything, so a refusal never depends on write order.
    const prepared: ({ ok: true; value: NewUpdate & { forcedMajor: boolean; tagTypes: TagTypes; unread: Entity[] } } | { ok: false; refusal: Refusal })[] = [];
    const storyTime = input.storyTime?.trim() || null;
    for (const raw of input.updates) {
      const p = await this.prepareUpdate(campaign, input.sessionId, raw);
      if (p.ok && storyTime && !p.value.storyTime) p.value.storyTime = storyTime;
      if (p.ok) for (const e of p.value.unread) if (!inScene.has(e.id)) unreadPages.set(e.id, e);
      prepared.push(p);
    }

    let scene = await this.unloggedScene(campaign.id);
    if (!scene) {
      scene = await this.storage.createScene({ campaignId: campaign.id, chapter: campaign.currentChapter }, AI("log_scene"));
    }
    const allRulings = await this.storage.listRulings(campaign.worldId, campaign.id);
    const liveRules = allRulings.filter((r) => r.status === "active");
    const slipCounts: Record<string, number> = {};
    const unknownSlips: string[] = [];
    for (const ref of input.slips ?? []) {
      const r = findRuling(liveRules, ref);
      if (r) slipCounts[r.id] = (slipCounts[r.id] ?? 0) + 1;
      else unknownSlips.push(ref);
    }
    const voiceChecked: { entity: Entity; fixed: string }[] = [];
    const unknownSpeakers: string[] = [];
    for (const v of input.voiceCheck ?? []) {
      const r = await this.resolve(campaign, v.speaker);
      if (r.ok && !voiceChecked.some((x) => x.entity.id === r.value.id)) voiceChecked.push({ entity: r.value, fixed: v.fixed.trim() });
      else if (!r.ok) unknownSpeakers.push(v.speaker);
    }
    const checked = input.prose?.trim() ? await this.proseCheck(campaign, input.prose) : null;
    const hasSlips = Object.keys(slipCounts).length > 0;
    const extra = { ...(hasSlips && { slips: slipCounts }), ...(voiceChecked.length && { checked: voiceChecked.map((x) => x.entity.id) }) };
    const voiceStats: VoiceStats | null = checked
      ? { ...checked, ...extra }
      : Object.keys(extra).length
        ? { words: 0, tells: {}, avoid: {}, copied: [], repeatedOpenings: 0, dashesPer1k: 0, tellsPer1k: 0, ...extra }
        : null;
    scene = await this.storage.updateScene(
      scene.id,
      {
        summaryMd: input.summary,
        presentEntityIds: present.value.map((e) => e.id),
        placeEntityId: place?.id ?? scene.placeEntityId,
        loggedAt: new Date().toISOString(),
        ...(storyTime && { storyTime }),
        ...(voiceStats && { voiceStats }),
      },
      AI("log_scene"),
    );

    const results: UpdateResult[] = [];
    for (const [index, p] of prepared.entries()) {
      if (!p.ok) {
        results.push({ index, ok: false, refusal: p.refusal });
        continue;
      }
      const { forcedMajor, tagTypes, unread: _unread, ...newUpdate } = p.value;
      const update = await this.storage.createUpdate({ ...newUpdate, sceneId: scene.id }, AI("log_scene"));
      // A confirmed update that replaces another retires it, as approving a proposed one does.
      if (update.status === "confirmed" && update.supersedesId) {
        const old = await this.storage.getUpdate(update.supersedesId);
        if (old && (old.status === "confirmed" || old.status === "proposed")) {
          await this.storage.updateUpdate(old.id, { status: "superseded" }, AI(`log_scene: superseded by #${update.seq}`));
        }
      }
      results.push({ index, ok: true, update, status: update.status, forcedMajor, tagTypes });
    }

    const touched: Thread[] = [];
    for (const { existing, change } of threadPlan) {
      if (existing) {
        touched.push(
          await this.storage.updateThread(
            existing.id,
            {
              ...(change.title && { title: change.title }),
              ...(change.body !== undefined && { bodyMd: change.body }),
              ...(change.tags && { tags: change.tags }),
              ...(change.state && { state: change.state, resolvedChapter: change.state === "resolved" ? campaign.currentChapter : null }),
            },
            AI(threadReason(scene)),
          ),
        );
      } else {
        touched.push(
          await this.storage.createThread(
            { campaignId: campaign.id, title: change.title!, bodyMd: change.body ?? "", tags: change.tags ?? [], openedChapter: campaign.currentChapter },
            AI(threadReason(scene)),
          ),
        );
      }
    }
    const pcSheet = pcData ? await this.storage.setPcSheet({ campaignId: campaign.id, data: pcData }, AI("log_scene")) : await this.storage.getPcSheet(campaign.id);
    const secretsLearned: SceneLogged["secretsLearned"] = [];
    for (const { entity, section, by } of secretPlan) {
      const ids = await this.storage.addSectionKnowers(section.id, by.map((e) => e.id), AI(`log_scene: secret "${section.heading}" of ${entity.name} learned`));
      const knowers: Entity[] = [];
      for (const id of ids) {
        const e = await this.storage.getEntity(id);
        if (e) knowers.push(e);
      }
      secretsLearned.push({ entity, section, knowers });
    }
    const factsLearned: SceneLogged["factsLearned"] = [];
    for (const { entity, fact, by } of factPlan) {
      const ids = await this.storage.addFactKnowers(entity.id, fact.id, by.map((e) => e.id), AI(`log_scene: secret quick fact "${fact.field}" of ${entity.name} learned`));
      const knowers: Entity[] = [];
      for (const id of ids) {
        const e = await this.storage.getEntity(id);
        if (e) knowers.push(e);
      }
      factsLearned.push({ entity, fact, knowers });
    }
    const historyLearned: SceneLogged["historyLearned"] = [];
    for (const { entry, by } of historyPlan) {
      const ids = await this.storage.addTimelineEntryKnowers(entry.id, by.map((e) => e.id), AI(`log_scene: secret timeline entry "${entry.title}" learned`));
      const knowers: Entity[] = [];
      for (const id of ids) {
        const e = await this.storage.getEntity(id);
        if (e) knowers.push(e);
      }
      historyLearned.push({ entry, knowers });
    }
    const anchor = await this.storage.getVoiceAnchor(campaign.id);
    let voiceAuditDue = false;
    if (anchor) {
      const count = anchor.scenesSinceAudit + 1;
      await this.storage.setVoiceAnchor({ ...anchor, scenesSinceAudit: count }, AI("log_scene"));
      voiceAuditDue = count % VOICE_AUDIT_SCENES === 0;
    }
    const pcId = (await this.pcEntity(campaign))?.id ?? null;
    await this.storage.recordReads(input.sessionId, [...inScene, ...unreadPages.keys()]);
    const checks = await presenceChecks(this.storage, campaign, present.value, place, pcId);
    checks.push(...(await unreadChecks(this.storage, campaign, [...unreadPages.values()], pcId)));
    for (const x of results) if (x.ok) checks.push(...(await updateChecks(this.storage, campaign, x.update, pcId)));
    const stored = results.flatMap((x) => (x.ok ? [x.update] : []));
    const shown = [{ label: "The scene summary", text: input.summary }];
    for (const u of stored) if (pcId && (await this.storage.listKnowers("update", u.id)).includes(pcId)) shown.push({ label: `Update #${u.seq}`, text: u.bodyMd });
    const leakPages = new Map<string, Entity>([...present.value, ...(place ? [place] : [])].map((e) => [e.id, e]));
    for (const u of stored) for (const id of u.entityIds) if (!leakPages.has(id)) { const e = await this.storage.getEntity(id); if (e) leakPages.set(id, e); }
    checks.push(...(await this.leakChecks(campaign, [...leakPages.values()], shown, new Set(stored.map((u) => u.id)), pcId)));
    const castContexts: EntityContext[] = [];
    for (const e of present.value) if (e.type === "character" && e.id !== pcId) castContexts.push(await assembleEntityContext(this.storage, campaign, e, pcId, { digest: true }));
    const cards = voiceCards(castContexts, pcId, findVoiceSection);
    const voiceUnchecked = cards.flatMap((c) => (voiceChecked.some((x) => x.entity.id === c.entity.id) ? [] : present.value.filter((e) => e.id === c.entity.id)));
    const targets = ruleTargets(allRulings, anchor);
    const ruleHits = checked?.rules ? targets.filter((t) => checked.rules![t.key]).map((t) => ({ ref: t.key.startsWith("avoid:") ? null : shortId(t.key), text: t.text, hits: checked.rules![t.key]! })) : [];
    const words = checked?.words ?? 0;
    const proseNote = !anchor
      ? null
      : !input.prose?.trim()
        ? "No prose was passed, so the prose check didn't run. Pass the scene's whole narration, every reply word for word, in prose."
        : words < PARTIAL_PROSE_WORDS
          ? `The prose passed is only ${words} words. If the scene ran longer, pass every reply of it word for word next time; the check only sees what it gets.`
          : null;
    return ok({
      scene,
      results,
      threads: touched,
      pcSheet,
      secretsLearned,
      factsLearned,
      historyLearned,
      voiceAuditDue,
      checks,
      voice: voiceReminder(anchor, campaign.settings, allRulings),
      voiceCards: cards,
      voiceStats,
      drift: voiceAuditDue ? await this.driftSince(campaign, VOICE_AUDIT_SCENES) : null,
      ruleHits,
      slipping: anchor ? slippingRules(await this.checkedScenes(campaign), targets) : [],
      voiceRules: liveRules.filter((r) => r.kind === "voice").map(ruleLine),
      proseNote,
      unknownSlips,
      voiceChecked,
      voiceUnchecked,
      unknownSpeakers,
    });
  }

  /** Validates one AI update against every rule and works out its stored status. Writes nothing. */
  async prepareUpdate(
    campaign: Campaign,
    sessionId: string,
    raw: UpdateInput,
  ): Promise<{ ok: true; value: NewUpdate & { forcedMajor: boolean; tagTypes: TagTypes; unread: Entity[] } } | { ok: false; refusal: Refusal }> {
    const parsed = UpdateInput.safeParse(raw);
    if (!parsed.success) return refuse("invalid", `Update: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
    const u = parsed.data;

    const entities = await this.resolveAll(campaign, u.entities);
    if (!entities.ok) return entities;
    const knows = await this.resolveAll(campaign, u.knows);
    if (!knows.ok) return knows;

    const tags: string[] = [];
    const tagTypes: TagTypes = {};
    for (const tag of u.tags) {
      if (!Kebab.safeParse(tag).success) {
        return refuse("invalid_tag", `Tag "${tag}" must be lowercase kebab-case, e.g. "${slugish(tag)}".`, { ref: tag });
      }
      if (TIME_TAG.test(tag)) {
        tags.push(tag);
        tagTypes[tag] = "time";
        continue;
      }
      const r = await this.resolve(campaign, tag);
      if (!r.ok) {
        return refuse("invalid_tag", `Tag "${tag}" isn't a time tag (ch-NN) or a known character, place, faction, item, event, concept or rule. Free-form tags aren't supported yet. ${r.refusal.message}`, {
          ref: tag,
          suggestions: r.refusal.suggestions ?? [],
        });
      }
      tags.push(r.value.slug);
      tagTypes[r.value.slug] = r.value.type;
    }

    // An update about a page not read this session is kept, not refused (coherence round A): logScene marks it
    // read and returns a check with the page's current state, so the GM confirms the update fits.
    const unread: Entity[] = [];
    for (const e of entities.value) if (!(await this.storage.hasRead(sessionId, e.id))) unread.push(e);

    // Forced-major types
    const forcedMajor = FORCED_MAJOR_TYPES.has(u.type) && u.severity !== "major";
    const severity = FORCED_MAJOR_TYPES.has(u.type) ? "major" : u.severity;

    // Conflicts: superseding a confirmed major or user-authored update, or proposing a change to a locked section
    let supersedesId: string | null = null;
    let conflictsWith: ConflictRef | null = null;
    if (u.supersedes !== undefined) {
      const target = await this.storage.getUpdateBySeq(campaign.id, u.supersedes);
      if (!target) return refuse("not_found", `There is no update #${u.supersedes} in this campaign to supersede.`);
      supersedesId = target.id;
      if (target.author === "user" || (target.status === "confirmed" && target.severity === "major")) {
        conflictsWith = { type: "update", id: target.id };
      }
    }
    if (u.proposes_section) {
      const r = await this.resolve(campaign, u.proposes_section.entity);
      if (!r.ok) return r;
      const sec =
        (await this.findSection(r.value.id, u.proposes_section.key, campaign.id)) ??
        (await this.findSection(r.value.id, u.proposes_section.key, null));
      if (!sec) return refuse("not_found", `${r.value.slug} has no section "${u.proposes_section.key}".`);
      if (sec.lockedByUser) conflictsWith = { type: "section", id: sec.id };
    }

    const status: UpdateStatus = conflictsWith ? "proposed" : statusFor(campaign, severity);
    return ok({
      campaignId: campaign.id,
      entityIds: entities.value.map((e) => e.id),
      tags,
      type: u.type,
      severity,
      status,
      storyTime: u.story_time ?? null,
      chapter: campaign.currentChapter,
      bodyMd: u.body,
      supersedesId,
      conflictsWith,
      knows: knows.value.map((e) => e.id),
      forcedMajor,
      tagTypes,
      unread,
    });
  }

  /**
   * The GM fixing its own mistakes (coherence round A, SPEC `amend_log`): `retract` takes back AI updates logged in
   * this session (status `retconned`; an update it had superseded comes back), and `scene` corrects the last logged
   * scene if it was logged in this session. Anything older, or written by the user, is refused with what to do
   * instead. Every rule is checked before anything is written.
   */
  async amendLog(input: {
    sessionId: string;
    retract?: { seq: number; reason: string }[];
    scene?: { summary?: string; present?: string[]; place?: string | null; storyTime?: string | null };
  }): Promise<Result<{ retracted: Update[]; restored: Update[]; scene: Scene | null }>> {
    const open = await this.openSession(input.sessionId);
    if (!open.ok) return open;
    const { session, campaign } = open.value;
    if (!input.retract?.length && !input.scene) return refuse("invalid", "Nothing to amend: pass retract (update numbers) or scene (fields of the last logged scene).");
    const thisSession = (sc: Scene | null | undefined) => !!sc?.loggedAt && sc.loggedAt >= session.openedAt;
    const scenes = await this.storage.listScenes(campaign.id);
    const plan: Update[] = [];
    for (const r of input.retract ?? []) {
      if (!r.reason?.trim()) return refuse("invalid", `Give a reason for retracting #${r.seq}.`);
      const u = await this.storage.getUpdateBySeq(campaign.id, r.seq);
      if (!u) return refuse("not_found", `There is no update #${r.seq} in this campaign.`);
      if (u.author === "user") return refuse("invalid", `Update #${r.seq} was written by the user. Only the user can take it back; log a new update with supersedes if the story changed.`);
      if (u.status !== "confirmed" && u.status !== "proposed") return refuse("invalid", `Update #${r.seq} is already ${u.status}.`);
      if (!thisSession(scenes.find((x) => x.id === u.sceneId))) {
        return refuse("invalid", `Update #${r.seq} was logged in an earlier session, so it may already be part of the story. Log a new update with supersedes: ${r.seq} instead, or ask the user to retcon it.`);
      }
      plan.push(u);
    }
    let scenePatch: ScenePatch | null = null;
    let last: Scene | null = null;
    if (input.scene) {
      last = [...scenes].filter((x) => x.loggedAt).sort((a, b) => b.chapter - a.chapter || b.number - a.number)[0] ?? null;
      if (!last) return refuse("not_found", "No scene has been logged yet.");
      if (!thisSession(last)) return refuse("invalid", `The last logged scene (ch-${String(last.chapter).padStart(2, "0")}-s${last.number}) was logged in an earlier session. Ask the user before changing it.`);
      scenePatch = {};
      if (input.scene.summary !== undefined) {
        if (!input.scene.summary.trim()) return refuse("invalid", "A scene summary can't be empty.");
        scenePatch.summaryMd = input.scene.summary;
      }
      if (input.scene.present) {
        const p = await this.resolveAll(campaign, input.scene.present);
        if (!p.ok) return p;
        scenePatch.presentEntityIds = p.value.map((e) => e.id);
      }
      if (input.scene.place !== undefined) {
        if (input.scene.place === null) scenePatch.placeEntityId = null;
        else {
          const r = await this.resolve(campaign, input.scene.place);
          if (!r.ok) return r;
          scenePatch.placeEntityId = r.value.id;
        }
      }
      if (input.scene.storyTime !== undefined) scenePatch.storyTime = input.scene.storyTime?.trim() || null;
      if (!Object.keys(scenePatch).length) return refuse("invalid", "Pass at least one of summary, present, place or story_time for the scene.");
    }

    const retracted: Update[] = [];
    const restored: Update[] = [];
    for (const u of plan) {
      const reason = input.retract!.find((r) => r.seq === u.seq)!.reason.trim();
      retracted.push(await this.storage.updateUpdate(u.id, { status: "retconned" }, AI(`amend_log: retracted #${u.seq}: ${reason}`)));
      if (u.supersedesId) {
        const old = await this.storage.getUpdate(u.supersedesId);
        if (old?.status === "superseded") restored.push(await this.storage.updateUpdate(old.id, { status: "confirmed" }, AI(`amend_log: #${u.seq} retracted, so #${old.seq} stands again`)));
      }
    }
    const scene = last && scenePatch ? await this.storage.updateScene(last.id, scenePatch, AI("amend_log")) : null;
    return ok({ retracted, restored, scene });
  }

  /** A ruling made in play, stored verbatim. Top precedence. */
  /**
   * Changes campaign settings, the story's as-of moment, or the PC sheet outside a scene
   * (intake, or an (OOC) settings request). Settings and sheet fields are merged into what is stored.
   */
  async updateCampaign(input: {
    sessionId: string;
    settings?: CampaignSettings;
    asOf?: string;
    pcSheet?: Record<string, unknown>;
  }): Promise<Result<{ campaign: Campaign; pcSheet: PcSheet | null }>> {
    const open = await this.openSession(input.sessionId);
    if (!open.ok) return open;
    const { campaign } = open.value;
    if (!input.settings && input.asOf === undefined && !input.pcSheet) return refuse("invalid", "Nothing to change: pass settings, as_of or pc_sheet.");
    let settings: CampaignSettings | null = null;
    if (input.settings) {
      const p = CampaignSettings.safeParse({ ...campaign.settings, ...input.settings });
      if (!p.success) return refuse("invalid", `settings: ${p.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
      settings = p.data;
    }
    let pcData: Record<string, unknown> | null = null;
    if (input.pcSheet) {
      const merged = { ...((await this.storage.getPcSheet(campaign.id))?.data ?? {}), ...input.pcSheet };
      const p = PcSheetData.passthrough().safeParse(merged);
      if (!p.success) return refuse("invalid", `PC sheet: ${p.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
      pcData = merged;
    }
    let updated = campaign;
    if (settings || input.asOf !== undefined) {
      updated = await this.storage.updateCampaign(
        campaign.id,
        { ...(settings && { settings }), ...(input.asOf !== undefined && { asOfStoryTime: input.asOf }) },
        AI("update_campaign"),
      );
    }
    const pcSheet = pcData ? await this.storage.setPcSheet({ campaignId: campaign.id, data: pcData }, AI("update_campaign")) : await this.storage.getPcSheet(campaign.id);
    return ok({ campaign: updated, pcSheet });
  }

  async recordRuling(input: {
    sessionId: string;
    text: string;
    kind?: RulingKind;
    /** The rule as the GM will apply it, short and imperative. */
    rule?: string;
    /** Rulings this one restates or overrides (short ids); they are retired. */
    replaces?: string[];
    /** Pages the ruling is about. */
    about?: string[];
    watch?: string[];
    patterns?: ProsePattern[];
  }): Promise<Result<RulingRecorded>> {
    const open = await this.openSession(input.sessionId);
    if (!open.ok) return open;
    const { campaign } = open.value;
    if (!input.text.trim()) return refuse("invalid", "A ruling needs the user's words.");
    const kind = input.kind ?? "canon";
    if (kind === "voice" && !(await this.storage.getVoiceAnchor(campaign.id))) return refuse("not_found", "This campaign has no voice anchor yet. Call set_voice_anchor during intake first.");
    const fields = await this.rulingFields(campaign, input);
    if (!fields.ok) return fields;
    const all = await this.storage.listRulings(campaign.worldId, campaign.id);
    const replaced = await this.findRulings(all, input.replaces ?? []);
    if (!replaced.ok) return replaced;
    const ruling = await this.storage.createRuling(
      { worldId: campaign.worldId, campaignId: campaign.id, text: input.text, origin: "in_play", kind, ...fields.value },
      AI(`record_ruling (${kind})`),
    );
    // The anchor keeps the words of every voice ruling, as before; what the GM is shown comes from the rulings table.
    const anchor = kind === "voice" ? await this.storage.getVoiceAnchor(campaign.id) : null;
    if (anchor) await this.storage.setVoiceAnchor({ ...anchor, voiceRulings: [...anchor.voiceRulings, input.text] }, AI("record_ruling (voice)"));
    const retired: Ruling[] = [];
    for (const r of replaced.value) retired.push(await this.storage.updateRuling(r.id, { status: "retired", replacedById: ruling.id }, AI(`record_ruling: replaced by ${shortId(ruling.id)}`)));
    const skip = new Set([ruling.id, ...retired.map((r) => r.id)]);
    return ok({ ruling, retired, similar: similarRulings(rulingText(ruling), kind, all, skip), active: all.filter((r) => r.status === "active" && r.kind === kind && !skip.has(r.id)).length + 1 });
  }

  /**
   * Changes a ruling at the user's request (MCP `edit_ruling`, SPEC "Rulings"): rewords its rule, moves it to another
   * kind or page, sets what the prose check watches for, retires it or brings it back, or merges others into it
   * (`replaces`). The user's own words (`text`) never change.
   */
  async editRuling(input: {
    sessionId: string;
    ruling: string;
    rule?: string;
    kind?: RulingKind;
    about?: string[];
    watch?: string[];
    patterns?: ProsePattern[];
    retire?: boolean;
    replaces?: string[];
  }): Promise<Result<RulingRecorded>> {
    const open = await this.openSession(input.sessionId);
    if (!open.ok) return open;
    const { campaign } = open.value;
    const all = await this.storage.listRulings(campaign.worldId, campaign.id);
    const target = findRuling(all, input.ruling);
    if (!target) return refuse("not_found", `No ruling ${input.ruling}. Use the short id shown in brackets beside each ruling.`);
    if (input.kind === "voice" && !(await this.storage.getVoiceAnchor(campaign.id))) return refuse("not_found", "This campaign has no voice anchor yet.");
    const fields = await this.rulingFields(campaign, input);
    if (!fields.ok) return fields;
    const replaced = await this.findRulings(all, (input.replaces ?? []).filter((x) => findRuling(all, x)?.id !== target.id));
    if (!replaced.ok) return replaced;
    const patch: RulingPatch = { ...fields.value, ...(input.kind && { kind: input.kind }) };
    if (input.retire !== undefined) patch.status = input.retire ? "retired" : "active";
    if (input.retire === false) patch.replacedById = null;
    const ruling = Object.keys(patch).length ? await this.storage.updateRuling(target.id, patch, AI(`edit_ruling${input.retire === true ? " (retired)" : input.retire === false ? " (brought back)" : ""}`)) : target;
    const retired: Ruling[] = [];
    for (const r of replaced.value) retired.push(await this.storage.updateRuling(r.id, { status: "retired", replacedById: ruling.id }, AI(`edit_ruling: merged into ${shortId(ruling.id)}`)));
    const skip = new Set([ruling.id, ...retired.map((r) => r.id)]);
    return ok({ ruling, retired, similar: ruling.status === "active" ? similarRulings(rulingText(ruling), ruling.kind, all, skip) : [], active: all.filter((r) => r.status === "active" && r.kind === ruling.kind && !skip.has(r.id)).length + (ruling.status === "active" ? 1 : 0) });
  }

  /** The web app's ruling edits: reword the rule, change its kind, retire it or bring it back. */
  async userEditRuling(input: { campaignId: string; rulingId: string; rule?: string; kind?: RulingKind; retire?: boolean }): Promise<Result<Ruling>> {
    const campaign = await this.storage.getCampaign(input.campaignId);
    if (!campaign) return refuse("not_found", `No campaign ${input.campaignId}.`);
    const r = await this.storage.getRuling(input.rulingId);
    if (!r || r.worldId !== campaign.worldId || (r.campaignId && r.campaignId !== campaign.id)) return refuse("not_found", `No ruling ${input.rulingId} in this campaign.`);
    const patch: RulingPatch = {};
    if (input.rule !== undefined) {
      const rule = input.rule.trim();
      if (rule.length > RULE_CHARS) return refuse("invalid", `Keep a rule to ${RULE_CHARS} characters.`);
      if ((rule || null) !== r.rule && rule !== rulingText(r)) patch.rule = rule || null;
    }
    if (input.kind && input.kind !== r.kind) patch.kind = input.kind;
    if (input.retire !== undefined && (input.retire ? "retired" : "active") !== r.status) {
      patch.status = input.retire ? "retired" : "active";
      if (!input.retire) patch.replacedById = null;
    }
    if (!Object.keys(patch).length) return ok(r);
    const what = patch.status === "retired" ? "retired" : patch.status === "active" ? "brought back" : "edited";
    return ok(await this.storage.updateRuling(r.id, patch, { author: "user", reason: `ruling ${what}` }));
  }

  /** record_ruling and edit_ruling's optional fields, checked: rule length, pages resolved. */
  private async rulingFields(campaign: Campaign, input: { rule?: string; about?: string[]; watch?: string[]; patterns?: ProsePattern[] }): Promise<Result<RulingPatch>> {
    const out: RulingPatch = {};
    if (input.rule !== undefined) {
      const rule = input.rule.trim();
      if (rule.length > RULE_CHARS) return refuse("invalid", `Keep a rule to ${RULE_CHARS} characters: one plain instruction. The user's words go in text.`);
      if (/^## /m.test(rule)) return refuse("invalid", "A rule can't contain a level-2 heading.");
      out.rule = rule || null;
    }
    if (input.about !== undefined) {
      const pages = await this.resolveAll(campaign, input.about);
      if (!pages.ok) return pages;
      out.entityIds = pages.value.map((e) => e.id);
    }
    if (input.watch !== undefined) out.watch = input.watch;
    if (input.patterns !== undefined) {
      for (const p of input.patterns) if (!ProsePattern.safeParse(p).success) return refuse("invalid", `Unknown pattern ${p}. Use one of ${ProsePattern.options.join(", ")}.`);
      out.patterns = input.patterns;
    }
    return ok(out);
  }

  private async findRulings(all: Ruling[], refs: string[]): Promise<Result<Ruling[]>> {
    const out: Ruling[] = [];
    for (const ref of refs) {
      const r = findRuling(all, ref);
      if (!r) return refuse("not_found", `No ruling ${ref} to replace. Use the short id shown in brackets beside each ruling.`);
      if (r.status === "active" && !out.includes(r)) out.push(r);
    }
    return ok(out);
  }

  // ================= setup and worldbuilding =================

  /** The single owner of this install (MVP: one user). Created on first use. */
  async owner(): Promise<string> {
    if (this.ownerId) return this.ownerId;
    const worlds = await this.all.listWorlds();
    this.ownerId = worlds[0]?.ownerId ?? (await this.storage.createUser({ name: "Owner" }, { author: "user", reason: "first run" })).id;
    return this.ownerId;
  }
  private ownerId: string | null = null;

  async listWorlds(): Promise<{ world: World; campaigns: Campaign[] }[]> {
    const out = [];
    for (const world of await this.storage.listWorlds()) out.push({ world, campaigns: await this.storage.listCampaigns(world.id) });
    return out;
  }

  async createWorld(input: {
    name: string;
    pitch?: string;
    depth: "compact" | "full";
    approvalMode: Campaign["approvalMode"];
    asOf?: string | null;
    author?: "ai" | "user";
  }): Promise<Result<World>> {
    if (!input.name.trim()) return refuse("invalid", "A world needs a name.");
    if (!Depth.safeParse(input.depth).success) return refuse("invalid", 'depth must be "compact" or "full".');
    if (!ApprovalMode.safeParse(input.approvalMode).success) return refuse("invalid", "approval_mode must be review, batch, autopilot or mixed.");
    return ok(
      await this.storage.createWorld(
        {
          ownerId: await this.owner(),
          name: input.name.trim(),
          pitch: input.pitch ?? "",
          depth: input.depth,
          defaultApprovalMode: input.approvalMode,
          asOfStoryTime: input.asOf?.trim() || null,
        },
        input.author === "user" ? { author: "user", reason: "web app" } : AI("create_world"),
      ),
    );
  }

  /**
   * Deletes a world from the web app (SPEC "Deleting a world"): it moves to Deleted worlds with all its
   * pages, campaigns and history, and Claude and the app stop seeing it. Nothing is erased; `restoreWorld`
   * brings it back. The user types the world's name to confirm. User only: no MCP tool calls this.
   */
  async deleteWorld(input: { worldId: string; confirmName: string }): Promise<Result<World>> {
    const world = await this.storage.getWorld(input.worldId);
    if (!world) return refuse("not_found", `No world ${input.worldId}.`);
    if (input.confirmName.trim() !== world.name.trim()) return refuse("invalid", `Type the world's name, ${world.name}, exactly to delete it.`);
    const out = await this.all.updateWorld(world.id, { deletedAt: new Date().toISOString() }, { author: "user", reason: "world deleted" });
    this.storage.forget(world.id);
    return ok(out);
  }

  /** Brings a deleted world back, with its campaigns, as it was. */
  async restoreWorld(input: { worldId: string }): Promise<Result<World>> {
    const world = (await this.deletedWorlds()).find((r) => r.world.id === input.worldId)?.world;
    if (!world) return refuse("not_found", `No deleted world ${input.worldId}.`);
    const out = await this.all.updateWorld(world.id, { deletedAt: null }, { author: "user", reason: "world restored" });
    this.storage.forget(world.id);
    return ok(out);
  }

  /** Deleted worlds this account can see, with their campaigns, most recently deleted first. */
  async deletedWorlds(): Promise<{ world: World; campaigns: Campaign[] }[]> {
    const worlds = (await this.all.listWorlds()).filter((w) => w.deletedAt).sort((a, b) => (b.deletedAt ?? "").localeCompare(a.deletedAt ?? ""));
    return Promise.all(worlds.map(async (world) => ({ world, campaigns: await this.all.listCampaigns(world.id) })));
  }

  /**
   * Changes a world's own fields: by Claude through update_world (worldbuilding), or by the user in the web app.
   * The as-of moment is where new campaigns start.
   */
  async updateWorld(input: {
    worldId: string;
    name?: string;
    pitch?: string;
    approvalMode?: World["defaultApprovalMode"];
    asOf?: string | null;
    author?: "ai" | "user";
  }): Promise<Result<World>> {
    const world = await this.storage.getWorld(input.worldId);
    if (!world) return refuse("not_found", `No world ${input.worldId}. Call list_worlds.`);
    if (input.name !== undefined && !input.name.trim()) return refuse("invalid", "A world needs a name.");
    if (input.approvalMode && !ApprovalMode.safeParse(input.approvalMode).success) return refuse("invalid", "approval_mode must be review, batch, autopilot or mixed.");
    const patch = {
      ...(input.name !== undefined && { name: input.name.trim() }),
      ...(input.pitch !== undefined && { pitch: input.pitch }),
      ...(input.approvalMode && { defaultApprovalMode: input.approvalMode }),
      ...(input.asOf !== undefined && { asOfStoryTime: input.asOf?.trim() || null }),
    };
    if (!Object.keys(patch).length) return ok(world);
    return ok(await this.storage.updateWorld(world.id, patch, input.author === "user" ? { author: "user", reason: "web app" } : AI("update_world")));
  }

  /**
   * Refused when the name or an alias already names an entity; the match is returned instead. A page Claude
   * drafts follows the approval mode of its layer (the campaign's, or the world's default): it is `proposed`
   * until the user approves it, unless that mode is autopilot. Pages the user accepted in `confirm_import` are confirmed.
   */
  async createEntity(input: {
    worldId: string;
    campaignId?: string | null;
    type: Entity["type"];
    name: string;
    aliases?: string[];
    source: Entity["source"];
    summary?: string;
    sections?: { heading: string; body: string; key?: string; visibility?: "public" | "secret" }[];
    /** Quick facts (field → value), in the page's own layer. */
    facts?: Record<string, string | null>;
    /** The page this one sits inside (a reference). */
    parent?: string | null;
  }, opts: { userAccepted?: boolean; byUser?: boolean } = {}): Promise<Result<EntityPage>> {
    const world = await this.storage.getWorld(input.worldId);
    if (!world) return refuse("not_found", `No world ${input.worldId}. Call list_worlds.`);
    const campaign = input.campaignId ? await this.storage.getCampaign(input.campaignId) : null;
    if (input.campaignId && !campaign) return refuse("not_found", `No campaign ${input.campaignId}.`);
    if (campaign && campaign.worldId !== world.id) return refuse("invalid", `Campaign ${campaign.name} belongs to another world.`);
    if (!EntityType.safeParse(input.type).success) return refuse("invalid", `type must be one of ${EntityType.options.join(", ")}.`);
    if (!Source.safeParse(input.source).success) return refuse("invalid", `source must be one of ${Source.options.join(", ")}.`);
    const dup = await this.findDuplicate(world.id, input.campaignId ?? null, [input.name, ...(input.aliases ?? [])]);
    if (dup) {
      return refuse(
        "duplicate",
        `"${dup.ref}" already names ${dup.entity.slug} (${dup.entity.name}). Use that entity (read_entity, then edit_entity) instead of creating a new one, or pick a different name.`,
        { ref: dup.entity.slug, suggestions: [dup.entity.slug] },
      );
    }
    for (const sec of input.sections ?? []) {
      if (hasLevel2Heading(sec.body)) return refuse("invalid", `Section "${sec.heading}": use ### or deeper inside a section body, not ##.`);
      const long = input.type === "character" && isToPcKey(sec.key ?? slugify(sec.heading)) ? toPcTooLong(sec.body) : null;
      if (long) return refuse("invalid", long);
    }
    let facts: Fact[] = [];
    if (input.facts && Object.keys(input.facts).length) {
      const merged = await mergeFacts({ facts: [], type: input.type, slug: slugify(input.name) }, input.facts, null, "public", (ref) =>
        this.resolveIn(world.id, input.campaignId ?? null, ref),
      );
      if (!merged.ok) return merged;
      facts = merged.value.facts;
    }
    let parentId: string | null = null;
    if (input.parent) {
      const p = await this.parentFor({ id: "", worldId: world.id, campaignId: input.campaignId ?? null, parentId: null }, input.parent, input.campaignId ?? null);
      if (!p.ok) return p;
      parentId = p.value;
    }
    try {
      return ok(
        await this.storage.createEntity(
          {
            worldId: world.id,
            campaignId: input.campaignId ?? null,
            type: input.type,
            name: input.name,
            aliases: input.aliases ?? [],
            source: input.source,
            summary: input.summary ?? "",
            status: opts.userAccepted || opts.byUser ? "confirmed" : pageStatusFor(campaign ?? world),
            facts,
            parentId,
            sections: (input.sections ?? []).map((s) => {
              // A "To PC" style section on a character becomes the canonical To the PC label.
              const toPc = input.type === "character" && isToPcKey(s.key ?? slugify(s.heading));
              return { heading: toPc ? TO_PC_HEADING : s.heading, bodyMd: s.body, ...(toPc ? { key: TO_PC_KEY } : s.key && { key: s.key }), visibility: s.visibility ?? "public" };
            }),
          },
          opts.byUser ? { author: "user", reason: "web app" } : opts.userAccepted ? AI("confirm_import") : AI("create_entity"),
        ),
      );
    } catch (e) {
      return refuse("invalid", (e as Error).message);
    }
  }

  private async findDuplicate(worldId: string, campaignId: string | null, names: string[]): Promise<{ ref: string; entity: Entity } | null> {
    for (const ref of names) {
      const r = await this.storage.resolveEntity(worldId, ref, { campaignId });
      if (r.status === "resolved") return { ref, entity: r.entity };
      if (r.status === "ambiguous") return { ref, entity: r.candidates[0]! };
    }
    return null;
  }

  private readonly imports: ImportStore;
  /** Image files (SPEC "Images"). */
  readonly files: FileStore;

  /**
   * Checks Claude's split of a file against the wiki. Writes nothing until confirm_import.
   * A multi-file bible is several imports: each item is also checked against this world's other
   * pending imports (and earlier items in the same file), so a character described in two files
   * is flagged before either is confirmed.
   */
  async importDocument(input: { worldId: string; title: string; entities: ImportItemInput[] }): Promise<Result<ImportReport>> {
    const world = await this.storage.getWorld(input.worldId);
    if (!world) return refuse("not_found", `No world ${input.worldId}. Call list_worlds.`);
    for (const [index, e] of input.entities.entries()) {
      if (!EntityType.safeParse(e.type).success) return refuse("invalid", `Item ${index} ("${e.name}"): type must be one of ${EntityType.options.join(", ")}.`);
      if (!e.name.trim()) return refuse("invalid", `Item ${index} needs a name.`);
    }
    const importId = crypto.randomUUID();
    const pendingHere = await this.imports.listForWorld(world.id);
    const items: ImportReport["items"] = [];
    for (const [index, e] of input.entities.entries()) {
      const dup = await this.findDuplicate(world.id, null, [e.name, ...(e.aliases ?? [])]);
      let disagreements: ImportReport["items"][number]["disagreements"] = [];
      let newAliases: string[] = [];
      if (dup) {
        const page = (await this.storage.getPage(dup.entity.id))!;
        disagreements = compareItem({ type: page.type, summary: page.summary, sections: page.sections.map((x) => ({ key: x.key, body: x.bodyMd })) }, e);
        const known = new Set([page.name, page.slug, ...page.aliases].map(slugify));
        newAliases = [e.name, ...(e.aliases ?? [])].filter((a) => !known.has(slugify(a)));
      }
      const names = new Set([e.name, ...(e.aliases ?? [])].map(slugify));
      const alsoIn: ImportReport["items"][number]["alsoIn"] = [];
      const others: [string, string, number, ImportItemInput][] = [
        ...pendingHere.flatMap(([id, p]) => p.entities.map((x, i) => [id, p.title, i, x] as [string, string, number, ImportItemInput])),
        ...input.entities.slice(0, index).map((x, i) => [importId, input.title, i, x] as [string, string, number, ImportItemInput]),
      ];
      for (const [id, title, i, x] of others) {
        if (![x.name, ...(x.aliases ?? [])].some((n) => names.has(slugify(n)))) continue;
        const other = { type: x.type, summary: x.summary ?? "", sections: (x.sections ?? []).map((sec) => ({ key: sec.key ?? slugify(sec.heading), body: sec.body })) };
        alsoIn.push({ importId: id, title, index: i, name: x.name, disagreements: compareItem(other, e) });
      }
      items.push({ index, name: e.name, type: e.type, duplicateOf: dup?.entity.slug ?? null, disagreements, newAliases, alsoIn });
    }
    await this.imports.set(importId, { worldId: world.id, title: input.title, entities: input.entities });
    return ok({ importId, title: input.title, items });
  }

  /** Writes the accepted items as canon. Items that duplicate an existing entity are refused one by one. */
  async confirmImport(input: { importId: string; accept: number[] }): Promise<Result<{ created: EntityPage[]; refused: { index: number; refusal: Refusal }[] }>> {
    const pending = await this.imports.get(input.importId);
    if (!pending) return refuse("not_found", `No pending import ${input.importId}. Imports are held until confirmed or the server restarts; call import_document again.`);
    const created: EntityPage[] = [];
    const refused: { index: number; refusal: Refusal }[] = [];
    for (const index of [...new Set(input.accept)]) {
      const e = pending.entities[index];
      if (!e) {
        refused.push({ index, refusal: { rule: "not_found", message: `No item ${index} in this import.` } });
        continue;
      }
      const r = await this.createEntity({ worldId: pending.worldId, type: e.type, name: e.name, aliases: e.aliases ?? [], source: "canon", summary: e.summary ?? "", sections: e.sections ?? [] }, { userAccepted: true });
      if (r.ok) created.push(r.value);
      else refused.push({ index, refusal: r.refusal });
    }
    await this.imports.delete(input.importId);
    return ok({ created, refused });
  }

  async createCampaign(input: {
    worldId: string;
    name: string;
    settings?: Campaign["settings"];
    approvalMode?: Campaign["approvalMode"];
    severityPolicy?: Campaign["severityPolicy"];
    author?: "ai" | "user";
  }): Promise<Result<Campaign>> {
    if (!input.name.trim()) return refuse("invalid", "A campaign needs a name.");
    const world = await this.storage.getWorld(input.worldId);
    if (!world) return refuse("not_found", `No world ${input.worldId}. Call list_worlds.`);
    const settings = CampaignSettings.safeParse(input.settings ?? {});
    if (!settings.success) return refuse("invalid", `settings: ${settings.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
    if (input.approvalMode && !ApprovalMode.safeParse(input.approvalMode).success) return refuse("invalid", "approval_mode must be review, batch, autopilot or mixed.");
    if (input.severityPolicy && !SeverityPolicy.safeParse(input.severityPolicy).success) return refuse("invalid", "severity_policy needs a mode for minor and major.");
    return ok(
      await this.storage.createCampaign(
        {
          worldId: world.id,
          ownerId: world.ownerId,
          name: input.name,
          settings: settings.data,
          approvalMode: input.approvalMode ?? world.defaultApprovalMode,
          ...(input.severityPolicy && { severityPolicy: input.severityPolicy }),
          asOfStoryTime: world.asOfStoryTime,
        },
        input.author === "user" ? { author: "user", reason: "web app" } : AI("create_campaign"),
      ),
    );
  }

  /** Markdown export of a world (SPEC "Page format and export layout"). */
  async exportWorld(worldId: string): Promise<Result<Files>> {
    if (!(await this.storage.getWorld(worldId))) return refuse("not_found", `No world ${worldId}.`);
    return ok(await exportWorld(this.storage, worldId));
  }

  /** The image files that go with an export (SPEC "Images"): a world's, or a campaign's with its world. */
  async exportImages(target: { worldId: string } | { campaignId: string }): Promise<Result<ImageFiles>> {
    try {
      return ok("worldId" in target ? await exportWorldImages(this.storage, this.files, target.worldId) : await exportCampaignImages(this.storage, this.files, target.campaignId));
    } catch (e) {
      return refuse("not_found", (e as Error).message);
    }
  }

  /** Import a world from its Markdown export, as the user. `images`: the image files from the same bundle. */
  async importWorld(files: Files, images?: ImageFiles): Promise<Result<World>> {
    try {
      return ok(
        await importWorld(this.storage, files, {
          ownerId: await this.owner(),
          meta: { author: "user", reason: "imported from Markdown" },
          ...(images && { images: { files: images, store: this.files } }),
        }),
      );
    } catch (e) {
      return refuse("invalid", (e as Error).message);
    }
  }

  /** Markdown export of a campaign, with its world (SPEC "Page format and export layout"). */
  async exportCampaign(campaignId: string): Promise<Result<Files>> {
    if (!(await this.storage.getCampaign(campaignId))) return refuse("not_found", `No campaign ${campaignId}.`);
    return ok(await exportCampaign(this.storage, campaignId));
  }

  /**
   * Import a campaign from its Markdown export, as the user: into the existing world `worldId`, or
   * (without it) together with the world folder in the export, as a new world.
   */
  async importCampaign(files: Files, opts: { worldId?: string; images?: ImageFiles } = {}): Promise<Result<{ world: World; campaign: Campaign }>> {
    if (opts.worldId && !(await this.storage.getWorld(opts.worldId))) return refuse("not_found", `No world ${opts.worldId}.`);
    try {
      return ok(
        await importCampaign(this.storage, files, {
          ownerId: await this.owner(),
          meta: { author: "user", reason: "imported from Markdown" },
          ...(opts.worldId && { worldId: opts.worldId }),
          ...(opts.images && { images: { files: opts.images, store: this.files } }),
        }),
      );
    } catch (e) {
      return refuse("invalid", (e as Error).message);
    }
  }

  /** Only during intake (before any scene is logged); later changes are voice rulings. */
  async setVoiceAnchor(input: { campaignId: string; sample: string; profile: string; interiorLevel: string; avoidList?: string[] }): Promise<Result<VoiceAnchor>> {
    const campaign = await this.storage.getCampaign(input.campaignId);
    if (!campaign) return refuse("not_found", `No campaign ${input.campaignId}.`);
    if ((await this.storage.listScenes(campaign.id)).some((s) => s.loggedAt)) {
      return refuse("intake_only", 'The voice anchor is set during intake only. Play has started, so record the change with record_ruling (kind "voice") using the user\'s words.');
    }
    const existing = await this.storage.getVoiceAnchor(campaign.id);
    return ok(
      await this.storage.setVoiceAnchor(
        {
          campaignId: campaign.id,
          sampleVerbatim: input.sample,
          profileMd: input.profile,
          interiorLevel: input.interiorLevel,
          avoidList: input.avoidList ?? [],
          voiceRulings: existing?.voiceRulings ?? [],
          scenesSinceAudit: 0,
        },
        AI("set_voice_anchor"),
      ),
    );
  }

  /**
   * The user's own edit of the voice anchor (web campaign settings), allowed at any time. Fields left out keep
   * their stored value; voice rulings and the audit count are kept. A campaign without an anchor needs a sample.
   */
  async editVoiceAnchor(input: {
    campaignId: string;
    sample?: string;
    profile?: string;
    interiorLevel?: string;
    avoidList?: string[];
  }): Promise<Result<VoiceAnchor>> {
    const campaign = await this.storage.getCampaign(input.campaignId);
    if (!campaign) return refuse("not_found", `No campaign ${input.campaignId}.`);
    const existing = await this.storage.getVoiceAnchor(campaign.id);
    const sample = (input.sample ?? existing?.sampleVerbatim ?? "").trim();
    if (!sample) return refuse("invalid", "The voice sample can't be empty.");
    const interiorLevel = (input.interiorLevel ?? existing?.interiorLevel ?? "").trim() || "deep";
    const next: VoiceAnchor = {
      campaignId: campaign.id,
      sampleVerbatim: sample,
      profileMd: (input.profile ?? existing?.profileMd ?? "").trim(),
      interiorLevel,
      avoidList: (input.avoidList ?? existing?.avoidList ?? []).map((x) => x.trim()).filter(Boolean),
      voiceRulings: existing?.voiceRulings ?? [],
      scenesSinceAudit: existing?.scenesSinceAudit ?? 0,
    };
    if (
      existing &&
      existing.sampleVerbatim === next.sampleVerbatim &&
      existing.profileMd === next.profileMd &&
      existing.interiorLevel === next.interiorLevel &&
      JSON.stringify(existing.avoidList) === JSON.stringify(next.avoidList)
    ) {
      return ok(existing);
    }
    return ok(await this.storage.setVoiceAnchor(next, { author: "user", reason: "voice anchor edited in campaign settings" }));
  }

  // ================= chapters and GM notes =================

  async closeChapter(input: { sessionId: string; title: string; summary: string; recap?: string }): Promise<Result<ChapterClosed>> {
    const open = await this.openSession(input.sessionId);
    if (!open.ok) return open;
    const { campaign } = open.value;
    const unlogged = await this.unloggedScene(campaign.id);
    if (unlogged) return refuse("invalid", `${unloggedWarning(unlogged)} Then close the chapter.`);
    const number = campaign.currentChapter;
    if (input.recap !== undefined && hasLevel2Heading(input.recap)) return refuse("invalid", "Use ### or deeper headings inside the recap, not ##.");
    const updates = (await this.storage.listUpdates(campaign.id, { status: ["confirmed", "proposed"] })).filter((u) => u.chapter === number);
    const ids = [...new Set(updates.flatMap((u) => u.entityIds))];
    const refresh: { entity: Entity; updates: number }[] = [];
    for (const id of ids) {
      const e = await this.storage.getEntity(id);
      if (e) refresh.push({ entity: e, updates: updates.filter((u) => u.entityIds.includes(id)).length });
    }
    const clocks = (await this.storage.listGmNotes(campaign.id)).filter((n) => n.kind === "clock");
    const ag = await this.agendas(campaign);
    const anchor = await this.storage.getVoiceAnchor(campaign.id);
    const chapter = await this.storage.createChapter(
      { campaignId: campaign.id, number, title: input.title, summaryMd: input.summary, closedAt: new Date().toISOString(), recapMd: input.recap ?? "" },
      AI("close_chapter"),
    );
    await this.storage.updateCampaign(campaign.id, { currentChapter: number + 1 }, AI("close_chapter"));
    // The prompt audits the voice at every chapter opening, so the count restarts with each chapter.
    if (anchor && anchor.scenesSinceAudit > 0) await this.storage.setVoiceAnchor({ ...anchor, scenesSinceAudit: 0 }, AI("close_chapter"));
    return ok({
      chapter,
      refreshSummaries: refresh,
      clocks,
      voiceAuditDue: !!anchor && anchor.scenesSinceAudit >= VOICE_AUDIT_EVERY,
      scenesSinceAudit: anchor?.scenesSinceAudit ?? null,
      staleThreads: await this.staleThreads(campaign),
      agendas: ag.agendas,
      missingAgendas: ag.missing,
      nextChapter: number + 1,
    });
  }

  // ================= recaps and favorite passages (SPEC "Chapter recaps", "Favorite passages") =================

  /**
   * The user's decision on a chapter recap (web): approve it as written, or save their own text, which counts as
   * approved. Approval is optional: an unapproved recap is still used, labeled as not yet approved.
   */
  async userEditRecap(input: { chapterId: string; recap?: string; approve?: boolean }): Promise<Result<Chapter>> {
    const ch = await this.storage.getChapter(input.chapterId);
    if (!ch) return refuse("not_found", `No chapter ${input.chapterId}.`);
    const text = input.recap?.trim();
    if (input.recap !== undefined && !text) return refuse("invalid", "A recap needs some text.");
    if (text && hasLevel2Heading(text)) return refuse("invalid", "Use ### or deeper headings inside the recap, not ##.");
    if (text === undefined && !ch.recapMd.trim()) return refuse("invalid", "There is no recap to approve yet. Write one first.");
    if (text === undefined && !input.approve) return ok(ch);
    if ((text === undefined || text === ch.recapMd) && ch.recapStatus === "approved") return ok(ch);
    return ok(
      await this.storage.updateChapter(ch.id, { ...(text !== undefined && { recapMd: text }), recapStatus: "approved" }, { author: "user", reason: text !== undefined ? "recap edited" : "recap approved" }),
    );
  }

  /** MCP `save_passage`: the GM saves a passage the user marked as a favorite. At most PASSAGE_WORDS words. */
  async savePassage(input: { sessionId: string; passage: string }): Promise<Result<{ passage: VoicePassage; total: number; existing: boolean }>> {
    const open = await this.openSession(input.sessionId);
    if (!open.ok) return open;
    const { campaign } = open.value;
    const checked = await this.checkPassage(campaign, input.passage);
    if (!checked.ok) return checked;
    if (checked.value.existing) return ok({ passage: checked.value.existing, total: checked.value.total, existing: true });
    const scene = await this.storage.getLatestScene(campaign.id);
    const passage = await this.storage.createPassage({ campaignId: campaign.id, bodyMd: input.passage, sceneId: scene?.id ?? null }, AI("save_passage"));
    return ok({ passage, total: checked.value.total + 1, existing: false });
  }

  /** The user's own favorite, pasted in the web app's Voice card. */
  async userAddPassage(input: { campaignId: string; passage: string }): Promise<Result<VoicePassage>> {
    const campaign = await this.storage.getCampaign(input.campaignId);
    if (!campaign) return refuse("not_found", `No campaign ${input.campaignId}.`);
    const checked = await this.checkPassage(campaign, input.passage);
    if (!checked.ok) return checked;
    if (checked.value.existing) return ok(checked.value.existing);
    return ok(await this.storage.createPassage({ campaignId: campaign.id, bodyMd: input.passage }, { author: "user", reason: "favorite passage added" }));
  }

  /** Pin, unpin, retire, bring back or reword a favorite passage (web). */
  async userUpdatePassage(input: { passageId: string; pinned?: boolean; retired?: boolean; passage?: string }): Promise<Result<VoicePassage>> {
    const p = await this.storage.getPassage(input.passageId);
    if (!p) return refuse("not_found", `No passage ${input.passageId}.`);
    const patch: Partial<Pick<VoicePassage, "pinned" | "retired" | "bodyMd">> = {};
    if (input.pinned !== undefined && input.pinned !== p.pinned) patch.pinned = input.pinned;
    if (input.retired !== undefined && input.retired !== p.retired) patch.retired = input.retired;
    if (input.passage !== undefined && input.passage.trim() !== p.bodyMd) {
      const words = wordCount(input.passage);
      if (!words) return refuse("invalid", "A passage needs some text.");
      if (words > PASSAGE_WORDS) return refuse("invalid", `That passage is ${words} words; keep a favorite to ${PASSAGE_WORDS} or fewer.`);
      patch.bodyMd = input.passage;
    }
    if (!Object.keys(patch).length) return ok(p);
    const what = patch.retired === true ? "retired" : patch.retired === false ? "brought back" : patch.pinned === true ? "pinned" : patch.pinned === false ? "unpinned" : "edited";
    return ok(await this.storage.updatePassage(p.id, patch, { author: "user", reason: `favorite passage ${what}` }));
  }

  private async checkPassage(campaign: Campaign, text: string): Promise<Result<{ total: number; existing: VoicePassage | null }>> {
    const words = wordCount(text);
    if (!words) return refuse("invalid", "A passage needs some text.");
    if (words > PASSAGE_WORDS) {
      return refuse("invalid", `That passage is ${words} words. Keep a favorite to ${PASSAGE_WORDS} words or fewer: save the stretch the user liked best.`);
    }
    const all = await this.storage.listPassages(campaign.id, { includeRetired: true });
    const flat = (x: string) => x.replace(/\s+/g, " ").trim().toLowerCase();
    const existing = all.find((p) => flat(p.bodyMd) === flat(text)) ?? null;
    return ok({ total: all.filter((p) => !p.retired).length, existing });
  }

  async gmRead(input: { sessionId: string }): Promise<Result<GmNote[]>> {
    const open = await this.openSession(input.sessionId);
    if (!open.ok) return open;
    return ok(await this.storage.listGmNotes(open.value.campaign.id));
  }

  /** Creates or replaces a GM note. Clock data must be {step, steps, advances_on}. */
  async gmWrite(input: { sessionId: string; kind: GmNote["kind"]; key: string; body: string; data?: Record<string, unknown> }): Promise<Result<GmNote>> {
    const open = await this.openSession(input.sessionId);
    if (!open.ok) return open;
    const { campaign } = open.value;
    if (!GmNoteKind.safeParse(input.kind).success) return refuse("invalid", `kind must be one of ${GmNoteKind.options.join(", ")}.`);
    if (!Kebab.safeParse(input.key).success) return refuse("invalid", `key "${input.key}" must be lowercase kebab-case.`);
    if (input.kind === "clock") {
      const c = ClockData.safeParse(input.data);
      if (!c.success) return refuse("invalid", "A clock needs data {step, steps, advances_on}.");
      if (c.data.step < 0 || c.data.step > c.data.steps) return refuse("invalid", `Clock step must be between 0 and ${c.data.steps}.`);
    }
    const existing = (await this.storage.listGmNotes(campaign.id)).find((n) => n.kind === input.kind && n.key === input.key);
    if (existing) return ok(await this.storage.updateGmNote(existing.id, { bodyMd: input.body, data: input.data ?? existing.data }, AI("gm_write")));
    return ok(await this.storage.createGmNote({ campaignId: campaign.id, kind: input.kind, key: input.key, bodyMd: input.body, data: input.data ?? null }, AI("gm_write")));
  }

  /** Full-text search. In player view, hits that only match secret text are dropped. */
  async searchWiki(input: { sessionId: string; query: string; type?: Entity["type"]; view?: "gm" | "player" }): Promise<Result<{ entity: Entity; line: string }[]>> {
    const open = await this.openSession(input.sessionId);
    if (!open.ok) return open;
    const { campaign } = open.value;
    return ok(await this.searchPages({ worldId: campaign.worldId, campaignId: campaign.id, query: input.query, view: input.view ?? "gm", ...(input.type && { type: input.type }) }));
  }

  /** Search shared by the MCP tool and the web app's wiki browser. */
  async searchPages(input: { worldId: string; campaignId?: string | null; query: string; type?: Entity["type"]; view: "gm" | "player" }): Promise<{ entity: Entity; line: string }[]> {
    const campaignId = input.campaignId ?? null;
    const hits = await this.storage.search(input.worldId, input.query, { campaignId, ...(input.type && { type: input.type }) });
    if (input.view !== "player") return hits;
    const terms = input.query.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
    const out = [];
    for (const h of hits) {
      const page = (await this.storage.getPage(h.entity.id, { campaignId }))!;
      const visible = [page.name, ...page.aliases, page.summary, ...page.sections.filter((s) => s.visibility === "public").flatMap((s) => [s.heading, s.bodyMd])]
        .join(" ")
        .toLowerCase();
      const words = visible.match(/[\p{L}\p{N}]+/gu) ?? [];
      if (terms.every((t) => words.some((w) => w.startsWith(t)))) out.push(h);
    }
    return out;
  }

  /**
   * The PC's entity, from the PC sheet's name. Drives the player view and what counts as GM ONLY.
   * A sheet often carries more than the name ("Gail of Kyros, Clan Lambda (callsign Rook later)"), so when the
   * whole name matches no page, the part before the bracket is tried, then the part before the first comma.
   */
  async pcEntity(campaign: Campaign): Promise<Entity | null> {
    const name = (await this.storage.getPcSheet(campaign.id))?.data.name;
    if (typeof name !== "string") return null;
    const tries = new Set([name, name.split("(")[0]!, name.split(/[(,]/)[0]!].map((n) => n.trim()).filter(Boolean));
    for (const n of tries) {
      const r = await this.storage.resolveEntity(campaign.worldId, n, { campaignId: campaign.id });
      if (r.status === "resolved") return r.entity;
    }
    return null;
  }

  /** Set when the PC sheet has a name that leads to no page: secrets can't be told apart until it does. */
  private async pcWarning(campaign: Campaign): Promise<string[]> {
    const name = (await this.storage.getPcSheet(campaign.id))?.data.name;
    if (typeof name !== "string" || !name.trim() || (await this.pcEntity(campaign))) return [];
    return [`The PC sheet's name ("${name}") matches no character page, so the server can't tell what the PC knows: secrets may show outside GM ONLY and the leak check is off. Create the PC's page, or set the sheet's \`name\` to that page's name with \`update_campaign\`, before play.`];
  }

  /** Session lookup for tools that need the campaign. */
  async sessionCampaign(sessionId: string): Promise<Result<Campaign>> {
    const open = await this.openSession(sessionId);
    return open.ok ? ok(open.value.campaign) : open;
  }

  // ================= user writes (web app) =================

  /**
   * A page the user creates by hand in the web app: confirmed at once (the user is the one who approves),
   * written as the user, and refused like the GM's when a name or alias already names a page.
   * Created from a campaign screen it lives in that campaign's layer.
   */
  async userCreateEntity(input: Parameters<RulesEngine["createEntity"]>[0]): Promise<Result<EntityPage>> {
    return this.createEntity(input, { byUser: true });
  }

  /**
   * A user edit to a section. Changing what a section says needs an edit kind (retcon or forward).
   * The section is then locked against AI writes. `locked` alone locks or unlocks a section without
   * changing it (the web app's Lock / Unlock toggle); with a body it overrides the lock an edit sets.
   */
  async userEditSection(input: {
    entityId: string;
    key: string;
    campaignId?: string | null;
    heading?: string;
    body?: string;
    visibility?: "public" | "secret";
    editKind?: "retcon" | "forward";
    reason?: string;
    /** The body the user started editing from. If the stored body differs, someone (the GM) changed it meanwhile: refused as `stale`. */
    expectedBody?: string;
    /** Lock (true) or unlock (false) the section against GM writes. */
    locked?: boolean;
  }): Promise<Result<Section>> {
    const entity = await this.storage.getEntity(input.entityId);
    if (!entity) return refuse("not_found", `No entity ${input.entityId}.`);
    const factChange = input.body !== undefined || input.heading !== undefined;
    if (factChange && !EditKind.safeParse(input.editKind).success) {
      return refuse("edit_kind_required", "Choose whether this edit is a retcon (always true) or a change from now on (forward).");
    }
    if (input.body !== undefined && hasLevel2Heading(input.body)) return refuse("invalid", "Use ### or deeper inside a section, not ##.");
    const lockOnly = input.locked !== undefined && !factChange && !input.visibility;
    const reason = input.reason ?? (lockOnly ? (input.locked ? "section locked" : "section unlocked") : null);
    const meta: WriteMeta = { author: "user", editKind: input.editKind ?? null, reason };
    const existing = await this.findSection(entity.id, input.key, input.campaignId ?? null);
    if (lockOnly && !existing) return refuse("not_found", `${entity.slug} has no section "${input.key}" in this layer.`);
    if (lockOnly && existing!.lockedByUser === input.locked) return ok(existing!);
    if (input.expectedBody !== undefined && !sameText(existing?.bodyMd ?? "", input.expectedBody)) {
      return refuse("stale", "The GM changed this section while you were editing. Compare the two versions and choose which to keep.");
    }
    if (existing) {
      return ok(
        await this.storage.updateSection(
          existing.id,
          {
            ...(input.heading !== undefined && { heading: input.heading }),
            ...(input.body !== undefined && { bodyMd: input.body }),
            ...(input.visibility && { visibility: input.visibility }),
            ...(factChange && { lockedByUser: true }),
            ...(input.locked !== undefined && { lockedByUser: input.locked }),
          },
          meta,
        ),
      );
    }
    if (!input.heading) return refuse("invalid", `No section "${input.key}" yet; give a heading to add it.`);
    return ok(
      await this.storage.addSection(
        entity.id,
        {
          campaignId: input.campaignId ?? null,
          key: input.key,
          heading: input.heading,
          bodyMd: input.body ?? "",
          visibility: input.visibility ?? "public",
          lockedByUser: input.locked ?? true,
        },
        meta,
      ),
    );
  }

  /**
   * A user edit to a page's own fields. A new name keeps the old one as an alias and leaves the slug alone, so
   * links, tags, agendas and the page's address go on working; a name another page answers to is refused. A new
   * type drops the quick facts it has no field for (the version keeps them, so a restore brings them back).
   */
  async userEditEntity(input: {
    entityId: string;
    patch: { name?: string; aliases?: string[]; summary?: string; source?: Entity["source"]; type?: Entity["type"] };
    editKind?: "retcon" | "forward";
    reason?: string;
    /** The summary the user started editing from; a different stored summary is refused as `stale`. */
    expectedSummary?: string;
  }): Promise<Result<Entity>> {
    const entity = await this.storage.getEntity(input.entityId);
    if (!entity) return refuse("not_found", `No entity ${input.entityId}.`);
    if (input.expectedSummary !== undefined && !sameText(entity.summary, input.expectedSummary)) {
      return refuse("stale", "The GM changed the summary while you were editing. Compare the two versions and choose which to keep.");
    }
    const factChange = input.patch.summary !== undefined || input.patch.name !== undefined || input.patch.type !== undefined;
    if (factChange && !EditKind.safeParse(input.editKind).success) {
      return refuse("edit_kind_required", "Choose whether this edit is a retcon (always true) or a change from now on (forward).");
    }
    const patch: EntityPatch = { ...input.patch };
    if (patch.name !== undefined) {
      patch.name = patch.name.replace(/\s+/g, " ").trim();
      if (!slugify(patch.name)) return refuse("invalid", "A page needs a name.");
      if (patch.name !== entity.name) {
        // A world page shows in every campaign, so its name must be free in each of them too.
        const layers = entity.campaignId ? [entity.campaignId] : [null, ...(await this.storage.listCampaigns(entity.worldId)).map((c) => c.id)];
        for (const layer of layers) {
          const r = await this.storage.resolveEntity(entity.worldId, patch.name, { campaignId: layer });
          const other = r.status === "resolved" ? r.entity : r.status === "ambiguous" ? r.candidates.find((e) => e.id !== entity.id) : null;
          if (other && other.id !== entity.id) return refuse("duplicate", `"${patch.name}" already names ${other.name}. Pick another name.`, { ref: other.slug });
        }
        const key = slugify(patch.name);
        patch.aliases = [...(patch.aliases ?? entity.aliases).filter((a) => slugify(a) !== key)];
        if (slugify(entity.name) !== key && !patch.aliases.some((a) => slugify(a) === slugify(entity.name))) patch.aliases.push(entity.name);
      }
    }
    if (patch.type !== undefined && patch.type !== entity.type) {
      if (!EntityType.safeParse(patch.type).success) return refuse("invalid", `Unknown page type "${patch.type}".`);
      if (entity.type === "character") {
        for (const c of await this.storage.listCampaigns(entity.worldId)) {
          if ((await this.pcEntity(c))?.id === entity.id) return refuse("invalid", `${entity.name} is the player character in ${c.name}, so the page has to stay a character.`);
        }
      }
      const type = patch.type;
      patch.facts = entity.facts.filter((f) => factFits(type, f));
    }
    return ok(await this.storage.updateEntity(entity.id, patch, { author: "user", editKind: input.editKind ?? null, reason: input.reason ?? null }));
  }

  /**
   * The user sets quick facts from the web app: in the campaign layer when a campaign is given, else the world's.
   * `secret` marks the facts set here as secret (the GM view shows them; the player view once the PC knows).
   */
  async userSetFacts(input: { entityId: string; campaignId?: string | null; facts: Record<string, string | null>; secret?: boolean }): Promise<Result<Entity>> {
    const entity = await this.storage.getEntity(input.entityId);
    if (!entity) return refuse("not_found", `No entity ${input.entityId}.`);
    const campaignId = input.campaignId ?? null;
    if (campaignId) {
      const c = await this.storage.getCampaign(campaignId);
      if (!c || c.worldId !== entity.worldId) return refuse("not_found", `No campaign ${campaignId} in this world.`);
    }
    const merged = await mergeFacts(entity, input.facts, campaignId, input.secret ? "secret" : "public", (ref) => this.resolveIn(entity.worldId, campaignId, ref));
    if (!merged.ok) return merged;
    return ok(await this.storage.updateEntity(entity.id, { facts: merged.value.facts }, { author: "user", reason: "quick facts edited in the web app" }));
  }

  // ================= nested pages (SPEC "Parents and facts") =================

  /**
   * Resolve a parent reference for `child` (null or "" means no parent): the same world, a world page's parent
   * must be a world page, and the parent chain may not loop back to the child.
   */
  private async parentFor(child: Pick<Entity, "id" | "worldId" | "campaignId" | "parentId">, ref: string | null, campaignId: string | null): Promise<Result<string | null>> {
    const text = (ref ?? "").trim();
    if (!text) return ok(null);
    const r = await this.resolveIn(child.worldId, child.campaignId ?? campaignId, text);
    if (!r.ok) {
      const { rule, message, ...extra } = r.refusal;
      return refuse(rule, `parent: ${message}`, extra);
    }
    const parent = r.value;
    if (parent.id === child.id) return refuse("invalid", "A page can't sit inside itself.");
    if (parent.campaignId && parent.campaignId !== child.campaignId) {
      return refuse("invalid", child.campaignId ? `${parent.name} belongs to another campaign.` : `${parent.name} exists only in one campaign, so a world page can't sit inside it.`);
    }
    const seen = new Set([child.id]);
    for (let p: Entity | null = parent; p; p = p.parentId ? await this.storage.getEntity(p.parentId) : null) {
      if (seen.has(p.id)) return refuse("invalid", `${parent.name} already sits inside ${child.id ? "this page" : "it"}, so that would make a loop.`);
      seen.add(p.id);
    }
    return ok(parent.id);
  }

  /** The pages above this one, nearest first (a tavern's city, then its region). Rejected or missing parents end the chain. */
  async parentChain(entity: Pick<Entity, "id" | "parentId">): Promise<Entity[]> {
    const out: Entity[] = [];
    const seen = new Set([entity.id]);
    for (let id = entity.parentId; id && !seen.has(id); ) {
      const p = await this.storage.getEntity(id);
      if (!p || p.status === "rejected") break;
      out.push(p);
      seen.add(p.id);
      id = p.parentId;
    }
    return out;
  }

  /** The user moves a page inside another one (web app), or takes it out with null. */
  async userSetParent(input: { entityId: string; parent: string | null; campaignId?: string | null }): Promise<Result<Entity>> {
    const entity = await this.storage.getEntity(input.entityId);
    if (!entity) return refuse("not_found", `No entity ${input.entityId}.`);
    const p = await this.parentFor(entity, input.parent, input.campaignId ?? null);
    if (!p.ok) return p;
    if (p.value === entity.parentId) return refuse("invalid", "Nothing changed.");
    return ok(await this.storage.updateEntity(entity.id, { parentId: p.value }, { author: "user", reason: p.value ? "moved inside another page in the web app" : "taken out of its parent page in the web app" }));
  }

  // ================= images (SPEC "Images") =================

  /**
   * Add, replace or remove a page's image or a world's cover (web app only). `file` is already resized by the
   * web app; PNG, JPEG or WebP, 2 MB at most. With no file and an image in place, `alt` alone changes its alt
   * text. `file: null` removes the image. The file goes to the file store first, then one entity or world write.
   */
  async userSetImage(input: {
    entityId?: string;
    worldId?: string;
    file?: StoredFile | null;
    alt?: string;
    uploadedBy?: string | null;
  }): Promise<Result<ImageRef | null>> {
    const entity = input.entityId ? await this.storage.getEntity(input.entityId) : null;
    if (input.entityId && !entity) return refuse("not_found", `No entity ${input.entityId}.`);
    const world = await this.storage.getWorld(entity?.worldId ?? input.worldId ?? "");
    if (!world) return refuse("not_found", `No world ${input.worldId ?? ""}.`);
    const current = entity ? entity.image : world.cover;
    const alt = (input.alt ?? current?.alt ?? "").trim();
    if (alt.length > 300) return refuse("invalid", "Alt text is 300 characters at most.");
    let next: ImageRef | null;
    if (input.file === null) {
      if (!current) return refuse("invalid", "There is no image to remove.");
      next = null;
    } else if (input.file) {
      const ext = IMAGE_TYPES[input.file.contentType as ImageType];
      if (!ext) return refuse("invalid", "Images must be PNG, JPEG or WebP.");
      if (!input.file.bytes.length) return refuse("invalid", "That file is empty.");
      if (input.file.bytes.length > MAX_IMAGE_BYTES) return refuse("invalid", "Images are 2 MB at most.");
      const key = `${world.ownerId}/${randomUUID()}.${ext}`;
      await this.files.put(key, input.file);
      next = { key, alt, uploadedBy: input.uploadedBy ?? null };
    } else {
      if (!current) return refuse("invalid", "Upload an image first.");
      if (alt === current.alt) return refuse("invalid", "Nothing changed.");
      next = { ...current, alt };
    }
    const what = next ? (input.file ? (current ? "image replaced" : "image added") : "image alt text changed") : "image removed";
    const meta: WriteMeta = { author: "user", reason: `${what} in the web app` };
    if (entity) await this.storage.updateEntity(entity.id, { image: next }, meta);
    else await this.storage.updateWorld(world.id, { cover: next }, meta);
    return ok(next);
  }

  /** An image file by its key (the web app serves it; the file store's own access rules apply). */
  async readImage(key: string): Promise<StoredFile | null> {
    if (!safeKey(key)) return null;
    return this.files.get(key);
  }

  /** Approve a page Claude drafted. It becomes ordinary canon for its layer. */
  async approvePage(entityId: string): Promise<Result<Entity>> {
    const e = await this.storage.getEntity(entityId);
    if (!e) return refuse("not_found", `No entity ${entityId}.`);
    if (e.status !== "proposed") return refuse("invalid", `${e.name} is ${e.status}, not proposed.`);
    return ok(await this.storage.updateEntity(e.id, { status: "confirmed" }, { author: "user", reason: "page approved" }));
  }

  /**
   * Reject a page Claude drafted. Nothing is deleted: the page stays as a record, drops out of lookups,
   * search and context, and gives up its slug so the name can be drafted again.
   */
  async rejectPage(entityId: string): Promise<Result<Entity>> {
    const e = await this.storage.getEntity(entityId);
    if (!e) return refuse("not_found", `No entity ${entityId}.`);
    if (e.status !== "proposed") return refuse("invalid", `${e.name} is ${e.status}, not proposed.`);
    const slug = `${e.slug}-rejected-${e.id.slice(0, 8)}`;
    return ok(await this.storage.updateEntity(e.id, { status: "rejected", slug }, { author: "user", reason: "page rejected" }));
  }

  /** Pages Claude drafted that wait for the user: the world's own, plus the campaign's when given. */
  async proposedPages(worldId: string, campaignId?: string | null): Promise<Entity[]> {
    return this.storage.listEntities(worldId, { campaignId: campaignId ?? null, status: ["proposed"] });
  }

  /** Approve a proposed update. If it supersedes another, that one becomes `superseded`. */
  async approveUpdate(updateId: string): Promise<Result<Update>> {
    const u = await this.storage.getUpdate(updateId);
    if (!u) return refuse("not_found", `No update ${updateId}.`);
    if (u.status !== "proposed") return refuse("invalid", `Update #${u.seq} is ${u.status}, not proposed.`);
    const confirmed = await this.storage.updateUpdate(u.id, { status: "confirmed" }, { author: "user", reason: "approved" });
    await this.supersedeOld(u);
    return ok(confirmed);
  }

  /** The update a newly confirmed one replaces, if any, becomes `superseded`. */
  private async supersedeOld(u: Update): Promise<void> {
    const old = u.supersedesId ? await this.storage.getUpdate(u.supersedesId) : null;
    if (old?.status === "confirmed") await this.storage.updateUpdate(old.id, { status: "superseded" }, { author: "user", reason: `superseded by #${u.seq}` });
  }

  /**
   * The user takes back a confirmed update: it never happened, so it becomes `retconned` and leaves the GM's
   * context. The update it had replaced stands again, unless another confirmed update replaces that one too.
   */
  async userUndoUpdate(updateId: string): Promise<Result<{ update: Update; restored: Update | null }>> {
    const u = await this.storage.getUpdate(updateId);
    if (!u) return refuse("not_found", `No update ${updateId}.`);
    if (u.status !== "confirmed") return refuse("invalid", `Update #${u.seq} is ${u.status}, not confirmed.`);
    const update = await this.storage.updateUpdate(u.id, { status: "retconned" }, { author: "user", editKind: "retcon", reason: "undone by the user" });
    const old = u.supersedesId ? await this.storage.getUpdate(u.supersedesId) : null;
    let restored: Update | null = null;
    if (old?.status === "superseded" && !(await this.storage.listUpdates(u.campaignId, { status: ["confirmed"] })).some((x) => x.supersedesId === old.id)) {
      restored = await this.storage.updateUpdate(old.id, { status: "confirmed" }, { author: "user", editKind: "retcon", reason: `#${u.seq} undone, so #${old.seq} stands again` });
    }
    return ok({ update, restored });
  }

  /** The user brings back an update that was undone, retracted or rejected: it is confirmed again. */
  async userBringBackUpdate(updateId: string): Promise<Result<Update>> {
    const u = await this.storage.getUpdate(updateId);
    if (!u) return refuse("not_found", `No update ${updateId}.`);
    if (u.status !== "retconned" && u.status !== "rejected") return refuse("invalid", `Update #${u.seq} is ${u.status}; only an undone or rejected update can be brought back.`);
    const back = await this.storage.updateUpdate(u.id, { status: "confirmed" }, { author: "user", editKind: "retcon", reason: "brought back by the user" });
    await this.supersedeOld(u);
    return ok(back);
  }

  /** Reject, or mark retconned. Nothing is deleted: the update stays as a record. */
  async setUpdateStatus(updateId: string, status: "rejected" | "retconned"): Promise<Result<Update>> {
    const u = await this.storage.getUpdate(updateId);
    if (!u) return refuse("not_found", `No update ${updateId}.`);
    return ok(await this.storage.updateUpdate(u.id, { status }, { author: "user", reason: status }));
  }

  async setApprovalMode(campaignId: string, mode: Campaign["approvalMode"], policy?: Campaign["severityPolicy"]): Promise<Result<Campaign>> {
    if (!ApprovalMode.safeParse(mode).success) return refuse("invalid", `Unknown approval mode "${mode}".`);
    if (policy && !SeverityPolicy.safeParse(policy).success) return refuse("invalid", "Severity policy needs a mode for minor and major.");
    const c = await this.storage.getCampaign(campaignId);
    if (!c) return refuse("not_found", `No campaign ${campaignId}.`);
    return ok(await this.storage.updateCampaign(campaignId, { approvalMode: mode, ...(policy && { severityPolicy: policy }) }, { author: "user" }));
  }

  /**
   * The spoiler setting Claude is told about (it always reads the GM view). What a screen shows is decided per
   * device by the web app; `WebViews.scope` falls back to this only when it isn't told.
   */
  async setSpoilers(campaignId: string, on: boolean): Promise<Result<Campaign>> {
    const c = await this.storage.getCampaign(campaignId);
    if (!c) return refuse("not_found", `No campaign ${campaignId}.`);
    if (c.spoilersOn === on) return ok(c);
    return ok(await this.storage.updateCampaign(campaignId, { spoilersOn: on }, { author: "user", reason: on ? "spoilers on" : "spoilers off" }));
  }

  /** Edit a proposed update before approving it, or correct a confirmed one; a confirmed one's new text needs an edit kind. */
  async userEditUpdate(updateId: string, patch: { body?: string; severity?: Update["severity"]; editKind?: "retcon" | "forward" }): Promise<Result<Update>> {
    const u = await this.storage.getUpdate(updateId);
    if (!u) return refuse("not_found", `No update ${updateId}.`);
    if (u.status !== "proposed" && u.status !== "confirmed") return refuse("invalid", `Update #${u.seq} is ${u.status}; only proposed and confirmed updates can be edited.`);
    if (patch.body !== undefined && !patch.body.trim()) return refuse("invalid", "An update needs some text.");
    if (patch.severity && !Severity.safeParse(patch.severity).success) return refuse("invalid", "Severity is minor or major.");
    if (patch.severity === "minor" && FORCED_MAJOR_TYPES.has(u.type)) return refuse("invalid", `A ${u.type} update is always major.`);
    const confirmed = u.status === "confirmed";
    if (confirmed && patch.body !== undefined && !sameText(patch.body, u.bodyMd) && !EditKind.safeParse(patch.editKind).success) {
      return refuse("edit_kind_required", "Choose whether this edit is a retcon (always true) or a change from now on (forward).");
    }
    return ok(
      await this.storage.updateUpdate(u.id, { ...(patch.body !== undefined && { bodyMd: patch.body }), ...(patch.severity && { severity: patch.severity }) }, { author: "user", editKind: (confirmed && patch.editKind) || null, reason: confirmed ? "edited after it was confirmed" : "edited in review" }),
    );
  }

  /** Bulk-approve every proposed minor update that isn't parked in a conflict. */
  async approveAllMinor(campaignId: string): Promise<Result<Update[]>> {
    const queue = await this.reviewQueue(campaignId);
    const out: Update[] = [];
    for (const u of queue.filter((x) => x.severity === "minor" && !x.conflictsWith)) {
      const r = await this.approveUpdate(u.id);
      if (r.ok) out.push(r.value);
    }
    return ok(out);
  }

  /** Proposed updates for the review queue, conflicts pinned on top. */
  async reviewQueue(campaignId: string): Promise<Update[]> {
    const proposed = await this.storage.listUpdates(campaignId, { status: ["proposed"] });
    return [...proposed.filter((u) => u.conflictsWith), ...proposed.filter((u) => !u.conflictsWith)];
  }

  /** Restore an entity, section or update to the state recorded in a version (or the state before it). Writes a new version. */
  async restoreVersion(versionId: string, editKind: "retcon" | "forward", side: "after" | "before" = "after"): Promise<Result<unknown>> {
    const v = await this.storage.getVersion(versionId);
    if (!v) return refuse("not_found", `No version ${versionId}.`);
    // "after" restores the state this version wrote; "before" undoes it.
    const state = (side === "before" ? v.before : (v.after ?? v.before)) as Record<string, unknown> | null;
    if (!state) return refuse("invalid", "That version has no recorded state.");
    const meta: WriteMeta = { author: "user", editKind, reason: `restored version ${v.id}` };
    switch (v.objectType) {
      case "entity": {
        if ("fact" in state && !("name" in state)) return refuse("invalid", "That version only recorded who learned a fact; there is nothing to restore.");
        const e = state as unknown as Entity;
        if (e.parentId && !(await this.storage.getEntity(e.parentId))) e.parentId = null;
        return ok(
          await this.storage.updateEntity(
            v.objectId,
            { type: e.type, name: e.name, aliases: e.aliases, source: e.source, summary: e.summary, ...(Array.isArray(e.facts) && { facts: e.facts }), ...("image" in e && { image: e.image ?? null }), ...("parentId" in e && { parentId: e.parentId ?? null }) },
            meta,
          ),
        );
      }
      case "section": {
        const s = state as unknown as Section;
        return ok(await this.storage.updateSection(v.objectId, { heading: s.heading, bodyMd: s.bodyMd, visibility: s.visibility, lockedByUser: true }, meta));
      }
      case "update": {
        const u = state as unknown as Update;
        return ok(await this.storage.updateUpdate(v.objectId, { status: u.status, severity: u.severity, bodyMd: u.bodyMd }, meta));
      }
      case "timeline_entry": {
        const t = state as unknown as TimelineEntry;
        return ok(
          await this.storage.updateTimelineEntry(
            v.objectId,
            { position: t.position, when: t.when, title: t.title, bodyMd: t.bodyMd, entityIds: t.entityIds, visibility: t.visibility, source: t.source, removed: t.removed },
            meta,
          ),
        );
      }
      case "chapter": {
        const ch = state as unknown as Chapter;
        if (!("recapStatus" in ch)) return refuse("invalid", "That version predates chapter recaps; there is nothing to restore.");
        return ok(await this.storage.updateChapter(v.objectId, { title: ch.title, summaryMd: ch.summaryMd, recapMd: ch.recapMd, recapStatus: ch.recapStatus }, meta));
      }
      case "voice_passage": {
        const p = state as unknown as VoicePassage;
        return ok(await this.storage.updatePassage(v.objectId, { bodyMd: p.bodyMd, pinned: p.pinned, retired: p.retired }, meta));
      }
      case "ruling": {
        const r = state as unknown as Ruling;
        if (!("status" in r)) return refuse("invalid", "That version predates ruling edits; there is nothing to restore.");
        return ok(await this.storage.updateRuling(v.objectId, { kind: r.kind, rule: r.rule, status: r.status, replacedById: r.replacedById, entityIds: r.entityIds, watch: r.watch, patterns: r.patterns }, meta));
      }
      default:
        return refuse("invalid", `Restoring a ${v.objectType} isn't supported.`);
    }
  }

  // ================= timelines (SPEC "Timelines") =================

  /**
   * The timeline the GM reads: the world's entries plus this campaign's own, by position. During play pass the
   * session (GM view: secrets included); while building the world pass the world id.
   */
  async readTimeline(input: { sessionId?: string; worldId?: string }): Promise<Result<{ world: World; campaign: Campaign | null; entries: TimelineEntry[] }>> {
    const where = await this.timelineScope(input);
    if (!where.ok) return where;
    const { world, campaign } = where.value;
    return ok({ world, campaign, entries: await this.storage.listTimelineEntries(world.id, { campaignId: campaign?.id ?? null }) });
  }

  /**
   * Add, change, move or remove one timeline entry (the GM's `write_timeline`). During play (session) a new
   * entry joins the campaign's own history; an existing entry is changed where it lives, as page edits are.
   * While building the world (world id) entries are the world's. `after` places the entry after another entry
   * ("start" puts it first); a new entry without it goes last. Removing keeps the row, marked removed.
   */
  async writeTimeline(input: TimelineWrite & { sessionId?: string; worldId?: string }): Promise<Result<TimelineEntry>> {
    // `knows` (who in the story knows a secret entry) is checked in timelineWrite, before anything is written.
    const where = await this.timelineScope(input);
    if (!where.ok) return where;
    if (input.source === "ruling") return refuse("invalid", "source must be canon, invention or unverified; rulings come from the user (record_ruling).");
    const { world, campaign } = where.value;
    const how = campaign ? `write_timeline in campaign "${campaign.name}"` : `write_timeline while building world "${world.name}"`;
    return this.timelineWrite(world, campaign, input, { author: "ai", reason: how });
  }

  /** The web app's timeline editor: the same write as the user. `campaignId` puts a new entry in that campaign's layer. */
  async userWriteTimeline(input: TimelineWrite & { worldId: string; campaignId?: string | null }): Promise<Result<TimelineEntry>> {
    const world = await this.storage.getWorld(input.worldId);
    if (!world) return refuse("not_found", `No world ${input.worldId}.`);
    let campaign: Campaign | null = null;
    if (input.campaignId) {
      campaign = await this.storage.getCampaign(input.campaignId);
      if (!campaign || campaign.worldId !== world.id) return refuse("not_found", `No campaign ${input.campaignId} in this world.`);
    }
    return this.timelineWrite(world, campaign, input, { author: "user", reason: "timeline edited in the web app" });
  }

  /**
   * Turn the dated lines of the world's Timeline page ("- **Year 201**: ...") into world entries, in order,
   * keeping each section's visibility. Only while the world has no entries yet; the page itself is left as it is.
   */
  async entriesFromTimelinePage(worldId: string): Promise<Result<TimelineEntry[]>> {
    const world = await this.storage.getWorld(worldId);
    if (!world) return refuse("not_found", `No world ${worldId}.`);
    if ((await this.storage.listTimelineEntries(worldId, { includeRemoved: true })).some((t) => !t.campaignId)) {
      return refuse("invalid", "This world already has timeline entries.");
    }
    const e = await this.storage.getEntityBySlug(worldId, TIMELINE_SLUG);
    const page = e && !e.campaignId ? await this.storage.getPage(e.id, { campaignId: null }) : null;
    if (!page) return refuse("not_found", "This world has no Timeline page.");
    const out: TimelineEntry[] = [];
    let position = 1;
    for (const sec of page.sections) {
      for (const line of timelineLines(sec.bodyMd).entries) {
        out.push(
          await this.storage.createTimelineEntry(
            { worldId, position: position++, when: line.when, title: tidyTitle(line.text) || line.when, source: page.source === "ruling" ? "canon" : page.source, visibility: sec.visibility },
            { author: "user", reason: `made from the Timeline page section "${sec.heading}"` },
          ),
        );
      }
    }
    if (!out.length) return refuse("invalid", 'The Timeline page has no dated lines ("- **Year 201**: what happened").');
    return ok(out);
  }

  private async timelineScope(input: { sessionId?: string; worldId?: string }): Promise<Result<{ world: World; campaign: Campaign | null }>> {
    if (input.sessionId) {
      const open = await this.openSession(input.sessionId);
      if (!open.ok) return open;
      return ok({ world: (await this.storage.getWorld(open.value.campaign.worldId))!, campaign: open.value.campaign });
    }
    if (input.worldId) {
      const world = await this.storage.getWorld(input.worldId);
      if (!world) return refuse("not_found", `No world ${input.worldId}. Call list_worlds.`);
      return ok({ world, campaign: null });
    }
    return refuse("invalid", "Give campaign_id during play, or world_id while building the world.");
  }

  private async timelineWrite(world: World, campaign: Campaign | null, input: TimelineWrite, meta: WriteMeta): Promise<Result<TimelineEntry>> {
    const p = TimelineWrite.safeParse(input);
    if (!p.success) return refuse("invalid", p.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
    const w = p.data;
    const list = await this.storage.listTimelineEntries(world.id, { campaignId: campaign?.id ?? null });
    let existing: TimelineEntry | null = null;
    if (w.entry_id) {
      existing = await this.storage.getTimelineEntry(w.entry_id);
      if (!existing || existing.worldId !== world.id || (existing.campaignId && existing.campaignId !== campaign?.id)) {
        return refuse("not_found", `No timeline entry ${w.entry_id} here. Call read_timeline for entry ids.`);
      }
      if (w.remove) return ok(await this.storage.updateTimelineEntry(existing.id, { removed: true }, meta));
      if (existing.removed && w.remove !== false) return refuse("invalid", "That entry was removed. Pass remove: false to put it back.");
    } else {
      if (w.remove) return refuse("invalid", "Give entry_id to remove an entry.");
      if (!w.title?.trim()) return refuse("invalid", "A new timeline entry needs a title (what happened, in a few words).");
    }

    let entityIds: string[] | undefined;
    if (w.entities) {
      entityIds = [];
      for (const ref of w.entities) {
        const r = await this.resolveIn(world.id, campaign?.id ?? null, ref);
        if (!r.ok) return r;
        entityIds.push(r.value.id);
      }
      entityIds = [...new Set(entityIds)];
    }

    let knowers: string[] | null = null;
    if (w.knows) {
      if ((w.visibility ?? existing?.visibility ?? "public") !== "secret") {
        return refuse("invalid", "knows is for secret entries: everyone can know a public one. Pass visibility: secret, or leave knows out.");
      }
      knowers = [];
      for (const ref of w.knows) {
        const r = await this.resolveIn(world.id, campaign?.id ?? null, ref);
        if (!r.ok) return r;
        knowers.push(r.value.id);
      }
    }

    let position: number | undefined;
    if (w.after !== undefined) {
      const others = list.filter((t) => t.id !== existing?.id);
      if (w.after === "start") position = others.length ? others[0]!.position - 1 : 1;
      else {
        const i = others.findIndex((t) => t.id === w.after);
        if (i < 0) return refuse("not_found", `No timeline entry ${w.after} to place this after. Call read_timeline for entry ids.`);
        const next = others[i + 1];
        position = next ? (others[i]!.position + next.position) / 2 : others[i]!.position + 1;
      }
    } else if (!existing) position = list.length ? list[list.length - 1]!.position + 1 : 1;

    const fields = {
      ...(position !== undefined && { position }),
      ...(w.when !== undefined && { when: w.when }),
      ...(w.title !== undefined && { title: w.title }),
      ...(w.body !== undefined && { bodyMd: w.body }),
      ...(entityIds && { entityIds }),
      ...(w.visibility && { visibility: w.visibility }),
      ...(w.source && { source: w.source }),
      ...(existing?.removed && w.remove === false && { removed: false }),
    };
    let entry: TimelineEntry;
    if (existing) {
      if (fields.title !== undefined && !fields.title.trim()) return refuse("invalid", "A timeline entry needs a title.");
      entry = await this.storage.updateTimelineEntry(existing.id, fields, meta);
    } else {
      entry = await this.storage.createTimelineEntry(
        { worldId: world.id, campaignId: campaign?.id ?? null, source: meta.author === "user" ? "canon" : "invention", ...fields, position: position!, title: w.title! },
        meta,
      );
    }
    if (knowers?.length) await this.storage.addTimelineEntryKnowers(entry.id, knowers, { ...meta, reason: `${meta.reason ?? "timeline"}: who knows "${entry.title}"` });
    return ok(entry);
  }

  // ================= helpers =================

  /** Alias resolution: every reference becomes a canonical entity, or a refusal with the closest matches. */
  async resolve(campaign: Campaign, ref: string): Promise<Result<Entity>> {
    return this.resolveIn(campaign.worldId, campaign.id, ref);
  }

  private async resolveIn(worldId: string, campaignId: string | null, ref: string): Promise<Result<Entity>> {
    const r = await this.storage.resolveEntity(worldId, ref, { campaignId });
    if (r.status === "resolved") return ok(r.entity);
    if (r.status === "ambiguous") {
      const slugs = r.candidates.map((e) => e.slug);
      return refuse("ambiguous_reference", `"${ref}" matches more than one entity: ${slugs.join(", ")}. Use the slug.`, { ref, suggestions: slugs });
    }
    const slugs = r.suggestions.map((e) => e.slug);
    return refuse(
      "unknown_reference",
      slugs.length
        ? `No entity called "${ref}". Closest matches: ${slugs.join(", ")}. Use one of these, or create the entity first.`
        : `No entity called "${ref}". Create it with create_entity first, or check the spelling with search_wiki.`,
      { ref, suggestions: slugs },
    );
  }

  private async resolveAll(campaign: Campaign, refs: string[]): Promise<Result<Entity[]>> {
    const out: Entity[] = [];
    for (const ref of refs) {
      const r = await this.resolve(campaign, ref);
      if (!r.ok) return r;
      out.push(r.value);
    }
    return ok(dedupe(out));
  }

  private async requireRead(sessionId: string, entity: Entity): Promise<Result<true>> {
    if (await this.storage.hasRead(sessionId, entity.id)) return ok(true);
    return refuse(
      "read_before_write",
      `Read ${entity.slug} before writing to it: call read_entity("${entity.slug}") or include it in get_context, then retry.`,
      { ref: entity.slug },
    );
  }

  private async findSection(entityId: string, key: string, campaignId: string | null): Promise<Section | null> {
    const page = await this.storage.getPage(entityId, { campaignId });
    const own = (page?.sections ?? []).filter((s) => s.campaignId === campaignId);
    // An older "to-pc" style section stands in for `to-the-pc`, so editing the label changes it instead of adding a second one.
    if (key === TO_PC_KEY && page?.type === "character") return findToPcSection(own) ?? null;
    return own.find((s) => s.key === key) ?? null;
  }

  private async unloggedScene(campaignId: string): Promise<Scene | null> {
    const last = await this.storage.getLatestScene(campaignId);
    return last && !last.loggedAt ? last : null;
  }
}

/** One timeline write (SPEC "Timelines"): add (no entry_id), change, move (`after`) or remove an entry. */
export const TimelineWrite = z.object({
  entry_id: z.string().optional(),
  when: z.string().max(200).optional(),
  title: z.string().max(300).optional(),
  body: z.string().optional(),
  entities: z.array(z.string()).optional(),
  visibility: Visibility.optional(),
  source: Source.optional(),
  after: z.string().optional(),
  remove: z.boolean().optional(),
  /** Secret entries only: who in the story knows it. Naming the PC shows it in the player view. Adds to the list. */
  knows: z.array(z.string()).optional(),
});
export type TimelineWrite = z.infer<typeof TimelineWrite>;

/** Approval modes: what status an AI write gets in this campaign. */
export function statusFor(campaign: Pick<Campaign, "approvalMode" | "severityPolicy">, severity: "minor" | "major"): UpdateStatus {
  const mode = campaign.approvalMode === "mixed" ? campaign.severityPolicy[severity] : campaign.approvalMode;
  return mode === "autopilot" ? "confirmed" : "proposed";
}

/**
 * What status a page Claude drafts gets. A campaign page follows the campaign's mode, treating a new page as
 * major under mixed; a world page follows the world's default mode, where mixed counts as review.
 */
export function pageStatusFor(target: Pick<Campaign, "approvalMode" | "severityPolicy"> | Pick<World, "defaultApprovalMode">): PageStatus {
  if ("approvalMode" in target) return statusFor(target, "major") === "confirmed" ? "confirmed" : "proposed";
  return target.defaultApprovalMode === "autopilot" ? "confirmed" : "proposed";
}

function unloggedWarning(scene: Scene): string {
  return `Scene ch-${String(scene.chapter).padStart(2, "0")}-s${scene.number} was never logged. Call log_scene for it before narrating.`;
}

function changedFields(before: unknown, after: unknown): string[] {
  if (!before || !after) return [];
  const b = before as Record<string, unknown>;
  const a = after as Record<string, unknown>;
  return Object.keys(a).filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k]));
}

/** The changelog as compact Markdown, one line per change. */
export function formatChangelog(entries: ChangelogEntry[]): string {
  if (!entries.length) return "_No changes._";
  return entries
    .map((e) => {
      const what = e.action === "created" ? `${e.objectType} created` : `${e.objectType} changed (${e.fields.join(", ") || "no fields"})`;
      const kind = e.editKind ? `, ${e.editKind}` : "";
      const why = e.reason ? `: ${e.reason}` : "";
      return `- ${e.at.slice(0, 16).replace("T", " ")} · ${e.author.toUpperCase()}${kind} · ${e.about.join(", ")} · ${what}${why}`;
    })
    .join("\n");
}


/** A dated line's text as an entry title: first letter up, no closing full stop ("the Compact." -> "The Compact"). */
function tidyTitle(s: string): string {
  const t = s.trim().replace(/(?<!\.)\.$/, "");
  return t.charAt(0).toUpperCase() + t.slice(1);
}

/**
 * A thread by id or title: an exact title (any case) first, then the one open thread whose title contains the
 * words asked for ("the debt" finds "Rickard's debt to the Iron Bank"). Two partial matches find nothing.
 */
function findThread(threads: Thread[], q: string): Thread | undefined {
  const want = q.trim().toLowerCase();
  const exact = threads.find((t) => t.id === q || t.title.toLowerCase() === want);
  if (exact) return exact;
  const words = want.split(/\s+/).filter((w) => w.length > 2 && !["the", "and"].includes(w));
  if (!words.length) return undefined;
  const partial = threads.filter((t) => t.state === "open" && words.every((w) => t.title.toLowerCase().includes(w)));
  return partial.length === 1 ? partial[0] : undefined;
}

/** The versions reason for a thread change made in log_scene: names the scene, e.g. "log_scene ch-02-s3". */
const threadReason = (scene: Scene) => `log_scene ch-${String(scene.chapter).padStart(2, "0")}-s${scene.number}`;

function dedupe(es: Entity[]): Entity[] {
  const seen = new Set<string>();
  return es.filter((e) => (seen.has(e.id) ? false : (seen.add(e.id), true)));
}

function slugish(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

/** Text compared as the user saw it: forms send line breaks as CRLF, and trailing whitespace doesn't count. */
function sameText(a: string, b: string): boolean {
  const n = (s: string) => s.replace(/\r\n?/g, "\n").trimEnd();
  return n(a) === n(b);
}
