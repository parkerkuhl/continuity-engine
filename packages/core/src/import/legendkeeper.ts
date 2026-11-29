/**
 * LegendKeeper project export (the .json from the project menu's Export) → world bundle. Each resource is a page;
 * `parentId` gives the nesting. A resource's first page document is its body (rich text in an Atlassian-style
 * document tree), further page documents become sections, and map documents are left out. Mentions become
 * `[[links]]`, Secret blocks and hidden documents become secret sections, and a hidden resource is a secret page.
 * Types come from tags ("notable persons", "faction"); the rest are setting pages the user can change later.
 */
import { z } from "zod";
import type { EntityType } from "../enums";
import { bundleWorld, parentheticalAliases, splitBody, typeFromWords, type Converted, type ForeignPage, type ForeignSection } from "./convert";

type Node = { type?: string; text?: string; attrs?: Record<string, unknown>; marks?: { type: string; attrs?: Record<string, unknown> }[]; content?: Node[] };

const Doc = z.object({ name: z.string(), type: z.string(), isHidden: z.boolean().optional(), isFirst: z.boolean().optional(), pos: z.string().optional(), content: z.unknown() });
const Resource = z.object({
  id: z.string(),
  name: z.string(),
  parentId: z.string().nullish(),
  aliases: z.array(z.string()).default([]),
  tags: z.array(z.string()).default([]),
  isHidden: z.boolean().optional(),
  pos: z.string().optional(),
  documents: z.array(Doc).default([]),
});
const Export = z.object({ resources: z.array(Resource) });

/** Whether parsed JSON looks like a LegendKeeper export. */
export function isLegendKeeperExport(data: unknown): boolean {
  if (!data || typeof data !== "object" || !Array.isArray((data as { resources?: unknown }).resources)) return false;
  const first = (data as { resources: unknown[] }).resources[0];
  return !!first && typeof first === "object" && "documents" in first && "name" in first;
}

const LK_LINK = /^https?:\/\/app\.legendkeeper\.com\/.*\/([a-z0-9]{20,})\/?$/i;

class Writer {
  secrets: { title: string; md: string }[] = [];
  media = 0;
  constructor(private names: Map<string, string>) {}

  inline(nodes: Node[] | undefined): string {
    return (nodes ?? []).map((n) => this.inlineOne(n)).join("");
  }

  private inlineOne(n: Node): string {
    if (n.type === "text") {
      let t = n.text ?? "";
      const marks = n.marks ?? [];
      const link = marks.find((m) => m.type === "link");
      for (const m of marks) {
        if (!t.trim()) break;
        if (m.type === "strong") t = `**${t}**`;
        else if (m.type === "em") t = `*${t}*`;
        else if (m.type === "code") t = `\`${t}\``;
        else if (m.type === "strike") t = `~~${t}~~`;
      }
      if (link) {
        const href = String(link.attrs?.href ?? "");
        const id = LK_LINK.exec(href)?.[1];
        const target = id ? this.names.get(id) : undefined;
        if (target) return `[[${target}|${t}]]`;
        if (/^https?:/.test(href)) return `[${t}](${href})`;
      }
      return t;
    }
    if (n.type === "mention") {
      const id = String(n.attrs?.id ?? "");
      const shown = String(n.attrs?.alias || n.attrs?.text || "").replace(/^@/, "");
      const target = this.names.get(id);
      if (!target) return shown;
      return shown && shown !== target ? `[[${target}|${shown}]]` : `[[${target}]]`;
    }
    if (n.type === "hardBreak") return "  \n";
    if (n.type === "emoji") return String(n.attrs?.text ?? n.attrs?.shortName ?? "");
    if (n.type === "date") return n.attrs?.timestamp ? new Date(Number(n.attrs.timestamp)).toISOString().slice(0, 10) : "";
    if (n.type === "status" || n.type === "inlineCard") return String(n.attrs?.text ?? n.attrs?.url ?? "");
    return this.inline(n.content);
  }

  /** Block nodes to Markdown blocks (joined by blank lines). */
  blocks(nodes: Node[] | undefined, depth = 0): string {
    return (nodes ?? [])
      .map((n) => this.block(n, depth))
      .filter((b) => b.trim())
      .join("\n\n");
  }

  private block(n: Node, depth: number): string {
    const kids = n.content;
    switch (n.type) {
      case "paragraph":
        return this.inline(kids).trim();
      case "heading":
        return `${"#".repeat(Math.min(6, Math.max(1, Number(n.attrs?.level ?? 2))))} ${this.inline(kids).trim()}`;
      case "bulletList":
      case "orderedList":
      case "taskList":
        return (kids ?? [])
          .map((item, i) => {
            const mark = n.type === "orderedList" ? `${i + 1}.` : n.type === "taskList" ? (item.attrs?.state === "DONE" ? "- [x]" : "- [ ]") : "-";
            const body = item.type === "taskItem" ? this.inline(item.content) : this.blocks(item.content, depth + 1);
            const pad = " ".repeat(mark.length + 1);
            return `${mark} ${body.split("\n").join(`\n${pad}`)}`;
          })
          .join("\n");
      case "blockquote":
        return quote(this.blocks(kids, depth));
      case "panel":
        return quote(this.blocks(kids, depth));
      case "codeBlock":
        return `\`\`\`${String(n.attrs?.language ?? "")}\n${(kids ?? []).map((k) => k.text ?? "").join("")}\n\`\`\``;
      case "rule":
        return "---";
      case "mediaSingle":
      case "mediaGroup":
      case "media":
        this.media++;
        return "";
      case "table": {
        const rows = (kids ?? []).map((r) => (r.content ?? []).map((c) => this.blocks(c.content).replace(/\n+/g, " ").replace(/\|/g, "\\|")));
        if (!rows.length) return "";
        const width = Math.max(...rows.map((r) => r.length));
        const line = (r: string[]) => `| ${[...r, ...Array(width - r.length).fill("")].join(" | ")} |`;
        return [line(rows[0]!), `|${" --- |".repeat(width)}`, ...rows.slice(1).map(line)].join("\n");
      }
      case "extension":
        // The subpage index and other generated blocks have no text of their own.
        return "";
      case "bodiedExtension": {
        const key = String(n.attrs?.extensionKey ?? "");
        const md = this.blocks(kids, depth);
        if (/secret/i.test(key)) {
          const title = String((n.attrs?.parameters as { extensionTitle?: string } | undefined)?.extensionTitle || "Secret");
          if (md) this.secrets.push({ title, md });
          return "";
        }
        return md;
      }
      case "expand":
      case "nestedExpand": {
        const title = String(n.attrs?.title ?? "");
        const md = this.blocks(kids, depth);
        return title ? `**${title}**\n\n${md}` : md;
      }
      default:
        // layoutSection, layoutColumn and anything unknown: keep the text inside.
        return kids ? this.blocks(kids, depth) : this.inline([n]);
    }
  }
}

const quote = (md: string) =>
  md
    .split("\n")
    .map((l) => (l ? `> ${l}` : ">"))
    .join("\n");

/** Headings in a section body start at `###`. */
const deepen = (md: string) => {
  let fence = false;
  return md
    .split("\n")
    .map((l) => {
      if (/^\s*```/.test(l)) fence = !fence;
      const m = !fence && /^(#{1,6})\s/.exec(l);
      return m ? `${"#".repeat(Math.min(6, m[1]!.length + 2))}${l.slice(m[1]!.length)}` : l;
    })
    .join("\n");
};

export function convertLegendKeeper(data: unknown, opts: { worldName?: string } = {}): Converted {
  const parsed = Export.safeParse(data);
  if (!parsed.success) throw new Error("That file isn't a LegendKeeper export.");
  const resources = [...parsed.data.resources].sort((a, b) => ((a.pos ?? "") < (b.pos ?? "") ? -1 : 1));
  const names = new Map(resources.map((r) => [r.id, r.name.trim()]));
  const notes: string[] = [];
  let media = 0;
  let maps = 0;
  const pages: ForeignPage[] = resources.map((r) => {
    const w = new Writer(names);
    const docs = r.documents.filter((d) => d.type === "page").sort((a, b) => (a.isFirst ? -1 : b.isFirst ? 1 : (a.pos ?? "") < (b.pos ?? "") ? -1 : 1));
    maps += r.documents.filter((d) => d.type === "map").length;
    const [main, ...rest] = docs;
    const mainMd = main ? w.blocks(((main.content as Node | undefined)?.content ?? []) as Node[]) : "";
    const split = splitBody(r.name, mainMd);
    const sections: ForeignSection[] = [...split.sections];
    if (main?.isHidden) sections.forEach((s) => (s.secret = true));
    for (const d of rest) {
      const md = w.blocks(((d.content as Node | undefined)?.content ?? []) as Node[]);
      if (md.trim()) sections.push({ heading: d.name, bodyMd: deepen(md), ...(d.isHidden && { secret: true }) });
    }
    for (const s of w.secrets) sections.push({ heading: s.title, bodyMd: deepen(s.md), secret: true });
    media += w.media;
    const type: EntityType = typeFromWords(...r.tags) ?? "concept";
    const parent = r.parentId ? names.get(r.parentId) : undefined;
    return {
      title: r.name.trim(),
      type,
      aliases: [...r.aliases, ...parentheticalAliases(r.name)],
      summary: main?.isHidden ? "" : split.summary,
      sections,
      ...(parent && { parent }),
      ...(r.isHidden && { secret: true }),
    };
  });
  if (media) notes.push(media === 1 ? "1 image inside a page was left out." : `${media} images inside pages were left out.`);
  if (maps) notes.push(maps === 1 ? "1 map was left out." : `${maps} maps were left out.`);
  const roots = resources.filter((r) => !r.parentId || !names.has(r.parentId));
  const worldName = opts.worldName?.trim() || (roots.length === 1 ? roots[0]!.name : "") || "Imported world";
  return bundleWorld({ name: worldName }, pages, notes);
}
