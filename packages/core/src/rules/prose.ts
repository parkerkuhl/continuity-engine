/**
 * Prose check (SPEC "Prose check", drift reduction round 3): counts default-voice tells, the campaign's avoid-list
 * phrases, wording copied from the voice sample or a favorite, repeated paragraph openings and dashes in one scene's
 * narration. The server never stores the prose, only these counts (`scenes.voice_stats`).
 */
import type { ProsePattern, VoiceStats } from "../enums";
import { sharedPhrases } from "./checks";
import type { RuleTarget } from "./rulings";

/** One scene's prose check, as the next Before you write block and the GM health drift card show it. */
export interface ScenePace {
  scene: { id: string; chapter: number; number: number };
  stats: VoiceStats;
}

/** A run of this many words shared with the sample or a favorite counts as copied. */
export const COPY_WORDS = 6;
/** At most this many copied runs are kept per scene. */
const MAX_COPIED = 5;

const wordsOf = (t: string) => t.match(/[\p{L}\p{N}'’]+/gu) ?? [];
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const per1k = (n: number, w: number) => (w ? Math.round((n / w) * 10000) / 10 : 0);

function count(text: string, phrases: readonly string[], skip: Set<string> = new Set()): Record<string, number> {
  const lower = text.toLowerCase().replace(/[’]/g, "'");
  const out: Record<string, number> = {};
  for (const p of new Set(phrases.map((x) => x.trim().toLowerCase().replace(/[’]/g, "'")).filter(Boolean))) {
    if (skip.has(p)) continue;
    const n = (lower.match(new RegExp(`(?<![\\p{L}\\p{N}])${escape(p)}(?![\\p{L}\\p{N}])`, "gu")) ?? []).length;
    if (n) out[p] = n;
  }
  return out;
}

const total = (r: Record<string, number>) => Object.values(r).reduce((a, b) => a + b, 0);

/**
 * Measure one scene's narration. `tells` are the built-in phrases (empty when the campaign's `tells` setting is
 * off), `avoid` the anchor's avoid list (a phrase on both lists counts once, as avoid), `examples` the voice sample
 * and the favorite passages.
 */
export function measureProse(prose: string, opts: { tells: readonly string[]; avoid: readonly string[]; examples: readonly string[]; targets?: readonly RuleTarget[] }): VoiceStats {
  const words = wordsOf(prose).length;
  const patterns = findPatterns(prose);
  const rules: Record<string, number> = {};
  for (const t of opts.targets ?? []) {
    const n = total(count(prose, t.watch)) + t.patterns.reduce((a, p) => a + (patterns[p] ?? 0), 0);
    if (n) rules[t.key] = n;
  }
  const avoid = count(prose, opts.avoid);
  const tells = count(prose, opts.tells, new Set(Object.keys(avoid).concat(opts.avoid.map((a) => a.trim().toLowerCase()))));
  const paras = prose
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter((p) => p && p !== "---");
  const firsts = paras.map((p) => wordsOf(p)[0]?.toLowerCase()).filter(Boolean);
  return {
    words,
    tells,
    avoid,
    copied: [...new Set(sharedPhrases(prose, [...opts.examples], COPY_WORDS))].slice(0, MAX_COPIED),
    repeatedOpenings: firsts.filter((x, i) => i > 0 && x === firsts[i - 1]).length,
    dashesPer1k: per1k((prose.match(/—|–| -- /g) ?? []).length, words),
    tellsPer1k: per1k(total(tells) + total(avoid), words),
    ...(Object.keys(patterns).length && { patterns }),
    ...(Object.keys(rules).length && { rules }),
  };
}

/** How each prose pattern reads in the prose check. */
export const PATTERN_LABELS: Record<ProsePattern, string> = {
  not_x_but_y: '"not X but Y" contrasts',
  simile_rider: '"the way you\'d..." comparisons tacked onto an action',
  list_of_three: "lists of three",
  one_line_paragraphs: "extra one-line paragraphs",
  same_openings: "runs of three or more paragraphs opening with the same word",
  question_ending: "the scene ends on a character asking a question",
  tidy_ending: "the scene ends on a short tidy line",
};

/** The words of each list of three: "a, b and c", "a or b or c". */
export const listsOfThree = (text: string): string[] =>
  [/\b[\w'-]+(?: [\w'-]+)?, [\w'-]+(?: [\w'-]+)?,? (?:and|or) [\w'-]+(?: [\w'-]+)?[.!?;]/g, /\b[\w'-]+ or (?:[\w'-]+ ){0,2}[\w'-]+ or [\w'-]+/g].flatMap((re) => text.match(re) ?? []);

/** Narration paragraphs, without OOC lines, (Continue) markers or scene breaks. */
function paragraphs(prose: string): string[] {
  return prose
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter((p) => p && p !== "---" && !/^\**\(?\s*(continue|ooc)\b/i.test(p.replace(/^[*_]+/, "")));
}

const isDialogue = (p: string) => /["“”]/.test(p);

/**
 * Prose patterns (SPEC "Prose check"), counted from the narration only: "not X but Y" contrasts, "the way you'd"
 * riders, lists of three short items, one-line paragraphs past the first, runs of three or more paragraphs opening
 * with the same word, and how the scene ends (on a question in dialogue, or on a short line of narration).
 */
export function findPatterns(prose: string): Partial<Record<ProsePattern, number>> {
  const text = prose.replace(/[’]/g, "'");
  const out: Partial<Record<ProsePattern, number>> = {};
  const put = (p: ProsePattern, n: number) => {
    if (n > 0) out[p] = n;
  };
  const m = (re: RegExp) => (text.match(re) ?? []).length;
  put(
    "not_x_but_y",
    m(/\b(?:not|never|wasn't|isn't|weren't|aren't|didn't|doesn't|don't)\b[^.!?;\n]{1,60}?[,;—–]\s*(?:but|just)\b/gi) +
      m(/\b(?:it|that|this|he|she|they)\s+(?:wasn't|isn't|weren't|aren't)\b[^.!?\n]{1,60}[.;—–]\s*(?:it|that|this|he|she|they)\s+(?:was|is|were|are)\b/gi),
  );
  put("simile_rider", m(/\bthe way (?:you'd|you would|you do|a|an|someone|somebody|people|men|women|one does|a man|a woman)\b/gi) + m(/\blike (?:someone|somebody|a man|a woman) who\b/gi));
  put(
    "list_of_three",
    listsOfThree(text).length,
  );
  const paras = paragraphs(text);
  const short = paras.filter((p) => !isDialogue(p) && wordsOf(p).length <= 8).length;
  put("one_line_paragraphs", Math.max(0, short - 1));
  const firsts = paras.map((p) => wordsOf(p)[0]?.toLowerCase() ?? "");
  let runs = 0;
  for (let i = 0, run = 1; i < firsts.length; i++) {
    run = i > 0 && firsts[i] && firsts[i] === firsts[i - 1] ? run + 1 : 1;
    if (run === 3) runs++;
  }
  put("same_openings", runs);
  const last = paras[paras.length - 1];
  if (last && wordsOf(text).length >= 80) {
    if (/\?\s*["”]\s*\W*$/.test(last)) put("question_ending", 1);
    else if (!isDialogue(last) && wordsOf(last).length <= 12) put("tidy_ending", 1);
  }
  return out;
}

/** Anything in the stats worth telling the GM about: a tell, an avoid-list phrase, copied wording or repeated openings. */
export const hasHits = (v: VoiceStats) => total(v.tells) + total(v.avoid) + v.copied.length + v.repeatedOpenings + total(v.patterns ?? {}) > 0;

/** Phrase hits as `"the weight of" ×2`, most first. */
export function hitList(r: Record<string, number>): string[] {
  return Object.entries(r)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([p, n]) => `"${p}"${n > 1 ? ` ×${n}` : ""}`);
}
