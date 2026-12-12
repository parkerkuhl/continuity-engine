/**
 * Re-anchoring (SPEC "Re-anchoring"): the "Before you write" block that ends every scene's tool reply, so the voice
 * and the facts to honor sit where the model attends most, instead of in the middle of a long reply.
 */
import type { CampaignSettings } from "../enums";
import type { Entity, Ruling, Update, VoiceAnchor, VoicePassage } from "../storage/types";
import type { EntityContext } from "./precedence";
import type { ScenePace } from "./prose";
import { rulingText, shortId, splitAvoid, type SlippingRule } from "./rulings";
import tells from "./tells.json";

/** Built-in default-voice tells: literal phrases (counted by the drift measure) and habits (described only). */
export const DEFAULT_TELLS: { phrases: readonly string[]; habits: readonly string[] } = tells;

/** A favorite passage is at most this many words (SPEC "Favorite passages"). */
export const PASSAGE_WORDS = 150;
/** Favorite passages per scene: pinned ones first (up to MAX_PINNED_SHOWN), then rotation fills up to this many. */
export const PASSAGES_PER_SCENE = 2;
export const MAX_PINNED_SHOWN = 3;

/** At most this many facts to honor per scene. */
export const FACTS_TO_HONOR = 8;
/** A fact to honor longer than this is cut at a word boundary. */
const FACT_CHARS = 160;

export interface FactToHonor {
  entity: Pick<Entity, "id" | "slug" | "name">;
  text: string;
  /** The PC doesn't know it: GM ONLY. */
  secret: boolean;
}

export interface VoiceCard {
  entity: Pick<Entity, "id" | "slug" | "name">;
  body: string;
}

/** The voice lines that close every scene reply (get_context, and log_scene without `next`). */
export interface VoiceReminder {
  sample: string;
  interiorLevel: string;
  /** Active voice rulings as rules (retired and replaced ones left out), oldest first. */
  voiceRulings: RuleLine[];
  /** The anchor's avoid-list phrases, then the built-in tell phrases unless the campaign's `tells` setting is off. */
  avoid: string[];
  /** The anchor's avoid-list habits (entries that describe a habit), then the built-in habits unless `tells` is off. */
  habits: string[];
}

/** A ruling as the GM sees it: its short id (null for an old anchor-only voice ruling) and the rule. */
export interface RuleLine {
  ref: string | null;
  text: string;
}

export const ruleLine = (r: Ruling): RuleLine => ({ ref: shortId(r.id), text: rulingText(r) });

/** A favorite passage as the closing block shows it. */
export interface PassageExample {
  id: string;
  body: string;
  pinned: boolean;
}

export interface BeforeYouWrite {
  voice: VoiceReminder | null;
  /** Two or three favorite passages: pinned first, then a rotation by logged scene count. */
  passages: PassageExample[];
  /** The last logged scene's prose check, so the GM varies what it overused (SPEC "Prose check"). */
  lastProse: ScenePace | null;
  voiceCards: VoiceCard[];
  facts: FactToHonor[];
  /** Rules that keep slipping in recent scenes (SPEC "Repeat slips"), first in the block. */
  slipping: SlippingRule[];
  /** Active canon rulings about a page in this scene, shown with the facts to honor. */
  canon: { entity: FactToHonor["entity"][]; rule: RuleLine }[];
}

const ref = (e: Entity): FactToHonor["entity"] => ({ id: e.id, slug: e.slug, name: e.name });

/** First sentence-ish of a body, cut to FACT_CHARS at a word boundary. */
export function clip(text: string, max = FACT_CHARS): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat.length <= max) return flat;
  const cut = flat.slice(0, max);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), max * 0.6)).replace(/[\s,;:.-]+$/, "")}…`;
}

export function voiceReminder(anchor: VoiceAnchor | null, settings: CampaignSettings | null | undefined, rulings: Ruling[] = []): VoiceReminder | null {
  if (!anchor) return null;
  const builtIn = settings?.tells === "off" ? [] : DEFAULT_TELLS.phrases;
  const own = splitAvoid(anchor.avoidList);
  const seen = new Set<string>();
  const avoid: string[] = [];
  for (const p of [...own.phrases, ...builtIn]) {
    const k = p.trim().toLowerCase();
    if (!k || seen.has(k)) continue;
    seen.add(k);
    avoid.push(p.trim());
  }
  // Voice rulings come from the rulings table, so a retired or replaced one drops out. An anchor entry with no
  // ruling row behind it (written before rulings had kinds) is still shown.
  const voice = rulings.filter((r) => r.kind === "voice");
  const stored = new Set(rulings.map((r) => r.text.trim()));
  const legacy = anchor.voiceRulings.filter((t) => !stored.has(t.trim())).map((text) => ({ ref: null, text }));
  return {
    sample: anchor.sampleVerbatim,
    interiorLevel: anchor.interiorLevel,
    voiceRulings: [...legacy, ...voice.filter((r) => r.status === "active").map(ruleLine)],
    avoid,
    habits: [...own.habits, ...(settings?.tells === "off" ? [] : DEFAULT_TELLS.habits)],
  };
}

/**
 * Facts to honor this scene, from stored data only. Per page (the PC first, then the others present, then the place,
 * the order `entities` should come in): the newest live status-change or death update, the newest other major
 * update, then a status quick fact other than alive or an item's holder. At most FACTS_TO_HONOR, open ones first
 * within each page; one the PC doesn't know is marked secret.
 */
export function factsToHonor(entities: EntityContext[]): FactToHonor[] {
  const out: FactToHonor[] = [];
  const used = new Set<string>();
  for (const c of entities) {
    const updates = c.items.flatMap((i) => (i.kind === "update" ? [i.update] : [])).sort((a, b) => b.seq - a.seq);
    const picks: Update[] = [];
    const state = updates.find((u) => u.type === "status-change" || u.type === "death");
    if (state) picks.push(state);
    const major = updates.find((u) => u.severity === "major" && u !== state);
    if (major) picks.push(major);
    for (const u of picks) {
      if (used.has(u.id)) continue;
      used.add(u.id);
      out.push({ entity: ref(c.entity), text: `${c.entity.name}: ${clip(u.bodyMd)}${u.status === "proposed" ? " (proposed)" : ""}`, secret: c.secretUpdateIds.has(u.id) });
    }
    for (const f of c.facts) {
      const status = f.fact.field === "status" && f.text.toLowerCase() !== "alive";
      const holder = c.entity.type === "item" && f.fact.field === "holder";
      if (status || holder) out.push({ entity: ref(c.entity), text: `${c.entity.name}: ${f.label}: ${f.text}`, secret: f.secret });
    }
  }
  return out.slice(0, FACTS_TO_HONOR);
}

/** A voice card longer than this crowds the Before you write block: about three lines plus one sample line. */
export const VOICE_CARD_CHARS = 450;

/**
 * What to tighten in a voice card (SPEC "Voice cards"): too long, or no `Humor:` line saying what kind of joke this
 * character makes (or that they don't), which keeps every character from sharing the narrator's wit.
 */
export function voiceCardIssues(body: string): string[] {
  const out: string[] = [];
  const text = body.trim();
  if (!text) return out;
  if (text.length > VOICE_CARD_CHARS) out.push(`${text.length} characters, over ${VOICE_CARD_CHARS}: cut it to about three lines plus one sample line`);
  if (!/^\s*[-*]?\s*(\*\*)?humou?r\b/im.test(text)) out.push('no "Humor:" line saying what kind of joke they make, or that they don\'t');
  return out;
}

/** The voice cards of the characters present (not the PC), from each page's public `voice` section. */
export function voiceCards(entities: EntityContext[], pcId: string | null, findVoice: (sections: { key: string; visibility?: string; bodyMd: string }[]) => { bodyMd: string } | undefined): VoiceCard[] {
  const out: VoiceCard[] = [];
  for (const c of entities) {
    if (c.entity.type !== "character" || c.entity.id === pcId) continue;
    const sections = c.items.flatMap((i) => (i.kind === "section" && !i.secret ? [i.section] : []));
    const card = findVoice(sections)?.bodyMd.trim();
    if (card) out.push({ entity: ref(c.entity), body: card });
  }
  return out;
}

export const wordCount = (text: string): number => text.split(/\s+/).filter(Boolean).length;

/**
 * The favorite passages for one scene: every pinned one (up to MAX_PINNED_SHOWN), then unpinned ones in rotation
 * until there are PASSAGES_PER_SCENE. `turn` is the number of logged scenes, so the examples change each scene.
 * Retired passages are never shown.
 */
export function pickPassages(all: VoicePassage[], turn: number): PassageExample[] {
  const live = all.filter((p) => !p.retired);
  const pinned = live.filter((p) => p.pinned).slice(0, MAX_PINNED_SHOWN);
  const rest = live.filter((p) => !p.pinned);
  const want = Math.min(Math.max(PASSAGES_PER_SCENE - pinned.length, 0), rest.length);
  const picks = [...pinned];
  if (want > 0) {
    const start = (Math.max(turn, 0) * PASSAGES_PER_SCENE) % rest.length;
    for (let i = 0; i < want; i++) picks.push(rest[(start + i) % rest.length]!);
  }
  return picks.map((p) => ({ id: p.id, body: p.bodyMd, pinned: p.pinned }));
}
