// Drift measure (drift reduction round 1): counts default-voice tells and a few style numbers in GM narration, with no
// model and no API key, so a real chat can be measured before and after a change.
//
//   node eval/drift/measure.mjs <narration.md> [--sample sample.txt] [--avoid "phrase; phrase"] [--json]
//
// Paste only the GM's replies into the file. Put a line with just `---` between replies to also see the first third
// of the chat against the last third: drift shows as the tell rate rising and sentence length drifting from the
// sample's. The tell phrases are the built-in list in packages/core/src/rules/tells.json.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
export const TELLS = JSON.parse(readFileSync(join(here, "../../packages/core/src/rules/tells.json"), "utf8"));

const words = (t) => t.match(/[\p{L}\p{N}'’]+/gu) ?? [];
const sentences = (t) =>
  t
    .replace(/\n+/g, " ")
    .split(/(?<=[.!?…])["”’)]*\s+/)
    .map((s) => s.trim())
    .filter((s) => words(s).length > 0);
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const per1k = (n, w) => (w ? Math.round((n / w) * 10000) / 10 : 0);

/** Style numbers for one stretch of narration. `avoid` adds the campaign's own phrases to the built-in tells. */
export function measure(text, { avoid = [] } = {}) {
  const w = words(text).length;
  const hits = {};
  for (const phrase of [...new Set([...TELLS.phrases, ...avoid].map((p) => p.trim().toLowerCase()).filter(Boolean))]) {
    const n = (text.toLowerCase().match(new RegExp(`(?<![\\p{L}])${escape(phrase)}(?![\\p{L}])`, "gu")) ?? []).length;
    if (n) hits[phrase] = n;
  }
  const tellCount = Object.values(hits).reduce((a, b) => a + b, 0);
  const lens = sentences(text).map((s) => words(s).length);
  const mean = lens.length ? lens.reduce((a, b) => a + b, 0) / lens.length : 0;
  const sd = lens.length ? Math.sqrt(lens.reduce((a, b) => a + (b - mean) ** 2, 0) / lens.length) : 0;
  const paras = text.split(/\n\s*\n/).map((p) => p.trim()).filter((p) => p && p !== "---");
  const firstWords = paras.map((p) => words(p)[0]?.toLowerCase()).filter(Boolean);
  const repeatedOpenings = firstWords.filter((x, i) => i > 0 && x === firstWords[i - 1]).length;
  return {
    words: w,
    tells: tellCount,
    tellsPer1k: per1k(tellCount, w),
    hits,
    dashesPer1k: per1k((text.match(/—|–| -- /g) ?? []).length, w),
    sentenceMean: Math.round(mean * 10) / 10,
    sentenceSd: Math.round(sd * 10) / 10,
    oneLineParagraphs: paras.length ? Math.round((paras.filter((p) => sentences(p).length === 1).length / paras.length) * 100) : 0,
    repeatedOpenings,
  };
}

/** The first and last third of a chat whose replies are separated by `---` lines (null with fewer than 3 replies). */
export function thirds(text, opts) {
  const replies = text.split(/^\s*---\s*$/m).map((r) => r.trim()).filter(Boolean);
  if (replies.length < 3) return null;
  const k = Math.max(1, Math.floor(replies.length / 3));
  return { replies: replies.length, first: measure(replies.slice(0, k).join("\n\n"), opts), last: measure(replies.slice(-k).join("\n\n"), opts) };
}

function row(label, m) {
  return `| ${label} | ${m.words} | ${m.tells} (${m.tellsPer1k}) | ${m.dashesPer1k} | ${m.sentenceMean} ± ${m.sentenceSd} | ${m.oneLineParagraphs}% | ${m.repeatedOpenings} |`;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const opt = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
  const file = args.find((a, i) => !a.startsWith("--") && !["--sample", "--avoid"].includes(args[i - 1]));
  if (!file) {
    console.error("usage: node eval/drift/measure.mjs <narration.md> [--sample sample.txt] [--avoid \"a; b\"] [--json]");
    process.exit(2);
  }
  const opts = { avoid: (opt("--avoid") ?? "").split(";").filter((s) => s.trim()) };
  const text = readFileSync(file, "utf8");
  const result = { all: measure(text, opts), thirds: thirds(text, opts), sample: opt("--sample") ? measure(readFileSync(opt("--sample"), "utf8"), opts) : null };
  if (args.includes("--json")) console.log(JSON.stringify(result, null, 2));
  else {
    const lines = ["| Stretch | Words | Tells (per 1,000 words) | Dashes per 1,000 words | Sentence length (words) | One-sentence paragraphs | Repeated paragraph openings |", "| --- | --- | --- | --- | --- | --- | --- |"];
    if (result.sample) lines.push(row("Voice sample", result.sample));
    lines.push(row("Whole file", result.all));
    if (result.thirds) lines.push(row(`First third (of ${result.thirds.replies} replies)`, result.thirds.first), row("Last third", result.thirds.last));
    const top = Object.entries(result.all.hits).sort((a, b) => b[1] - a[1]);
    lines.push("", top.length ? `Tells found: ${top.map(([p, n]) => `"${p}" ×${n}`).join(", ")}` : "No tells found.");
    console.log(lines.join("\n"));
  }
}
