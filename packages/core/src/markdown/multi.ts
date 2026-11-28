/**
 * Helpers for the multi-section Markdown files of an export (campaign files, the timeline): each `##` heading
 * carries its fields as a YAML flow map in a comment, `## Find the heir  <!-- {state: open} -->`, and a body
 * line starting `## ` is written `\## ` so it can't split the file.
 */
import { Document, isMap, isSeq, parse, visit } from "yaml";
import { z } from "zod";
import { PageFormatError, splitFrontMatter } from "./entity-page";
import { splitSections } from "./sections";


const FENCE = /^\s{0,3}(```|~~~)/;

/** `## ` at the start of a body line (outside code fences) would start a new section: add a backslash. */
export function escapeBody(md: string): string {
  return mapOutsideFences(md, (line) => (/^\\*## /.test(line) ? `\\${line}` : line));
}
export function unescapeBody(md: string): string {
  return mapOutsideFences(md, (line) => (/^\\+## /.test(line) ? line.slice(1) : line));
}
function mapOutsideFences(md: string, f: (line: string) => string): string {
  let inFence = false;
  return md
    .split("\n")
    .map((line) => {
      if (FENCE.test(line)) inFence = !inFence;
      return inFence || FENCE.test(line) ? line : f(line);
    })
    .join("\n");
}

function flowYaml(data: Record<string, unknown>): string {
  const doc = new Document(data);
  visit(doc, {
    Map: (_k, n) => void (isMap(n) && (n.flow = true)),
    Seq: (_k, n) => void (isSeq(n) && (n.flow = true)),
  });
  return doc.toString({ flowCollectionPadding: false, lineWidth: 0 }).trim();
}

export function heading(title: string, attrs: Record<string, unknown>): string {
  const kept = Object.fromEntries(Object.entries(attrs).filter(([, v]) => v !== undefined && v !== null && !(Array.isArray(v) && v.length === 0)));
  return Object.keys(kept).length ? `## ${title}  <!-- ${flowYaml(kept)} -->` : `## ${title}`;
}

const HEADING = /^(.*?)\s*(?:<!--([\s\S]*?)-->)?\s*$/;

export function parseHeading(line: string, file: string): { title: string; attrs: unknown } {
  const [, title = "", raw] = HEADING.exec(line)!;
  if (!raw?.trim()) return { title, attrs: {} };
  try {
    return { title, attrs: parse(raw) ?? {} };
  } catch {
    throw new PageFormatError(file, `heading "${title}": its fields aren't readable YAML`);
  }
}

/** Front matter is optional in the campaign's multi-section files. */
export function splitOptionalFrontMatter(md: string, file: string): { data: unknown; body: string } {
  return md.startsWith("---\n") || md.startsWith("---\r\n") ? splitFrontMatter(md, file) : { data: {}, body: md.replace(/\r\n/g, "\n") };
}

export function check<T>(schema: z.ZodType<T>, data: unknown, file: string, what = "front matter"): T {
  const r = schema.safeParse(data);
  if (!r.success) throw new PageFormatError(file, `${what}: ${r.error.issues.map((i) => `${i.path.join(".") || "value"}: ${i.message}`).join("; ")}`);
  return r.data;
}

export function sections(body: string, file: string) {
  const { preamble, sections: raw } = splitSections(body);
  if (preamble) throw new PageFormatError(file, "text before the first ## heading");
  return raw.map((r) => ({ ...parseHeading(r.headingLine, file), body: unescapeBody(r.body) }));
}

