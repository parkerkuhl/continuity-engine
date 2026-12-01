/**
 * Prose check (SPEC "Prose check", drift reduction round 3): counts default-voice tells, the campaign's avoid-list
 * phrases, wording copied from the voice sample or a favorite, repeated paragraph openings and dashes in one scene's
 * narration. The server never stores the prose, only these counts (`scenes.voice_stats`).
 */
import type { VoiceStats } from "../enums";
import { sharedPhrases } from "./checks";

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
export function measureProse(prose: string, opts: { tells: readonly string[]; avoid: readonly string[]; examples: readonly string[] }): VoiceStats {
  const words = wordsOf(prose).length;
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
  };
}

/** Anything in the stats worth telling the GM about: a tell, an avoid-list phrase, copied wording or repeated openings. */
export const hasHits = (v: VoiceStats) => total(v.tells) + total(v.avoid) + v.copied.length + v.repeatedOpenings > 0;

/** Phrase hits as `"the weight of" ×2`, most first. */
export function hitList(r: Record<string, number>): string[] {
  return Object.entries(r)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([p, n]) => `"${p}"${n > 1 ? ` ×${n}` : ""}`);
}
