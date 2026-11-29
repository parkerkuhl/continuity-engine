/**
 * Glossary (SPEC "Web app screens", `get_context`): terms come from the world's Glossary page (a concept page
 * with slug `glossary`, exported as `glossary.md`). No table of its own: each section is a category (Oaths,
 * Forms of address), and inside it a term is either a `###` heading with its definition below, or a list item
 * `- **Term**: definition` (italics, or a plain short term before a colon, work too).
 */
import type { Section } from "../storage/types";

export interface GlossaryTerm {
  term: string;
  definition: string;
  /** The section the term sits in. */
  category: string;
  sectionId: string;
  /** From a secret section. */
  secret: boolean;
}

export const GLOSSARY_SLUG = "glossary";

type SectionLike = Pick<Section, "id" | "heading" | "bodyMd" | "visibility">;

const LIST_TERM = /^\s*[-*+]\s+(?:\*\*(.+?)\*\*|__(.+?)__|\*(.+?)\*|_(.+?)_)\s*(?::|—|–|-)\s*(.*)$/;
const PLAIN_TERM = /^\s*[-*+]\s+([^:*_`[\]]{1,40}?)\s*:\s+(.+)$/;
const HEADING = /^(#{3,6})\s+(.+?)\s*#*\s*$/;

/** Every term in these sections, in page order. */
export function glossaryTerms(sections: SectionLike[]): GlossaryTerm[] {
  const out: GlossaryTerm[] = [];
  for (const s of sections) {
    const base = { category: s.heading, sectionId: s.id, secret: s.visibility === "secret" };
    let sub: string | null = null;
    let fence = false;
    let open: { term: string; lines: string[]; level: number; list: boolean } | null = null;
    const close = () => {
      if (open) {
        const definition = open.lines.join("\n").trim();
        if (open.term && definition) out.push({ ...base, category: sub ? `${s.heading} › ${sub}` : s.heading, term: open.term, definition });
      }
      open = null;
    };
    for (const line of s.bodyMd.split("\n")) {
      if (/^\s*(```|~~~)/.test(line)) fence = !fence;
      if (fence) {
        if (open) open.lines.push(line);
        continue;
      }
      const h = HEADING.exec(line);
      if (h) {
        close();
        sub = null;
        open = { term: clean(h[2]!), lines: [], level: h[1]!.length, list: false };
        continue;
      }
      const l = LIST_TERM.exec(line) ?? PLAIN_TERM.exec(line);
      const emptyHeading = open && !open.list && !open.lines.join("").trim();
      if (l && (!open || open.list || emptyHeading)) {
        // A `###` heading with list terms right under it is a subcategory, not a term.
        if (open && emptyHeading) {
          sub = open.term;
          open = null;
        }
        close();
        const [term, def] = l.length > 4 ? [l[1] ?? l[2] ?? l[3] ?? l[4], l[5]] : [l[1], l[2]];
        open = { term: clean(term!), lines: [def ?? ""], level: 99, list: true };
        continue;
      }
      if (open?.list && line.trim() && !/^\s/.test(line)) close();
      if (open) open.lines.push(open.list ? line.trim() : line);
    }
    close();
  }
  return out;
}

const clean = (t: string) => t.replace(/[*_`]/g, "").trim();

const words = (text: string) => text.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "");

/** The terms whose name appears as whole words in any of these texts (case-insensitive). */
export function termsNamedIn(terms: GlossaryTerm[], texts: string[]): GlossaryTerm[] {
  const hay = words(texts.join("\n"));
  return terms.filter((t) => {
    const needle = words(t.term).trim();
    if (needle.length < 2) return false;
    const re = new RegExp(`(?<![\\p{L}\\p{N}])${needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`, "u");
    return re.test(hay);
  });
}

/** A to Z by term, ignoring a leading "the" or "a". */
export function sortTerms(terms: GlossaryTerm[]): GlossaryTerm[] {
  const key = (t: string) => t.toLowerCase().replace(/^(the|an?)\s+/, "");
  return [...terms].sort((a, b) => key(a.term).localeCompare(key(b.term)));
}
