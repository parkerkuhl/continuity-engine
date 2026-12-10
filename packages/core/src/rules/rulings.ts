/**
 * Rulings as the GM sees them (SPEC "Rulings"): one short rule per ruling, retired ones hidden, rules that keep
 * slipping lifted to the top. The user's own words stay in `text`; `rule` (or the "[Applied as: ...]" part of
 * older rulings) is what the GM is shown.
 */
import type { ProsePattern } from "../enums";
import type { Ruling, VoiceAnchor } from "../storage/types";
import type { ScenePace } from "./prose";

/** Rule text the GM sees: `rule`, else the applied part of "user words [Applied as: ...]", else the user's words. */
export function rulingText(r: Pick<Ruling, "rule" | "text">): string {
  if (r.rule?.trim()) return r.rule.trim();
  const t = r.text.trim();
  const m = t.match(/\[([^[\]]{20,})\]\s*$/);
  if (!m) return t;
  const inner = m[1]!.trim();
  const applied = inner.match(/Applied as:\s*([\s\S]+)$/i);
  if (applied) return applied[1]!.trim();
  const approved = inner.match(/^Approved[^:]{0,80}:\s*([\s\S]+)$/i);
  if (approved) return approved[1]!.trim();
  return inner;
}

/** The short id the GM uses to point at a ruling (record_ruling `replaces`, edit_ruling, log_scene `slips`). */
export const shortId = (id: string) => id.slice(0, 8);

/** Characters of rule text at most (record_ruling `rule`, edit_ruling, the web form). */
export const RULE_CHARS = 400;

/** Which prose patterns a rule's or habit's wording points at, so the prose check can count them. */
const PATTERN_WORDS: [ProsePattern, RegExp][] = [
  ["not_x_but_y", /not x(,)? but y|not-x-but-y|it wasn't x|isn't x|x, not y/i],
  ["simile_rider", /simile|the way you'?d|the way x|tacked-on comparison|decorative (metaphor|comparison)|comparison riders?/i],
  ["list_of_three", /triplet|lists? of three|tricolon|threes/i],
  ["one_line_paragraphs", /one-line paragraph|one line paragraph|single-line paragraph/i],
  ["same_openings", /paragraph openings?|vary (the )?openings|runs of "?(she|he|i)\b/i],
  ["question_ending", /(end|ending|ends)[^.]{0,60}(asking|asks)[^.]{0,30}question|question[^.]{0,30}(to end|ending)/i],
  ["tidy_ending", /neat (closing|ending|quiet|button|close)|tidy (ending|image|close|button)|closing stings?|one-line flourish|without a neat|end on an action|not a small tidy image/i],
];

export function impliedPatterns(text: string): ProsePattern[] {
  return PATTERN_WORDS.filter(([, re]) => re.test(text)).map(([p]) => p);
}

/** The patterns the prose check counts against a ruling: the ones it names plus the ones its wording implies. */
export function rulePatterns(r: Pick<Ruling, "rule" | "text" | "patterns">): ProsePattern[] {
  return [...new Set([...r.patterns, ...impliedPatterns(rulingText(r))])];
}

/** Words that mark an avoid-list entry as a description of a habit rather than a phrase to look for. */
const HABIT_WORDS = /\b(lists?|triplets?|constructions?|phrasing|clauses?|lyricism|conceits?|contrasts?|summar(y|ies)|stings?|flourish(es)?|beats?|endings?|openings?|epigrams?|similes?|metaphors?|voice|habits?|sentences?|paragraphs?|narrator|explanation)\b/i;

/** An avoid-list entry is a literal phrase unless it is long, punctuated like a description, or names a kind of writing. */
export function isAvoidPhrase(entry: string): boolean {
  const t = entry.trim();
  if (!t) return false;
  if (/^["'“‘][^"'“”‘’]+["'”’]$/.test(t)) return true;
  if (t.split(/\s+/).length > 6 || /[()/;:]|["“”]|'[^']+'/.test(t)) return false;
  return !HABIT_WORDS.test(t);
}

export function splitAvoid(list: string[]): { phrases: string[]; habits: string[] } {
  const phrases: string[] = [];
  const habits: string[] = [];
  for (const x of list) {
    const t = x.trim();
    if (!isAvoidPhrase(t)) habits.push(t);
    else phrases.push(/^["'“‘].*["'”’]$/.test(t) ? t.slice(1, -1) : t);
  }
  return { phrases, habits };
}

/** What the prose check measures rules by: each active voice or play ruling, and each avoid-list habit. */
export interface RuleTarget {
  /** A ruling id, or `avoid:<habit>` for an avoid-list habit. */
  key: string;
  text: string;
  watch: string[];
  patterns: ProsePattern[];
}

export function ruleTargets(rulings: Ruling[], anchor: VoiceAnchor | null): RuleTarget[] {
  const out: RuleTarget[] = rulings
    .filter((r) => r.status === "active" && r.kind === "voice")
    .map((r) => ({ key: r.id, text: rulingText(r), watch: r.watch, patterns: rulePatterns(r) }));
  for (const h of splitAvoid(anchor?.avoidList ?? []).habits) out.push({ key: `avoid:${h}`, text: h, watch: [], patterns: impliedPatterns(h) });
  return out;
}

const words = (t: string) => new Set((t.toLowerCase().match(/[a-z']{4,}/g) ?? []).filter((w) => !COMMON.has(w)));
const COMMON = new Set(["that", "this", "with", "from", "they", "them", "their", "there", "what", "when", "which", "would", "could", "should", "only", "more", "than", "into", "like", "just", "your", "each", "every", "never", "always", "applied", "keep", "gail's", "gail"]);

/** Active rulings of the same kind whose wording overlaps this text: likely restatements to merge with `replaces`. */
export function similarRulings(text: string, kind: Ruling["kind"], rulings: Ruling[], skip: Set<string> = new Set()): Ruling[] {
  const mine = words(text);
  if (mine.size < 3) return [];
  return rulings.filter((r) => {
    if (r.status !== "active" || r.kind !== kind || skip.has(r.id)) return false;
    const theirs = words(rulingText(r));
    let shared = 0;
    for (const w of mine) if (theirs.has(w)) shared++;
    return shared >= 3 && shared / Math.min(mine.size, theirs.size) >= 0.3;
  });
}

/** Checked scenes looked at for slips. */
export const SLIP_WINDOW = 6;
/** A rule slipping in at least this many of them is listed. */
export const SLIP_MIN_SCENES = 2;
/** It drops off after this many clean checked scenes in a row. */
export const CLEAN_TO_DROP = 3;

export interface SlippingRule {
  key: string;
  /** Short ruling id, or null for an avoid-list habit. */
  ref: string | null;
  text: string;
  /** Scene tags it slipped in, oldest first, such as ch-10-s3. */
  scenes: string[];
  hits: number;
}

const tag = (p: ScenePace) => `ch-${String(p.scene.chapter).padStart(2, "0")}-s${p.scene.number}`;

/**
 * Rules that keep slipping (SPEC "Repeat slips"): over the last SLIP_WINDOW checked scenes, a rule the prose check or
 * the GM's own audit (log_scene `slips`) flagged in at least SLIP_MIN_SCENES of them, unless the last CLEAN_TO_DROP
 * checked scenes were clean for it. Most scenes first.
 */
export function slippingRules(checked: ScenePace[], targets: RuleTarget[]): SlippingRule[] {
  const recent = checked.slice(-SLIP_WINDOW);
  const out: SlippingRule[] = [];
  for (const t of targets) {
    const hitIn = recent.map((p) => (p.stats.rules?.[t.key] ?? 0) + (p.stats.slips?.[t.key] ?? 0));
    const scenes = recent.filter((_, i) => hitIn[i]! > 0);
    if (scenes.length < SLIP_MIN_SCENES) continue;
    const tail = hitIn.slice(-CLEAN_TO_DROP);
    if (tail.length === CLEAN_TO_DROP && tail.every((n) => n === 0)) continue;
    out.push({ key: t.key, ref: t.key.startsWith("avoid:") ? null : shortId(t.key), text: t.text, scenes: scenes.map(tag), hits: hitIn.reduce((a, b) => a + b, 0) });
  }
  return out.sort((a, b) => b.scenes.length - a.scenes.length || b.hits - a.hits);
}

/**
 * Active rulings split the way get_context shows them: voice ones (in Before you write), the ones about a page in
 * the scene (with the facts to honor), and the general list (how we play, then canon). Rulings about pages that
 * aren't in the scene are left out.
 */
export function sortRulings(rulings: Ruling[], present: Set<string>): { voice: Ruling[]; onPages: Ruling[]; play: Ruling[]; canon: Ruling[] } {
  const live = rulings.filter((r) => r.status === "active");
  const voice = live.filter((r) => r.kind === "voice");
  const rest = live.filter((r) => r.kind !== "voice");
  return {
    voice,
    onPages: rest.filter((r) => r.entityIds.some((id) => present.has(id))),
    play: rest.filter((r) => !r.entityIds.length && r.kind === "play"),
    canon: rest.filter((r) => !r.entityIds.length && r.kind !== "play"),
  };
}
