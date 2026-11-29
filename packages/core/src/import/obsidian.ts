/**
 * Obsidian vault (or any folder of Markdown notes) → world bundle. Each note is a page; its type comes from
 * front matter (`type`, `category`, `tags`) or else its folder name. A folder note (a note named like its folder,
 * or an index/README in it) is the parent of the notes beside it, and front matter `parent: "[[Note]]"` wins.
 * `[[links]]` are kept as they are (the wiki links them by name). Embeds and attachments are left out.
 */
import { parse as parseYaml } from "yaml";
import type { EntityType } from "../enums";
import { bundleWorld, typeFromWords, type Converted, type ForeignPage } from "./convert";

const SKIP = /(^|\/)(\.obsidian|\.trash|\.git|templates?|_templates?|attachments?)\//i;
const strip = (s: string) => s.replace(/^\[\[|\]\]$/g, "").split("|")[0]!.split("#")[0]!.trim();

const asList = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : typeof v === "string" ? v.split(/,\s*/) : []).map((s) => s.trim()).filter(Boolean);

/** Whether these files look like a folder of Markdown notes rather than our own export. */
export function isMarkdownFolder(paths: string[]): boolean {
  const md = paths.filter((p) => p.toLowerCase().endsWith(".md") && !SKIP.test(`/${p}`));
  return md.length > 0 && !md.some((p) => /(^|\/)00-load-guide\.md$/.test(p));
}

export function convertObsidian(files: Map<string, string>, opts: { worldName?: string } = {}): Converted {
  const notes: string[] = [];
  const md = [...files].filter(([p]) => p.toLowerCase().endsWith(".md") && !SKIP.test(`/${p}`));
  // A vault zipped with its own folder: drop that common first folder.
  const firsts = new Set(md.map(([p]) => (p.includes("/") ? p.split("/")[0] : "")));
  const common = firsts.size === 1 && !firsts.has("") ? `${[...firsts][0]}/` : "";
  const worldName = opts.worldName?.trim() || (common ? common.slice(0, -1) : "") || "Imported world";
  const skipped = files.size - md.length;
  const items = md.map(([path, text]) => {
    const rel = path.slice(common.length);
    const parts = rel.split("/");
    const file = parts.pop()!;
    const title0 = file.replace(/\.md$/i, "");
    let fm: Record<string, unknown> = {};
    let body = text.replace(/\r\n/g, "\n");
    const m = /^---\n([\s\S]*?)\n---\n?/.exec(body);
    if (m) {
      try {
        const data = parseYaml(m[1]!);
        if (data && typeof data === "object") fm = data as Record<string, unknown>;
      } catch {
        notes.push(`${rel}: its front matter isn't valid YAML and was ignored.`);
      }
      body = body.slice(m[0].length);
    }
    const isIndex = /^(index|readme|_index)$/i.test(title0) || (parts.length > 0 && title0.toLowerCase() === parts[parts.length - 1]!.toLowerCase());
    const title = String(fm.title ?? fm.name ?? (isIndex && parts.length ? parts[parts.length - 1] : title0)).trim();
    return { rel, parts, title, fm, body, isIndex };
  });
  // Folder → its folder note's title.
  const folderNote = new Map<string, string>();
  for (const it of items) if (it.isIndex && it.parts.length) folderNote.set(it.parts.join("/"), it.title);
  const pages: ForeignPage[] = items.map((it) => {
    const tags = asList(it.fm.tags).map((t) => t.replace(/^#/, ""));
    // An explicit type first, then tags, then the nearest folder that names one.
    let type: EntityType | null = typeFromWords(String(it.fm.type ?? ""), String(it.fm.category ?? "")) ?? typeFromWords(...tags);
    for (const dir of [...it.parts].reverse()) type ??= typeFromWords(dir);
    // Parent: front matter, else the folder note of this folder (or of the folder above, for a folder note itself).
    let parent = typeof it.fm.parent === "string" ? strip(it.fm.parent) : undefined;
    if (!parent) {
      const dirs = it.isIndex ? it.parts.slice(0, -1) : it.parts;
      for (let n = dirs.length; n > 0 && !parent; n--) parent = folderNote.get(dirs.slice(0, n).join("/"));
    }
    const body = it.body
      .replace(/!\[\[[^\]]*\]\]/g, "")
      .replace(/!\[[^\]]*\]\((?!https?:)[^)]*\)/g, "")
      .replace(/^\s*%%[\s\S]*?%%\s*$/gm, "");
    return {
      title: it.title,
      type: type ?? "concept",
      aliases: asList(it.fm.aliases ?? it.fm.alias),
      body,
      ...(typeof it.fm.summary === "string" && { summary: it.fm.summary }),
      ...(parent && parent !== it.title && { parent }),
      ...((it.fm.secret === true || it.fm.private === true || it.fm.visibility === "secret") && { secret: true }),
    };
  });
  if (skipped > 0) notes.push(`${skipped} file${skipped === 1 ? "" : "s"} that aren't notes (images, settings, templates) were left out.`);
  return bundleWorld({ name: worldName }, pages, notes);
}
