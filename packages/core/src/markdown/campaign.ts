/**
 * Markdown export and import of a whole campaign (SPEC "Page format and export layout"):
 *
 * ```
 * campaigns/<campaign-slug>/
 *   campaign.md        name, settings, boundaries, approval mode, as-of moment (front matter is what import reads)
 *   voice-anchor.md    the sample and profile as sections, the rest in front matter
 *   rulings.md         one `##` per ruling, oldest first
 *   pc.md              the PC sheet as front matter
 *   overlays/          the campaign layer of each page, in the world's folders (characters/, places/ ...):
 *                        a world page's file has `overlay: true` and only the campaign's sections;
 *                        a campaign-only page is a full entity page
 *   threads.md         one `##` per thread
 *   chapters/ch-01.md  the chapter summary (once closed), its recap, and one `## Scene N` per scene
 *   voice-passages.md  one `##` per favorite passage, oldest first
 *   log/0001.md ...    one file per update, in the SPEC's update entry format
 *   gm/<kind>/<key>.md one file per GM note (spoiler-gated in the app)
 * ```
 *
 * Every reference to a page is its slug. Section knowers ("who knows this secret") go in the page file's
 * front matter: `knows` for the campaign's sections, `world_knows` for the world sections it learned.
 * A heading in a multi-section file (rulings, threads, chapters, voice anchor) carries its fields as a
 * YAML flow map in a comment: `## Find the heir  <!-- {state: open, tags: [ch-02]} -->`. A body line
 * that starts with `## ` is written as `\## ` there, so it can't split the file.
 *
 * A campaign export also holds its world (`worlds/<world-slug>/`), so one .zip restores both. Import
 * either creates that world too, or adds the campaign to an existing world given by id.
 */
import { z } from "zod";
import {
  ApprovalMode,
  Author,
  CampaignSettings,
  GmNoteKind,
  type EntityType,
  Kebab,
  RecapStatus,
  ProsePattern,
  RulingKind,
  RulingOrigin,
  RulingStatus,
  Severity,
  SeverityPolicy,
  ThreadState,
  UpdateStatus,
  UpdateType,
} from "../enums";
import { slugify } from "../slug";
import type { ConflictRef } from "../enums";
import type { Campaign, NewSection, Section, Storage, World, WriteMeta } from "../storage/types";
import { FactsFrontMatter, PageFormatError, parseEntityPage, parseSectionList, renderEntityPage, renderFrontMatter, renderSectionList, splitFrontMatter } from "./entity-page";
import { applyFacts, checkFacts, exportFacts } from "./facts-file";
import type { FileStore } from "../files";
import { applyPageImage, collectImage, imageFm, type ImageFiles, type ImageImport } from "./images-file";
import { check, escapeBody, heading, sections, splitOptionalFrontMatter } from "./multi";
import { applyTimeline, checkTimelinePages, EMPTY_TIMELINE, exportTimelineFile, parseTimelineFile, secretPositions, TIMELINE_FILE, type TimelinePlan } from "./timeline-file";
import { applyParents, applyWorldImport, checkParents, entityPath, exportWorld, exportWorldImages, LOAD_GUIDE, planWorldImport, type Files } from "./world";

export const CAMPAIGN_FILE = "campaign.md";

const pad = (n: number, width: number) => String(n).padStart(width, "0");
export const sceneLabel = (chapter: number, number: number) => `ch-${pad(chapter, 2)}-s${number}`;
const ensureNewline = (s: string) => `${s.replace(/\s+$/, "")}\n`;

// ---------------- file schemas ----------------

const CampaignFrontMatter = z.object({
  campaign: z.string(),
  name: z.string().min(1),
  world: z.string(),
  approval_mode: ApprovalMode,
  severity_policy: SeverityPolicy.optional(),
  as_of: z.string().optional(),
  current_chapter: z.number().int().min(1).default(1),
  spoilers_on: z.boolean().default(false),
  settings: CampaignSettings.default({}),
});

const Knows = z.record(Kebab, z.array(Kebab)).default({});

const OverlayFrontMatter = z.object({
  id: Kebab,
  overlay: z.literal(true),
  locked_sections: z.array(Kebab).default([]),
  knows: Knows,
  world_knows: Knows,
  facts: FactsFrontMatter,
});

const VoiceFrontMatter = z.object({
  interior_level: z.string().default(""),
  avoid_list: z.array(z.string()).default([]),
  voice_rulings: z.array(z.string()).default([]),
  scenes_since_audit: z.number().int().min(0).default(0),
});

const RulingAttrs = z.object({
  origin: RulingOrigin.default("in_play"),
  kind: RulingKind.default("canon"),
  status: RulingStatus.default("active"),
  rule: z.string().optional(),
  about: z.array(z.string()).default([]),
  watch: z.array(z.string()).default([]),
  patterns: z.array(ProsePattern).default([]),
  /** The number of the ruling that replaced this one, in this file. */
  replaced_by: z.number().int().min(1).optional(),
});
const ThreadAttrs = z.object({
  state: ThreadState.default("open"),
  tags: z.array(Kebab).default([]),
  opened: z.number().int().optional(),
  resolved: z.number().int().optional(),
});
const ChapterFrontMatter = z.object({
  chapter: z.number().int().min(1),
  title: z.string().optional(),
  closed_at: z.string().nullable().optional(),
});
const RecapAttrs = z.object({ status: RecapStatus.default("proposed") });
const PassageAttrs = z.object({ pinned: z.boolean().default(false), retired: z.boolean().default(false), scene: z.string().optional() });
const SceneAttrs = z.object({ place: Kebab.optional(), present: z.array(Kebab).default([]), logged_at: z.string().optional(), story_time: z.string().optional() });

const LogFrontMatter = z.object({
  seq: z.number().int().min(1),
  entities: z.array(Kebab).default([]),
  tags: z.array(Kebab).default([]),
  type: UpdateType,
  severity: Severity,
  status: UpdateStatus,
  story_time: z.string().optional(),
  chapter: z.number().int().optional(),
  scene: z.string().optional(),
  supersedes: z.number().int().optional(),
  conflicts_with: z
    .union([z.object({ update: z.number().int() }), z.object({ section: z.string().regex(/^[a-z0-9-]+#[a-z0-9-]+$/, "must be page-slug#section-key"), layer: z.enum(["world", "campaign"]) })])
    .optional(),
  knows: z.array(Kebab).default([]),
  author: Author,
});

const GmFrontMatter = z.object({ kind: GmNoteKind, key: z.string().min(1), data: z.record(z.string(), z.unknown()).optional() });

// ---------------- export ----------------

/** Export a campaign, with its world unless `includeWorld` is false. */
/** The image files a campaign export names: its world's (unless left out), then its own pages' under the campaign folder. */
export async function exportCampaignImages(storage: Storage, store: FileStore, campaignId: string, opts: { includeWorld?: boolean } = {}): Promise<ImageFiles> {
  const campaign = await storage.getCampaign(campaignId);
  if (!campaign) throw new Error(`campaign ${campaignId} not found`);
  const out: ImageFiles = opts.includeWorld === false ? new Map() : await exportWorldImages(storage, store, campaign.worldId);
  const root = `campaigns/${slugify(campaign.name) || "campaign"}`;
  for (const e of await storage.listEntities(campaign.worldId, { campaignId })) {
    if (e.campaignId === campaignId) await collectImage(store, e.image, root, e.slug, out);
  }
  return out;
}

export async function exportCampaign(storage: Storage, campaignId: string, opts: { includeWorld?: boolean } = {}): Promise<Files> {
  const campaign = await storage.getCampaign(campaignId);
  if (!campaign) throw new Error(`campaign ${campaignId} not found`);
  const world = (await storage.getWorld(campaign.worldId))!;
  const files: Files = opts.includeWorld === false ? new Map() : await exportWorld(storage, world.id);
  const root = `campaigns/${slugify(campaign.name) || "campaign"}`;
  const put = (path: string, content: string) => files.set(`${root}/${path}`, content);

  const entities = await storage.listEntities(world.id, { campaignId });
  const slugOf = new Map(entities.map((e) => [e.id, e.slug]));
  const slugs = (ids: string[]) => ids.map((id) => slugOf.get(id)).filter((s): s is string => !!s);
  const knowsOf = async (secs: Section[]) => {
    const out: Record<string, string[]> = {};
    for (const s of secs) {
      const holders = slugs(await storage.listKnowers("section", s.id)).sort();
      if (holders.length) out[s.key] = holders;
    }
    return out;
  };

  put(CAMPAIGN_FILE, renderCampaignFile(campaign, world));

  // overlays: the campaign layer of every page
  for (const e of entities) {
    const page = (await storage.getPage(e.id, { campaignId }))!;
    const own = page.sections.filter((s) => s.campaignId === campaignId).sort((a, b) => a.order - b.order);
    const knows = await knowsOf(own);
    if (e.campaignId === campaignId) {
      const facts = await exportFacts(storage, e, (f) => f.campaignId === null || f.campaignId === campaignId, slugOf);
      const image = imageFm(e.image, e.slug);
      const parent = e.parentId ? (await storage.getEntity(e.parentId))?.slug : undefined;
      put(`overlays/${entityPath(e)}`, renderEntityPage(page, { campaignId, extra: { ...(parent && { parent }), ...(Object.keys(knows).length ? { knows } : {}), ...(facts && { facts }), ...(image && { image }) } }));
      continue;
    }
    const worldKnows = await knowsOf((await storage.getPage(e.id))!.sections);
    const facts = await exportFacts(storage, e, (f) => f.campaignId === campaignId, slugOf);
    if (!own.length && !Object.keys(worldKnows).length && !facts) continue;
    const fm = renderFrontMatter({
      id: e.slug,
      overlay: true,
      ...(facts && { facts }),
      ...(own.some((s) => s.lockedByUser) ? { locked_sections: own.filter((s) => s.lockedByUser).map((s) => s.key) } : {}),
      ...(Object.keys(knows).length ? { knows } : {}),
      ...(Object.keys(worldKnows).length ? { world_knows: worldKnows } : {}),
    });
    const body = renderSectionList(null, own);
    put(`overlays/${entityPath(e)}`, `${fm}${body ? `${body}\n` : ""}`);
  }

  const anchor = await storage.getVoiceAnchor(campaignId);
  if (anchor) {
    put(
      "voice-anchor.md",
      renderFrontMatter({
        interior_level: anchor.interiorLevel,
        avoid_list: anchor.avoidList,
        voice_rulings: anchor.voiceRulings,
        scenes_since_audit: anchor.scenesSinceAudit,
      }) + `## Sample\n${escapeBody(anchor.sampleVerbatim)}`.trimEnd() + `\n\n` + `## Profile\n${escapeBody(anchor.profileMd)}`.trimEnd() + "\n",
    );
  }

  const rulings = (await storage.listRulings(world.id, campaignId)).filter((r) => r.campaignId === campaignId);
  if (rulings.length) {
    const numberOf = new Map(rulings.map((r, i) => [r.id, i + 1]));
    const attrs = (r: (typeof rulings)[number]) => ({
      origin: r.origin,
      kind: r.kind === "canon" ? undefined : r.kind,
      status: r.status === "active" ? undefined : r.status,
      rule: r.rule ?? undefined,
      about: slugs(r.entityIds),
      watch: r.watch,
      patterns: r.patterns,
      replaced_by: r.replacedById ? numberOf.get(r.replacedById) : undefined,
    });
    put("rulings.md", rulings.map((r, i) => `${heading(`Ruling ${i + 1}`, attrs(r))}\n${escapeBody(r.text)}`.trimEnd()).join("\n\n") + "\n");
  }

  const sheet = await storage.getPcSheet(campaignId);
  if (sheet) put("pc.md", `${renderFrontMatter(sheet.data)}# PC sheet\n\nThe front matter above is the sheet.\n`);

  const threads = await storage.listThreads(campaignId);
  if (threads.length) {
    put(
      "threads.md",
      threads
        .map((t) => `${heading(t.title, { state: t.state, tags: t.tags, opened: t.openedChapter, resolved: t.resolvedChapter })}\n${escapeBody(t.bodyMd)}`.trimEnd())
        .join("\n\n") + "\n",
    );
  }

  const chapters = await storage.listChapters(campaignId);
  const scenes = await storage.listScenes(campaignId);
  const labelOf = new Map(scenes.map((s) => [s.id, sceneLabel(s.chapter, s.number)]));
  const numbers = [...new Set([...chapters.map((c) => c.number), ...scenes.map((s) => s.chapter)])].sort((a, b) => a - b);
  for (const n of numbers) {
    const row = chapters.find((c) => c.number === n);
    const parts: string[] = [];
    if (row) parts.push(`## Summary\n${escapeBody(row.summaryMd)}`.trimEnd());
    if (row?.recapMd.trim()) parts.push(`${heading("Recap", { status: row.recapStatus })}\n${escapeBody(row.recapMd)}`.trimEnd());
    for (const s of scenes.filter((x) => x.chapter === n).sort((a, b) => a.number - b.number)) {
      const attrs = { place: s.placeEntityId ? slugOf.get(s.placeEntityId) : undefined, present: slugs(s.presentEntityIds), logged_at: s.loggedAt, ...(s.storyTime && { story_time: s.storyTime }) };
      parts.push(`${heading(`Scene ${s.number}`, attrs)}\n${escapeBody(s.summaryMd)}`.trimEnd());
    }
    const fm = renderFrontMatter({ chapter: n, ...(row ? { title: row.title, closed_at: row.closedAt } : {}) });
    put(`chapters/ch-${pad(n, 2)}.md`, `${fm}${parts.join("\n\n")}${parts.length ? "\n" : ""}`);
  }

  const passages = await storage.listPassages(campaignId, { includeRetired: true });
  if (passages.length) {
    put(
      "voice-passages.md",
      passages
        .map((p, i) => {
          const scene = p.sceneId ? labelOf.get(p.sceneId) : undefined;
          return `${heading(`Passage ${i + 1}`, { pinned: p.pinned, retired: p.retired, ...(scene && { scene }) })}\n${escapeBody(p.bodyMd)}`.trimEnd();
        })
        .join("\n\n") + "\n",
    );
  }

  const updates = await storage.listUpdates(campaignId);
  const seqOf = new Map(updates.map((u) => [u.id, u.seq]));
  const width = Math.max(4, String(updates.at(-1)?.seq ?? 0).length);
  for (const u of updates) {
    const fm = renderFrontMatter({
      seq: u.seq,
      entities: slugs(u.entityIds),
      tags: u.tags,
      type: u.type,
      severity: u.severity,
      status: u.status,
      ...(u.storyTime ? { story_time: u.storyTime } : {}),
      ...(u.chapter !== null ? { chapter: u.chapter } : {}),
      ...(u.sceneId && labelOf.has(u.sceneId) ? { scene: labelOf.get(u.sceneId) } : {}),
      ...(u.supersedesId && seqOf.has(u.supersedesId) ? { supersedes: seqOf.get(u.supersedesId) } : {}),
      ...(await conflictFields(storage, u.conflictsWith, seqOf, slugOf)),
      knows: slugs(await storage.listKnowers("update", u.id)).sort(),
      author: u.author,
    });
    put(`log/${pad(u.seq, width)}.md`, `${fm}${ensureNewline(u.bodyMd)}`);
  }

  const timeline = await exportTimelineFile(storage, world.id, campaignId, slugOf, async (id) => slugs(await storage.listKnowers("timeline_entry", id)).sort());
  if (timeline) put(TIMELINE_FILE, timeline);

  const usedGm = new Set<string>();
  for (const n of await storage.listGmNotes(campaignId)) {
    const base = `gm/${n.kind}/${slugify(n.key) || "note"}`;
    let path = `${base}.md`;
    for (let i = 2; usedGm.has(path); i++) path = `${base}-${i}.md`;
    usedGm.add(path);
    put(path, `${renderFrontMatter({ kind: n.kind, key: n.key, ...(n.data ? { data: n.data } : {}) })}${ensureNewline(n.bodyMd)}`);
  }

  return new Map([...files].sort(([a], [b]) => a.localeCompare(b)));
}

async function conflictFields(storage: Storage, ref: ConflictRef | null, seqOf: Map<string, number>, slugOf: Map<string, string>) {
  if (!ref) return {};
  if (ref.type === "update") return seqOf.has(ref.id) ? { conflicts_with: { update: seqOf.get(ref.id)! } } : {};
  const section = await storage.getSection(ref.id);
  const slug = section && slugOf.get(section.entityId);
  return section && slug ? { conflicts_with: { section: `${slug}#${section.key}`, layer: section.campaignId ? "campaign" : "world" } } : {};
}

function renderCampaignFile(c: Campaign, world: World): string {
  const fm = renderFrontMatter({
    campaign: slugify(c.name),
    name: c.name,
    world: slugify(world.name),
    approval_mode: c.approvalMode,
    severity_policy: c.severityPolicy,
    ...(c.asOfStoryTime ? { as_of: c.asOfStoryTime } : {}),
    current_chapter: c.currentChapter,
    spoilers_on: c.spoilersOn,
    settings: c.settings,
  });
  const s = c.settings;
  const lines = [`# ${c.name}`, "", `Campaign in ${world.name}. Generated from the campaign; import reads the front matter above.`];
  if (c.asOfStoryTime) lines.push("", `As of: ${c.asOfStoryTime}`);
  const rows: [string, string | undefined][] = [
    ["Genre", s.genre],
    ["Tone", s.tone],
    ["Difficulty", s.difficulty],
    ["Length", s.length],
    ["Pacing", s.pacing],
    ["Dice", s.dice],
    ["Turn length", s.turn_length],
  ];
  const set = rows.filter(([, v]) => v);
  if (set.length) lines.push("", "## Settings", "", ...set.map(([k, v]) => `- ${k}: ${v}`));
  if (s.lines?.length || s.veils?.length) {
    lines.push("", "## Boundaries", "");
    if (s.lines?.length) lines.push(`- Lines: ${s.lines.join("; ")}`);
    if (s.veils?.length) lines.push(`- Veils: ${s.veils.join("; ")}`);
  }
  return `${fm}${lines.join("\n")}\n`;
}

// ---------------- import ----------------

interface CampaignPlan {
  root: string;
  campaign: z.infer<typeof CampaignFrontMatter>;
  pages: { path: string; page: ReturnType<typeof parseEntityPage>; knows: Record<string, string[]> }[];
  overlays: { path: string; id: string; sections: NewSection[]; knows: Record<string, string[]>; worldKnows: Record<string, string[]>; facts: FactsFrontMatter }[];
  voice: (z.infer<typeof VoiceFrontMatter> & { sample: string; profile: string }) | null;
  rulings: ({ text: string } & z.infer<typeof RulingAttrs>)[];
  pc: Record<string, unknown> | null;
  threads: { title: string; body: string; attrs: z.infer<typeof ThreadAttrs> }[];
  passages: { body: string; attrs: z.infer<typeof PassageAttrs> }[];
  chapters: { fm: z.infer<typeof ChapterFrontMatter>; summary: string | null; recap: { body: string; attrs: z.infer<typeof RecapAttrs> } | null; scenes: { label: string; summary: string; attrs: z.infer<typeof SceneAttrs> }[] }[];
  log: { path: string; fm: z.infer<typeof LogFrontMatter>; body: string }[];
  gm: { fm: z.infer<typeof GmFrontMatter>; body: string }[];
  timeline: TimelinePlan;
}

/** Find the one campaign in `files` and parse it. Nothing is checked against storage here. */
function planCampaign(files: Files): CampaignPlan {
  const found = [...files.keys()].filter((p) => p === CAMPAIGN_FILE || /^campaigns\/[^/]+\/campaign\.md$/.test(p));
  if (found.length !== 1) throw new Error(`expected exactly one campaigns/<slug>/${CAMPAIGN_FILE}, found ${found.length}`);
  const root = found[0]!.slice(0, -CAMPAIGN_FILE.length);
  const own = [...files].filter(([p]) => p.startsWith(root) && p.endsWith(".md")).sort(([a], [b]) => a.localeCompare(b));
  const plan: CampaignPlan = { root, campaign: null!, pages: [], overlays: [], voice: null, rulings: [], pc: null, threads: [], chapters: [], passages: [], log: [], gm: [], timeline: EMPTY_TIMELINE };

  for (const [path, md] of own) {
    const rel = path.slice(root.length);
    if (rel === CAMPAIGN_FILE) {
      plan.campaign = check(CampaignFrontMatter, splitFrontMatter(md, path).data, path);
    } else if (rel.startsWith("overlays/")) {
      const { data, body } = splitFrontMatter(md, path);
      if ((data as { overlay?: unknown })?.overlay === true) {
        const fm = check(OverlayFrontMatter, data, path);
        const parsed = parseSectionList(body, path, fm.locked_sections);
        if (parsed.hasSummary) throw new PageFormatError(path, "an overlay holds campaign sections only; the summary belongs to the world page");
        plan.overlays.push({ path, id: fm.id, sections: parsed.sections, knows: fm.knows, worldKnows: fm.world_knows, facts: fm.facts });
      } else {
        const page = parseEntityPage(md, path);
        const { knows } = check(z.object({ knows: Knows }), data, path);
        plan.pages.push({ path, page, knows });
      }
    } else if (rel === "voice-anchor.md") {
      const { data, body } = splitFrontMatter(md, path);
      const fm = check(VoiceFrontMatter, data, path);
      const secs = sections(body, path);
      const get = (t: string) => secs.find((s) => s.title === t)?.body ?? "";
      const extra = secs.find((s) => s.title !== "Sample" && s.title !== "Profile");
      if (extra) throw new PageFormatError(path, `unknown section "${extra.title}" (only Sample and Profile)`);
      plan.voice = { ...fm, sample: get("Sample"), profile: get("Profile") };
    } else if (rel === "rulings.md") {
      for (const s of sections(splitOptionalFrontMatter(md, path).body, path)) {
        plan.rulings.push({ text: s.body, ...check(RulingAttrs, s.attrs, path, `"${s.title}"`) });
      }
    } else if (rel === "pc.md") {
      plan.pc = check(z.record(z.string(), z.unknown()), splitFrontMatter(md, path).data ?? {}, path);
    } else if (rel === TIMELINE_FILE) {
      plan.timeline = parseTimelineFile(md, path);
    } else if (rel === "threads.md") {
      for (const s of sections(splitOptionalFrontMatter(md, path).body, path)) {
        if (!s.title) throw new PageFormatError(path, "a thread needs a title");
        plan.threads.push({ title: s.title, body: s.body, attrs: check(ThreadAttrs, s.attrs, path, `"${s.title}"`) });
      }
    } else if (/^chapters\/[^/]+\.md$/.test(rel)) {
      const { data, body } = splitFrontMatter(md, path);
      const fm = check(ChapterFrontMatter, data, path);
      let summary: string | null = null;
      let recap: CampaignPlan["chapters"][number]["recap"] = null;
      const scenes: CampaignPlan["chapters"][number]["scenes"] = [];
      for (const s of sections(body, path)) {
        const m = /^Scene (\d+)$/.exec(s.title);
        if (s.title === "Summary") summary = s.body;
        else if (s.title === "Recap") recap = { body: s.body, attrs: check(RecapAttrs, s.attrs, path, '"Recap"') };
        else if (m) scenes.push({ label: sceneLabel(fm.chapter, Number(m[1])), summary: s.body, attrs: check(SceneAttrs, s.attrs, path, `"${s.title}"`) });
        else throw new PageFormatError(path, `unknown section "${s.title}" (expected Summary, Recap or Scene N)`);
      }
      if (summary !== null && fm.title === undefined) throw new PageFormatError(path, "a chapter summary needs a title in the front matter");
      if (recap && summary === null) throw new PageFormatError(path, "a recap belongs to a closed chapter: add its ## Summary");
      plan.chapters.push({ fm, summary, recap, scenes });
    } else if (rel === "voice-passages.md") {
      for (const s of sections(splitOptionalFrontMatter(md, path).body, path)) {
        if (!s.body.trim()) throw new PageFormatError(path, `"${s.title}" is empty`);
        plan.passages.push({ body: s.body, attrs: check(PassageAttrs, s.attrs, path, `"${s.title}"`) });
      }
    } else if (/^log\/[^/]+\.md$/.test(rel)) {
      const { data, body } = splitFrontMatter(md, path);
      plan.log.push({ path, fm: check(LogFrontMatter, data, path), body: body.replace(/\s+$/, "") });
    } else if (/^gm\/.+\.md$/.test(rel)) {
      const { data, body } = splitFrontMatter(md, path);
      plan.gm.push({ fm: check(GmFrontMatter, data, path), body: body.replace(/\s+$/, "") });
    } else {
      throw new PageFormatError(path, "not part of the campaign layout");
    }
  }
  if (!plan.campaign) throw new Error(`${root}${CAMPAIGN_FILE} is missing`);
  return plan;
}

/** World page slugs with their world section keys, from a world plan or from storage. */
type WorldIndex = Map<string, { keys: Set<string>; type: EntityType }>;

/** `taken`: slugs already used in the target world by other campaigns' own pages (slugs are unique per world). */
function validate(plan: CampaignPlan, world: WorldIndex, taken: Set<string>, worldSecrets: Set<number>): void {
  const known = new Set(world.keys());
  const pageKeys = new Map<string, Set<string>>();
  for (const { path, page } of plan.pages) {
    if (known.has(page.slug!)) throw new PageFormatError(path, `id "${page.slug}" is also a world page`);
    if (taken.has(page.slug!)) throw new PageFormatError(path, `id "${page.slug}" is already a page in this world (another campaign's)`);
    if (pageKeys.has(page.slug!)) throw new PageFormatError(path, `id "${page.slug}" is used by two campaign pages`);
    known.add(page.slug!);
    pageKeys.set(page.slug!, new Set((page.sections ?? []).map((s) => s.key ?? slugify(s.heading))));
  }
  const need = (slug: string | undefined, file: string, what: string) => {
    if (slug && !known.has(slug)) throw new PageFormatError(file, `${what} "${slug}" is not a page in this world or campaign`);
  };
  const needAll = (slugs: string[], file: string, what: string) => slugs.forEach((s) => need(s, file, what));
  const needKeys = (knows: Record<string, string[]>, keys: Set<string>, file: string, layer: string) => {
    for (const [key, holders] of Object.entries(knows)) {
      if (!keys.has(key)) throw new PageFormatError(file, `${layer} names unknown section "${key}"`);
      needAll(holders, file, "knower");
    }
  };

  for (const { path, page, knows } of plan.pages) {
    needKeys(knows, pageKeys.get(page.slug!)!, path, "knows");
    checkFacts(page.factsFm, page.type, known, path);
  }
  checkParents(plan.pages, known);
  const overlaid = new Map<string, string>();
  for (const o of plan.overlays) {
    if (!world.has(o.id)) throw new PageFormatError(o.path, `overlay of "${o.id}", which is not a world page`);
    const prior = overlaid.get(o.id);
    if (prior) throw new PageFormatError(o.path, `"${o.id}" is also overlaid by ${prior}`);
    overlaid.set(o.id, o.path);
    needKeys(o.knows, new Set(o.sections.map((s) => s.key!)), o.path, "knows");
    needKeys(o.worldKnows, world.get(o.id)!.keys, o.path, "world_knows");
    checkFacts(o.facts, world.get(o.id)!.type, known, o.path);
  }

  const root = plan.root;
  checkTimelinePages(plan.timeline, known, `${root}${TIMELINE_FILE}`, worldSecrets);
  const labels = new Set<string>();
  const chapterNumbers = new Set<number>();
  for (const c of plan.chapters) {
    const file = `${root}chapters/ch-${pad(c.fm.chapter, 2)}.md`;
    if (chapterNumbers.has(c.fm.chapter)) throw new PageFormatError(file, `chapter ${c.fm.chapter} appears twice`);
    chapterNumbers.add(c.fm.chapter);
    for (const s of c.scenes) {
      if (labels.has(s.label)) throw new PageFormatError(file, `scene ${s.label} appears twice`);
      labels.add(s.label);
      need(s.attrs.place, file, "place");
      needAll(s.attrs.present, file, "present");
    }
  }

  for (const r of plan.rulings) {
    needAll(r.about, `${root}rulings.md`, "about");
    if (r.replaced_by && r.replaced_by > plan.rulings.length) throw new PageFormatError(`${root}rulings.md`, `replaced_by ${r.replaced_by}: there are only ${plan.rulings.length} rulings`);
  }

  const seqs = new Set<number>();
  for (const { path, fm } of plan.log) {
    if (seqs.has(fm.seq)) throw new PageFormatError(path, `seq ${fm.seq} appears twice`);
    seqs.add(fm.seq);
  }
  for (const p of plan.passages) {
    if (p.attrs.scene && !labels.has(p.attrs.scene)) throw new PageFormatError(`${root}voice-passages.md`, `scene ${p.attrs.scene} is not in chapters/`);
  }
  for (const { path, fm } of plan.log) {
    needAll(fm.entities, path, "entity");
    needAll(fm.knows, path, "knower");
    if (fm.scene && !labels.has(fm.scene)) throw new PageFormatError(path, `scene ${fm.scene} is not in chapters/`);
    if (fm.supersedes !== undefined && !seqs.has(fm.supersedes)) throw new PageFormatError(path, `supersedes ${fm.supersedes}, which is not in log/`);
    const c = fm.conflicts_with;
    if (c && "update" in c && !seqs.has(c.update)) throw new PageFormatError(path, `conflicts with update ${c.update}, which is not in log/`);
    if (c && "section" in c) {
      const [slug, key] = c.section.split("#") as [string, string];
      const keys =
        c.layer === "world"
          ? world.get(slug)?.keys
          : (pageKeys.get(slug) ?? new Set(plan.overlays.find((o) => o.id === slug)?.sections.map((s) => s.key!) ?? []));
      if (!keys?.has(key)) throw new PageFormatError(path, `conflicts with section ${c.section} (${c.layer}), which doesn't exist`);
    }
  }
}

/**
 * Import one exported campaign. With `worldId`, the campaign joins that existing world (any world
 * folder in `files` is ignored); without it, the world folder in `files` is imported as a new world first.
 * Every file is parsed and checked (page references, scenes, seqs) before anything is written.
 */
export async function importCampaign(
  storage: Storage,
  files: Files,
  opts: { ownerId: string; meta: WriteMeta; worldId?: string; images?: ImageImport },
): Promise<{ world: World; campaign: Campaign }> {
  const plan = planCampaign(files);
  const worldFiles: Files = new Map([...files].filter(([p]) => !p.startsWith(plan.root)));

  let index: WorldIndex;
  const taken = new Set<string>();
  let worldPlan: ReturnType<typeof planWorldImport> | null = null;
  let existing: World | null = null;
  if (opts.worldId) {
    existing = await storage.getWorld(opts.worldId);
    if (!existing) throw new Error(`world ${opts.worldId} not found`);
    index = new Map();
    for (const e of await storage.listEntities(existing.id)) {
      const page = (await storage.getPage(e.id))!;
      index.set(e.slug, { keys: new Set(page.sections.map((s) => s.key)), type: e.type });
    }
    for (const c of await storage.listCampaigns(existing.id)) {
      for (const e of await storage.listEntities(existing.id, { campaignId: c.id })) if (e.campaignId === c.id) taken.add(e.slug);
    }
  } else {
    if (![...worldFiles.keys()].some((p) => p === LOAD_GUIDE || p.endsWith(`/${LOAD_GUIDE}`))) {
      throw new Error(`this export has no world folder (worlds/<slug>/${LOAD_GUIDE}); import it into an existing world instead`);
    }
    worldPlan = planWorldImport(worldFiles);
    index = new Map(worldPlan.pages.map(({ page }) => [page.slug!, { keys: new Set((page.sections ?? []).map((s) => s.key ?? slugify(s.heading))), type: page.type }]));
  }
  const worldSecrets = secretPositions(existing ? (await storage.listTimelineEntries(existing.id, { campaignId: null })).filter((t) => !t.campaignId) : worldPlan!.timeline.entries.map((t) => t.attrs));
  validate(plan, index, taken, worldSecrets);

  // ---- writes ----
  const meta = opts.meta;
  const world = existing ?? (await applyWorldImport(storage, worldPlan!, { ownerId: opts.ownerId, meta, ...(opts.images && { images: opts.images }) }));
  const cfm = plan.campaign;
  let campaign = await storage.createCampaign(
    {
      worldId: world.id,
      ownerId: world.ownerId,
      name: cfm.name,
      settings: cfm.settings,
      approvalMode: cfm.approval_mode,
      ...(cfm.severity_policy && { severityPolicy: cfm.severity_policy }),
      asOfStoryTime: cfm.as_of ?? null,
    },
    meta,
  );
  if (campaign.currentChapter !== cfm.current_chapter || campaign.spoilersOn !== cfm.spoilers_on) {
    campaign = await storage.updateCampaign(campaign.id, { currentChapter: cfm.current_chapter, spoilersOn: cfm.spoilers_on }, meta);
  }
  const cid = campaign.id;

  const idOf = new Map<string, string>();
  for (const e of await storage.listEntities(world.id)) idOf.set(e.slug, e.id);
  for (const { page } of plan.pages) {
    const { factsFm: _facts, imageFm: image, parentFm: _parent, ...input } = page;
    const created = await storage.createEntity({ ...input, worldId: world.id, campaignId: cid }, meta);
    idOf.set(created.slug, created.id);
    await applyPageImage(storage, opts.images, plan.root, created.id, image, opts.ownerId, meta);
  }
  const ids = (slugs: string[]) => slugs.map((s) => idOf.get(s)!);

  for (const o of plan.overlays) {
    for (const s of o.sections) await storage.addSection(idOf.get(o.id)!, { ...s, campaignId: cid }, meta);
  }
  const sectionId = async (slug: string, key: string, layer: "world" | "campaign") => {
    const page = (await storage.getPage(idOf.get(slug)!, layer === "campaign" ? { campaignId: cid } : {}))!;
    return page.sections.find((s) => s.key === key && s.campaignId === (layer === "campaign" ? cid : null))!.id;
  };
  const addKnowers = async (slug: string, knows: Record<string, string[]>, layer: "world" | "campaign") => {
    for (const [key, holders] of Object.entries(knows)) {
      if (holders.length) await storage.addSectionKnowers(await sectionId(slug, key, layer), ids(holders), meta);
    }
  };
  await applyParents(storage, plan.pages, idOf, meta);
  for (const { page } of plan.pages) await applyFacts(storage, idOf.get(page.slug!)!, page.factsFm, cid, idOf, meta);
  for (const o of plan.overlays) await applyFacts(storage, idOf.get(o.id)!, o.facts, cid, idOf, meta);
  for (const { page, knows } of plan.pages) await addKnowers(page.slug!, knows, "campaign");
  for (const o of plan.overlays) {
    await addKnowers(o.id, o.knows, "campaign");
    await addKnowers(o.id, o.worldKnows, "world");
  }

  const rulingIds: string[] = [];
  for (const r of plan.rulings) {
    const created = await storage.createRuling(
      { worldId: world.id, campaignId: cid, text: r.text, origin: r.origin, kind: r.kind, status: r.status, rule: r.rule ?? null, entityIds: ids(r.about), watch: r.watch, patterns: r.patterns },
      meta,
    );
    rulingIds.push(created.id);
  }
  for (const [i, r] of plan.rulings.entries()) {
    const by = r.replaced_by ? rulingIds[r.replaced_by - 1] : undefined;
    if (by) await storage.updateRuling(rulingIds[i]!, { replacedById: by }, meta);
  }
  if (plan.voice) {
    const v = plan.voice;
    await storage.setVoiceAnchor(
      { campaignId: cid, sampleVerbatim: v.sample, profileMd: v.profile, interiorLevel: v.interior_level, avoidList: v.avoid_list, voiceRulings: v.voice_rulings, scenesSinceAudit: v.scenes_since_audit },
      meta,
    );
  }
  if (plan.pc) await storage.setPcSheet({ campaignId: cid, data: plan.pc }, meta);

  const sceneIds = new Map<string, string>();
  for (const c of [...plan.chapters].sort((a, b) => a.fm.chapter - b.fm.chapter)) {
    if (c.fm.title !== undefined) {
      await storage.createChapter(
        { campaignId: cid, number: c.fm.chapter, title: c.fm.title, summaryMd: c.summary ?? "", closedAt: c.fm.closed_at ?? null, ...(c.recap && { recapMd: c.recap.body, recapStatus: c.recap.attrs.status }) },
        meta,
      );
    }
    for (const s of c.scenes) {
      const scene = await storage.createScene(
        { campaignId: cid, chapter: c.fm.chapter, placeEntityId: s.attrs.place ? idOf.get(s.attrs.place)! : null, presentEntityIds: ids(s.attrs.present) },
        meta,
      );
      if (s.summary || s.attrs.logged_at || s.attrs.story_time) {
        await storage.updateScene(scene.id, { summaryMd: s.summary, loggedAt: s.attrs.logged_at ?? null, ...(s.attrs.story_time && { storyTime: s.attrs.story_time }) }, meta);
      }
      sceneIds.set(s.label, scene.id);
    }
  }

  for (const p of plan.passages) {
    const passage = await storage.createPassage({ campaignId: cid, bodyMd: p.body, sceneId: p.attrs.scene ? (sceneIds.get(p.attrs.scene) ?? null) : null, pinned: p.attrs.pinned }, meta);
    if (p.attrs.retired) await storage.updatePassage(passage.id, { retired: true }, meta);
  }

  for (const t of plan.threads) {
    const thread = await storage.createThread({ campaignId: cid, title: t.title, bodyMd: t.body, tags: t.attrs.tags, openedChapter: t.attrs.opened ?? null }, meta);
    if (t.attrs.state !== "open" || t.attrs.resolved !== undefined) {
      await storage.updateThread(thread.id, { state: t.attrs.state, resolvedChapter: t.attrs.resolved ?? null }, meta);
    }
  }

  const updateIds = new Map<number, string>();
  const later: { id: string; ref: number }[] = [];
  for (const { fm, body } of [...plan.log].sort((a, b) => a.fm.seq - b.fm.seq)) {
    const c = fm.conflicts_with;
    let conflictsWith: ConflictRef | null = null;
    if (c && "section" in c) {
      const [slug, key] = c.section.split("#") as [string, string];
      conflictsWith = { type: "section", id: await sectionId(slug, key, c.layer) };
    } else if (c && updateIds.has(c.update)) conflictsWith = { type: "update", id: updateIds.get(c.update)! };
    const u = await storage.createUpdate(
      {
        campaignId: cid,
        entityIds: ids(fm.entities),
        tags: fm.tags,
        type: fm.type,
        severity: fm.severity,
        status: fm.status,
        storyTime: fm.story_time ?? null,
        chapter: fm.chapter ?? null,
        sceneId: fm.scene ? sceneIds.get(fm.scene)! : null,
        bodyMd: body,
        supersedesId: fm.supersedes !== undefined ? (updateIds.get(fm.supersedes) ?? null) : null,
        conflictsWith,
        knows: ids(fm.knows),
      },
      { ...meta, author: fm.author },
    );
    updateIds.set(fm.seq, u.id);
    if (c && "update" in c && !conflictsWith) later.push({ id: u.id, ref: c.update });
  }
  for (const l of later) await storage.updateUpdate(l.id, { conflictsWith: { type: "update", id: updateIds.get(l.ref)! } }, meta);

  await applyTimeline(storage, plan.timeline, { worldId: world.id, campaignId: cid }, idOf, meta);
  for (const { fm, body } of plan.gm) await storage.createGmNote({ campaignId: cid, kind: fm.kind, key: fm.key, bodyMd: body, data: fm.data ?? null }, meta);

  return { world, campaign: (await storage.getCampaign(cid))! };
}

/** True when `files` hold a campaign export (so an upload can be routed to the right import). */
export function isCampaignExport(files: Files): boolean {
  return [...files.keys()].some((p) => p === CAMPAIGN_FILE || /^campaigns\/[^/]+\/campaign\.md$/.test(p));
}
