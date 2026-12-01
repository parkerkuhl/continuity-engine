/**
 * Re-anchoring (SPEC "Re-anchoring"): the "Before you write" block that ends every scene's tool reply, so the voice
 * and the facts to honor sit where the model attends most, instead of in the middle of a long reply.
 */
import type { CampaignSettings } from "../enums";
import type { Entity, Update, VoiceAnchor } from "../storage/types";
import type { EntityContext } from "./precedence";
import tells from "./tells.json";

/** Built-in default-voice tells: literal phrases (counted by the drift measure) and habits (described only). */
export const DEFAULT_TELLS: { phrases: readonly string[]; habits: readonly string[] } = tells;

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
  voiceRulings: string[];
  /** The anchor's avoid list, then the built-in tell phrases unless the campaign's `tells` setting is off. */
  avoid: string[];
  /** Built-in habits to avoid (empty when `tells` is off). */
  habits: string[];
}

export interface BeforeYouWrite {
  voice: VoiceReminder | null;
  voiceCards: VoiceCard[];
  facts: FactToHonor[];
}

const ref = (e: Entity): FactToHonor["entity"] => ({ id: e.id, slug: e.slug, name: e.name });

/** First sentence-ish of a body, cut to FACT_CHARS at a word boundary. */
export function clip(text: string, max = FACT_CHARS): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat.length <= max) return flat;
  const cut = flat.slice(0, max);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), max * 0.6)).replace(/[\s,;:.-]+$/, "")}…`;
}

export function voiceReminder(anchor: VoiceAnchor | null, settings: CampaignSettings | null | undefined): VoiceReminder | null {
  if (!anchor) return null;
  const builtIn = settings?.tells === "off" ? [] : DEFAULT_TELLS.phrases;
  const seen = new Set<string>();
  const avoid: string[] = [];
  for (const p of [...anchor.avoidList, ...builtIn]) {
    const k = p.trim().toLowerCase();
    if (!k || seen.has(k)) continue;
    seen.add(k);
    avoid.push(p.trim());
  }
  return {
    sample: anchor.sampleVerbatim,
    interiorLevel: anchor.interiorLevel,
    voiceRulings: anchor.voiceRulings,
    avoid,
    habits: settings?.tells === "off" ? [] : [...DEFAULT_TELLS.habits],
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
