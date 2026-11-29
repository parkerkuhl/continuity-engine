/**
 * Gap list Phase 6 (SPEC "Phase 0" path B): other tools' exports are converted into our world Markdown bundle,
 * which then runs through the normal world import checks. Every converted page is `source: canon` and
 * `status: proposed`, so nothing reaches the wiki as approved canon until the user approves it in the review queue.
 */
import { slugify } from "../slug";
import type { EntityType } from "../enums";
import { renderFrontMatter, renderSectionList } from "../markdown/entity-page";
import type { Files } from "../markdown/world";

export interface ForeignSection {
  heading: string;
  bodyMd: string;
  secret?: boolean;
}

/** One page as another tool holds it, already turned into Markdown. */
export interface ForeignPage {
  title: string;
  type: EntityType;
  aliases?: string[];
  /** Markdown body; split into a summary and `##` sections unless `sections` is given. */
  body?: string;
  summary?: string;
  sections?: ForeignSection[];
  /** The title of the page this one sits inside. */
  parent?: string;
  /** The whole page is private in the source tool. */
  secret?: boolean;
}

export interface Converted {
  files: Files;
  /** What the converter left out or changed, for the user to read before importing. */
  notes: string[];
  pages: number;
}

const MAX_SUMMARY = 600;

/** Turn a Markdown body into a summary (its first paragraph) and sections at its shallowest heading level. */
export function splitBody(title: string, body: string): { summary: string; sections: ForeignSection[] } {
  const lines = body.replace(/\r\n/g, "\n").split("\n");
  // A first heading that only repeats the title is dropped.
  const firstText = lines.findIndex((l) => l.trim());
  if (firstText >= 0 && /^#\s+/.test(lines[firstText]!) && slugify(lines[firstText]!.replace(/^#\s+/, "")) === slugify(title)) lines.splice(firstText, 1);
  let fence = false;
  const levels: number[] = [];
  for (const l of lines) {
    if (/^\s*(```|~~~)/.test(l)) fence = !fence;
    const m = !fence && /^(#{1,6})\s+\S/.exec(l);
    if (m) levels.push(m[1]!.length);
  }
  const top = levels.length ? Math.min(...levels) : 0;
  const preamble: string[] = [];
  const sections: { heading: string; lines: string[] }[] = [];
  fence = false;
  for (const l of lines) {
    if (/^\s*(```|~~~)/.test(l)) fence = !fence;
    const m = !fence && /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(l);
    if (m && m[1]!.length === top) {
      sections.push({ heading: m[2]!.trim() || "Notes", lines: [] });
      continue;
    }
    // Deeper headings move down so a section body never holds a level-2 heading.
    const line = m ? `${"#".repeat(Math.min(6, Math.max(3, m[1]!.length - top + 2)))} ${m[2]}` : l;
    (sections.length ? sections[sections.length - 1]!.lines : preamble).push(line);
  }
  const pre = preamble.join("\n").trim();
  const paras = pre.split(/\n\s*\n/);
  let summary = paras[0]?.trim() ?? "";
  let rest = paras.slice(1).join("\n\n").trim();
  if (summary.length > MAX_SUMMARY || /^(#|[-*+]\s|\d+\.\s|>|\||```)/.test(summary)) {
    rest = pre;
    summary = "";
  }
  const out: ForeignSection[] = [];
  if (rest) out.push({ heading: "Overview", bodyMd: rest });
  for (const s of sections) {
    const bodyMd = s.lines.join("\n").trim();
    if (!bodyMd) continue;
    if (!summary && /^summary$/i.test(s.heading) && bodyMd.length <= MAX_SUMMARY) summary = bodyMd;
    else out.push({ heading: s.heading, bodyMd });
  }
  return { summary, sections: out };
}

/** Escape a body line that would still read as a level-2 heading (outside code fences). */
function noLevel2(md: string): string {
  let fence = false;
  return md
    .split("\n")
    .map((l) => {
      if (/^\s*(```|~~~)/.test(l)) fence = !fence;
      return !fence && /^##\s/.test(l) ? `#${l}` : l;
    })
    .join("\n");
}

/** Build a world bundle (`worlds/<slug>/...`) from converted pages. */
export function bundleWorld(world: { name: string; pitch?: string }, pages: ForeignPage[], notes: string[] = []): Converted {
  const files: Files = new Map();
  const worldSlug = slugify(world.name) || "imported-world";
  const root = `worlds/${worldSlug}`;
  const used = new Set<string>();
  const slugOf = new Map<string, string>();
  const keyed = pages.map((p, i) => {
    let base = slugify(p.title) || `page-${i + 1}`;
    if (base === "glossary" && p.type !== "concept") base = `${base}-${p.type}`;
    let slug = base;
    for (let n = 2; used.has(slug); n++) slug = `${base}-${n}`;
    if (slug !== base) notes.push(`Two pages are named "${p.title}"; the second is ${slug}.`);
    used.add(slug);
    if (!slugOf.has(p.title.toLowerCase())) slugOf.set(p.title.toLowerCase(), slug);
    return { p, slug };
  });
  for (const { p, slug } of keyed) {
    const split = p.sections ? { summary: p.summary ?? "", sections: p.sections } : splitBody(p.title, p.body ?? "");
    const summary = (p.summary ?? split.summary).trim();
    const keys = new Set<string>();
    const sections = split.sections
      .filter((s) => s.bodyMd.trim())
      .map((s) => {
        let heading = s.heading.trim() || "Notes";
        if (slugify(heading) === "summary") heading = "Summary notes";
        let key = slugify(heading) || "notes";
        for (let n = 2; keys.has(key); n++) key = `${slugify(heading) || "notes"}-${n}`;
        keys.add(key);
        return { heading, key, visibility: (s.secret || p.secret ? "secret" : "public") as "secret" | "public", bodyMd: noLevel2(s.bodyMd.trim()) };
      });
    const parent = p.parent ? slugOf.get(p.parent.toLowerCase()) : undefined;
    if (p.parent && !parent) notes.push(`${p.title}: its parent "${p.parent}" isn't in the export, so it starts at the top level.`);
    const aliases = [...new Set((p.aliases ?? []).map((a) => a.trim()).filter((a) => a && a.toLowerCase() !== p.title.toLowerCase()))];
    const fm = renderFrontMatter({ id: slug, type: p.type, name: p.title.trim(), aliases, source: "canon", status: "proposed", ...(parent && parent !== slug ? { parent } : {}) });
    const folder = p.type === "concept" && (slug === "glossary" || slug === "timeline") ? "" : `${FOLDER[p.type]}/`;
    files.set(`${root}/${folder}${slug}.md`, `${fm}${renderSectionList(noLevel2(summary), sections)}\n`);
  }
  const guide = renderFrontMatter({ world: worldSlug, name: world.name, pitch: world.pitch ?? "", depth: "full", default_approval_mode: "review" });
  files.set(`${root}/00-load-guide.md`, `${guide}# Load guide: ${world.name}\n\nConverted from another tool. Every page waits for approval in the review queue.\n`);
  return { files, notes, pages: pages.length };
}

const FOLDER: Record<EntityType, string> = {
  character: "characters",
  place: "places",
  faction: "factions",
  item: "items",
  concept: "setting",
  rule: "setting",
  event: "events",
};

const TYPE_WORDS: [EntityType, RegExp][] = [
  ["character", /(character|person|people|npc|\bpcs?\b|player|figure|deity|deities|\bgods?\b|hero|villain)/],
  ["faction", /(faction|organi[sz]ation|\borgs?\b|guild|\bhouses?\b|famil|clan|\border\b|military|religion|church|cult|government|compan)/],
  ["place", /(place|location|settlement|city|cities|town|village|region|countr|landmark|building|geograph|planet|realm|dungeon)/],
  ["item", /(item|object|artifact|artefact|weapon|equipment|vehicle|treasure|relic)/],
  ["event", /(event|history|battle|session|journal)/],
  ["rule", /(\brules?\b|mechanic|\blaws?\b|spell|abilit)/],
  ["concept", /(concept|lore|setting|culture|language|species|\brace|ethnicit|tradition|technology|magic|myth|glossary|condition|document)/],
];

/**
 * Guess a page type from words another tool attaches to a page (a template name, tags, a folder). The first type
 * in TYPE_WORDS order that any word names wins, so "notable persons" beats "age of war". Null when none does.
 */
export function typeFromWords(...words: (string | undefined | null)[]): EntityType | null {
  const ws = words.map((w) => (w ?? "").toLowerCase()).filter(Boolean);
  for (const [type, re] of TYPE_WORDS) if (ws.some((w) => re.test(w))) return type;
  return null;
}

/** "Lignite (Woodstone)" also goes by "Woodstone" and "Lignite". */
export function parentheticalAliases(title: string): string[] {
  const m = /^(.+?)\s*\(([^()]+)\)\s*$/.exec(title);
  return m ? [m[2]!.trim(), m[1]!.trim()] : [];
}
