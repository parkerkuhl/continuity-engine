/**
 * The Continuity Engine MCP server: every tool in SPEC "MCP tools". Tools call the rules engine only.
 * Each result is compact Markdown for Claude plus a small JSON status; refusals come back as errors
 * whose text says how to fix the call.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import {
  ApprovalMode,
  CampaignSettings,
  Depth,
  EntityType,
  GmNoteKind,
  PASSAGE_WORDS,
  PcSheetData,
  RulesEngine,
  SeverityPolicy,
  Severity,
  Source,
  UpdateType,
  Visibility,
  renderLoadGuide,
  type Refusal,
  type Result,
  findVoiceSection,
  voiceCardIssues,
  ruleTargets,
} from "@continuity/core";
import { z } from "zod";
import * as md from "./render";
import { briefProblems, renderBrief, renderWritten, sceneInput, sceneLength, SceneVoice, type SceneBrief, type SceneWriter } from "./scene-writer";

export const VERSION = "0.1.0";

type Status = Record<string, unknown>;

// No structuredContent: Claude's clients (claude.ai, Desktop, Code) hand the model structuredContent instead of
// the text blocks when both are present, which hid every Markdown reply (Before you write included) from the GM.
// The JSON status rides along as the second text block (SPEC "Tools": Markdown plus a small JSON status).
function reply(text: string, status: Status): CallToolResult {
  return { content: [{ type: "text", text }, { type: "text", text: JSON.stringify({ ok: true, ...status }) }] };
}

function refused(r: Refusal): CallToolResult {
  return {
    isError: true,
    content: [{ type: "text", text: md.refusalText(r) }, { type: "text", text: JSON.stringify({ ok: false, rule: r.rule, ref: r.ref ?? null }) }],
  };
}

/** After a write to a character page: what to tighten in its voice card, if anything (SPEC "Voice cards"). */
function voiceCardNote(page: { type: string; sections: { key: string; visibility?: string; bodyMd: string }[] }): string {
  if (page.type !== "character") return "";
  const issues = voiceCardIssues(findVoiceSection(page.sections)?.bodyMd ?? "");
  return issues.length ? `\n\nVoice card to tighten (${issues.join("; ")}). ${md.VOICE_CARD_FORMAT}` : "";
}

const kebab = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
const sectionInput = z.object({
  heading: z.string().min(1),
  body: z.string(),
  key: kebab.optional().describe("defaults to the heading in kebab-case"),
  visibility: Visibility.optional().describe("secret sections are hidden in player view"),
});
const campaignId = z.string().describe("campaign_id from list_worlds or create_campaign");

export interface ServerOptions {
  /** Remote (streamable HTTP) servers are rebuilt per request, so open sessions are looked up in storage. */
  stateless?: boolean;
  /** Writes scene prose with another model (`write_scene`). The tool exists only when this is given. */
  writer?: SceneWriter;
}

export function createServer(engine: RulesEngine, opts: ServerOptions = {}): McpServer {
  const server = new McpServer({ name: "continuity-engine", version: VERSION });
  /** The open session for each campaign in this server process (open_campaign sets it). */
  const sessions = new Map<string, string>();

  /**
   * The open session for a tool call. A local (stdio) server remembers the sessions open_campaign opened.
   * A remote server is stateless (each HTTP request may land on a new instance), so it falls back to the
   * campaign's open session in storage, or, with no campaign_id, the most recently opened one among the
   * account's campaigns.
   */
  const session = async (cid: string | undefined): Promise<Result<string>> => {
    if (cid) {
      const s = sessions.get(cid) ?? (opts.stateless ? (await engine.storage.getOpenSession(cid))?.id : undefined);
      return s ? { ok: true, value: s } : { ok: false, refusal: { rule: "not_found", message: `No open session for campaign ${cid}. Call open_campaign with this campaign_id first.` } };
    }
    if (sessions.size === 1) return { ok: true, value: [...sessions.values()][0]! };
    if (opts.stateless && sessions.size === 0) {
      let latest: { id: string; openedAt: string } | null = null;
      for (const { campaigns } of await engine.listWorlds()) {
        for (const c of campaigns) {
          const open = await engine.storage.getOpenSession(c.id);
          if (open && (!latest || open.openedAt > latest.openedAt)) latest = open;
        }
      }
      if (latest) return { ok: true, value: latest.id };
    }
    return {
      ok: false,
      refusal: {
        rule: "not_found",
        message: sessions.size ? "More than one campaign is open; pass campaign_id." : "No campaign is open. Call open_campaign first (it must be the first call of every chat).",
      },
    };
  };

  /** The open campaign of this world, if one is open (canon gaps then also ask for a To the PC line). */
  const openCampaignOf = async (worldId: string): Promise<string | null> => {
    const s = await session(undefined);
    if (!s.ok) return null;
    const c = await engine.sessionCampaign(s.value);
    return c.ok && c.value.worldId === worldId ? c.value.id : null;
  };

  const guard = (fn: () => Promise<CallToolResult>) => async () => {
    try {
      return await fn();
    } catch (e) {
      return refused({ rule: "invalid", message: (e as Error).message });
    }
  };

  // ---------------- setup and worldbuilding ----------------

  server.registerTool(
    "list_worlds",
    { title: "List worlds", description: "Lists every world and its campaigns with their ids. Call it to find a campaign_id before open_campaign.", inputSchema: {} },
    () =>
      guard(async () => {
        const rows = await engine.listWorlds();
        return reply(md.renderWorlds(rows), { worlds: rows.map((r) => ({ world_id: r.world.id, name: r.world.name, campaigns: r.campaigns.map((c) => ({ campaign_id: c.id, name: c.name })) })) });
      })(),
  );

  server.registerTool(
    "create_world",
    {
      title: "Create world",
      description: "Creates an empty world. The worldbuilding prompt runs the interview; this tool asks nothing itself.",
      inputSchema: {
        name: z.string().min(1),
        pitch: z.string().default(""),
        depth: Depth,
        approval_mode: ApprovalMode.describe("default approval mode for AI writes in this world, pages you draft included"),
        as_of: z.string().optional().describe("the in-story moment the world starts at, if already known"),
      },
    },
    (a) =>
      guard(async () => {
        const r = await engine.createWorld({ name: a.name, pitch: a.pitch, depth: a.depth, approvalMode: a.approval_mode, ...(a.as_of && { asOf: a.as_of }) });
        if (!r.ok) return refused(r.refusal);
        const guide = renderLoadGuide(r.value, []);
        return reply(`World "${r.value.name}" created (world_id: ${r.value.id}).\n\n${stripFrontMatter(guide)}`, { world_id: r.value.id, status: "confirmed" });
      })(),
  );

  server.registerTool(
    "update_world",
    {
      title: "Update world",
      description: "Changes a world's own fields while building it: the as-of moment (interview step 9, where new campaigns start), name, pitch or default approval mode. Only the fields you pass change.",
      inputSchema: {
        world_id: z.string(),
        name: z.string().min(1).optional(),
        pitch: z.string().optional(),
        approval_mode: ApprovalMode.optional(),
        as_of: z.string().optional().describe("the in-story moment; an empty string clears it"),
      },
    },
    (a) =>
      guard(async () => {
        const r = await engine.updateWorld({
          worldId: a.world_id,
          ...(a.name !== undefined && { name: a.name }),
          ...(a.pitch !== undefined && { pitch: a.pitch }),
          ...(a.approval_mode && { approvalMode: a.approval_mode }),
          ...(a.as_of !== undefined && { asOf: a.as_of }),
        });
        if (!r.ok) return refused(r.refusal);
        return reply(md.renderWorldUpdated(r.value), { world_id: r.value.id, status: "confirmed" });
      })(),
  );

  server.registerTool(
    "create_entity",
    {
      title: "Create entity",
      description: "Creates a wiki page (character, place, faction, ...). Refused if the name or an alias already names an entity; the match is returned so you can use it instead. A character's \"To the PC\" line is the section key `to-the-pc`.",
      inputSchema: {
        world_id: z.string(),
        campaign_id: z.string().optional().describe("set only for a page that exists in one campaign"),
        type: EntityType,
        name: z.string().min(1),
        aliases: z.array(z.string()).default([]),
        source: Source.describe("canon, ruling, invention, or unverified (drafted from an established setting)"),
        summary: z.string().default("").describe("the short current-state block read first"),
        sections: z.array(sectionInput).default([]),
        facts: z.record(z.string(), z.string().nullable()).optional().describe("quick facts by field, e.g. {\"age\": \"40\", \"home\": \"Volantis\", \"status\": \"alive\"}. Character: age, home (a page), faction (a page), status (alive, dead, missing, unknown), stance (ally, rival, neutral). Place: region, ruler (pages), population. Faction: leader, base (pages). Item: holder (a page). Event: when, where (a page). Name pages by name or slug; null clears a fact"),
        parent: z.string().optional().describe("the page this one sits inside, by name or slug (a tavern inside its city, a guild inside its faction)"),
      },
    },
    (a) =>
      guard(async () => {
        const r = await engine.createEntity({
          worldId: a.world_id,
          campaignId: a.campaign_id ?? null,
          type: a.type,
          name: a.name,
          aliases: a.aliases,
          source: a.source,
          summary: a.summary,
          sections: a.sections.map((s) => ({ heading: s.heading, body: s.body, ...(s.key && { key: s.key }), ...(s.visibility && { visibility: s.visibility }) })),
          ...(a.facts && { facts: a.facts }),
          ...(a.parent && { parent: a.parent }),
        });
        if (!r.ok) return refused(r.refusal);
        const note =
          r.value.status === "proposed"
            ? `Stored as **proposed** (entity_id: ${r.value.id}): a draft until the user approves it in the web app. Show it to them; revise with edit_entity if they ask.`
            : `Stored as **confirmed** (entity_id: ${r.value.id}).`;
        const gaps = await engine.canonGapsOf(r.value.id, a.campaign_id ?? (await openCampaignOf(a.world_id)));
        return reply(md.renderStoredPage(r.value, note + voiceCardNote(r.value)) + md.renderCanonGaps(gaps), { entity_id: r.value.id, slug: r.value.slug, status: r.value.status });
      })(),
  );

  server.registerTool(
    "edit_entity",
    {
      title: "Edit entity",
      description:
        "Edits a page's summary, sections, quick facts or source. During play, read the entity this session first (get_context or read_entity), and pass knows when the PC doesn't know the new text: a public section's change is then stored as a secret section (key <key>-secret) known to those characters, until log_scene secrets_learned names the PC. While building a world (no campaign open), pass world_id instead. Sections the user edited are locked: log an update with proposes_section instead.",
      inputSchema: {
        entity: z.string().describe("entity id, slug, name or alias"),
        campaign_id: z.string().optional(),
        world_id: z.string().optional().describe("while building the world, with no campaign open; edits the world page"),
        summary: z.string().optional(),
        source: z.enum(["canon", "invention", "unverified"]).optional().describe("e.g. canon once the user confirms an unverified page"),
        sections: z.array(z.object({ key: kebab, heading: z.string().optional(), body: z.string().optional(), visibility: Visibility.optional() })).default([]),
        facts: z.record(z.string(), z.string().nullable()).optional().describe("quick facts by field, e.g. {\"age\": \"40\", \"home\": \"Volantis\", \"status\": \"alive\"}. Character: age, home (a page), faction (a page), status (alive, dead, missing, unknown), stance (ally, rival, neutral). Place: region, ruler (pages), population. Faction: leader, base (pages). Item: holder (a page). Event: when, where (a page). Name pages by name or slug; null clears a fact. During play they go to this campaign; with knows and the PC not among them, they are stored as secret"),
        parent: z.string().nullable().optional().describe("the page this one sits inside, by name or slug (a tavern inside its city); null takes it out of its parent"),
        knows: z
          .array(z.string())
          .optional()
          .describe("during play: characters who know the new text. Without the PC, a public section's change becomes a secret section; leave out when everyone could know it"),
      },
    },
    (a) =>
      guard(async () => {
        let where: { sessionId: string } | { worldId: string };
        if (a.world_id && !a.campaign_id) where = { worldId: a.world_id };
        else {
          const s = await session(a.campaign_id);
          if (!s.ok) return refused(s.refusal);
          where = { sessionId: s.value };
        }
        const r = await engine.editEntity({
          ...where,
          entity: a.entity,
          ...(a.summary !== undefined && { summary: a.summary }),
          ...(a.source && { source: a.source }),
          sections: a.sections,
          ...(a.knows && { knows: a.knows }),
          ...(a.facts && { facts: a.facts }),
          ...(a.parent !== undefined && { parent: a.parent }),
        });
        if (!r.ok) return refused(r.refusal);
        const note =
          r.value.status === "proposed"
            ? "Stored; the page is **proposed** until the user approves it in the web app (logged in the changelog)."
            : "Stored as **confirmed** (logged in the changelog).";
        const sc = "sessionId" in where ? await engine.sessionCampaign(where.sessionId) : null;
        const gaps = await engine.canonGapsOf(r.value.id, sc?.ok ? sc.value.id : null);
        return reply(md.renderStoredPage(r.value, note + voiceCardNote(r.value)) + md.renderCanonGaps(gaps), { entity_id: r.value.id, status: r.value.status });
      })(),
  );

  server.registerTool(
    "import_document",
    {
      title: "Import document",
      description: "Checks your split of an uploaded file against the wiki and reports likely duplicates and disagreements. Nothing is written until confirm_import, so show the user the summary first.",
      inputSchema: {
        world_id: z.string(),
        title: z.string(),
        entities: z.array(
          z.object({ type: EntityType, name: z.string().min(1), aliases: z.array(z.string()).default([]), summary: z.string().default(""), sections: z.array(sectionInput).default([]) }),
        ),
      },
    },
    (a) =>
      guard(async () => {
        const r = await engine.importDocument({
          worldId: a.world_id,
          title: a.title,
          entities: a.entities.map((e) => ({ ...e, sections: e.sections.map((s) => ({ heading: s.heading, body: s.body, ...(s.key && { key: s.key }), ...(s.visibility && { visibility: s.visibility }) })) })),
        });
        if (!r.ok) return refused(r.refusal);
        return reply(md.renderImport(r.value), { import_id: r.value.importId, items: r.value.items.length, duplicates: r.value.items.filter((i) => i.duplicateOf).length, status: "pending" });
      })(),
  );

  server.registerTool(
    "confirm_import",
    {
      title: "Confirm import",
      description: "Writes the import items the user accepted, as canon. Pass their indexes from import_document.",
      inputSchema: { import_id: z.string(), accepted: z.array(z.number().int().min(0)) },
    },
    (a) =>
      guard(async () => {
        const r = await engine.confirmImport({ importId: a.import_id, accept: a.accepted });
        if (!r.ok) return refused(r.refusal);
        const lines = [
          `Created ${r.value.created.length} page(s) as **confirmed** canon:`,
          ...r.value.created.map((p) => `- ${p.name} (${p.slug}, entity_id: ${p.id})`),
          ...r.value.refused.map((x) => `- Item ${x.index} **refused**: ${x.refusal.message}`),
        ];
        return reply(lines.join("\n"), { created: r.value.created.map((p) => p.id), refused: r.value.refused.map((x) => x.index), status: "confirmed" });
      })(),
  );

  server.registerTool(
    "create_campaign",
    {
      title: "Create campaign",
      description: "Creates a campaign on a world with the intake answers as settings. Then set_voice_anchor during intake, and open_campaign to play.",
      inputSchema: {
        world_id: z.string(),
        name: z.string().min(1),
        settings: CampaignSettings.default({}),
        approval_mode: ApprovalMode.optional().describe("defaults to the world's"),
        severity_policy: SeverityPolicy.optional().describe("for mixed mode; default minor: autopilot, major: batch"),
      },
    },
    (a) =>
      guard(async () => {
        const r = await engine.createCampaign({
          worldId: a.world_id,
          name: a.name,
          settings: a.settings,
          ...(a.approval_mode && { approvalMode: a.approval_mode }),
          ...(a.severity_policy && { severityPolicy: a.severity_policy }),
        });
        if (!r.ok) return refused(r.refusal);
        return reply(`Campaign "${r.value.name}" created (campaign_id: ${r.value.id}). Approval: ${r.value.approvalMode}.`, { campaign_id: r.value.id, status: "confirmed" });
      })(),
  );

  server.registerTool(
    "set_voice_anchor",
    {
      title: "Set voice anchor",
      description: "Stores the narration voice during intake. After play starts, voice changes go through record_ruling with kind voice.",
      inputSchema: { campaign_id: campaignId, sample: z.string().min(1).describe("verbatim sample"), profile: z.string(), interior_level: z.string(), avoid_list: z.array(z.string()).default([]) },
    },
    (a) =>
      guard(async () => {
        const r = await engine.setVoiceAnchor({ campaignId: a.campaign_id, sample: a.sample, profile: a.profile, interiorLevel: a.interior_level, avoidList: a.avoid_list });
        if (!r.ok) return refused(r.refusal);
        return reply(`Voice anchor stored as **confirmed**.\n\n> ${r.value.sampleVerbatim.replace(/\n/g, "\n> ")}`, { status: "confirmed" });
      })(),
  );

  // ---------------- play ----------------

  server.registerTool(
    "open_campaign",
    {
      title: "Open campaign",
      description: "Must be the first call of every chat. Opens a session and returns settings, voice anchor, PC sheet, threads, rulings, this chapter's scenes, and what the user changed since last session, which overrides your memory of the chat.",
      inputSchema: { campaign_id: campaignId },
    },
    (a) =>
      guard(async () => {
        const r = await engine.openCampaign(a.campaign_id);
        if (!r.ok) return refused(r.refusal);
        sessions.set(a.campaign_id, r.value.session.id);
        const entities = await engine.storage.listEntities(r.value.world.id, { campaignId: a.campaign_id });
        const guide = stripFrontMatter(renderLoadGuide(r.value.world, entities));
        return reply(md.renderOpened(r.value, guide), {
          session_id: r.value.session.id,
          chapter: r.value.campaign.currentChapter,
          changes: r.value.changes.reduce((n, g) => n + g.changes.length, 0),
          unlogged_scene: r.value.unloggedScene ? r.value.unloggedScene.id : null,
        });
      })(),
  );

  server.registerTool(
    "get_context",
    {
      title: "Get context",
      description: "Call before each scene with everyone present, the place and the threads in play. Returns where the story left off (the last logged scenes), open threads tagged with anyone or anywhere in the scene, when each character was last with the PC, continuity checks, summaries, updates, what each character knows, rulings and the voice sample to write this scene against, ranked by precedence, and marks each entity as read. Pages you already had in full earlier in this chat come back short: the summary and this chat's updates.",
      inputSchema: {
        campaign_id: campaignId,
        present: z.array(z.string()).describe("names, aliases or slugs"),
        place: z.string().optional(),
        threads: z.array(z.string()).default([]).describe("titles (or a few words of a title) of threads in play; threads tagged with anyone present come back on their own"),
        full: z.boolean().default(false).describe("true sends every page in full, even ones you already had in full earlier in this chat"),
      },
    },
    (a) =>
      guard(async () => {
        const s = await session(a.campaign_id);
        if (!s.ok) return refused(s.refusal);
        const r = await engine.getContext({ sessionId: s.value, present: a.present, ...(a.place && { place: a.place }), threads: a.threads, full: a.full });
        if (!r.ok) return refused(r.refusal);
        const text = md.renderContext(r.value);
        return reply(text, { scene_id: r.value.scene.id, read: r.value.entities.map((e) => e.entity.slug), warnings: r.value.warnings });
      })(),
  );

  server.registerTool(
    "refresh_voice",
    {
      title: "Refresh voice",
      description: "Call every third reply inside a scene that runs long. Returns the Before you write block for the scene in progress (voice sample, voice cards of those present, facts to honor, phrases to avoid) without starting a new scene or changing anything.",
      inputSchema: { campaign_id: campaignId },
    },
    (a) =>
      guard(async () => {
        const s = await session(a.campaign_id);
        if (!s.ok) return refused(s.refusal);
        const r = await engine.refreshVoice({ sessionId: s.value });
        if (!r.ok) return refused(r.refusal);
        return reply(md.renderRefresh(r.value), { scene_id: r.value.scene?.id ?? null });
      })(),
  );

  server.registerTool(
    "read_entity",
    {
      title: "Read entity",
      description: "Reads a full page and marks it read. Call it the first time a character, place or faction appears this session and wasn't in get_context. Use view player for (OOC) ledger or canon answers.",
      inputSchema: { entity: z.string().describe("entity id, slug, name or alias"), campaign_id: z.string().optional(), view: z.enum(["gm", "player"]).default("gm") },
    },
    (a) =>
      guard(async () => {
        const s = await session(a.campaign_id);
        if (!s.ok) return refused(s.refusal);
        const r = await engine.readEntity({ sessionId: s.value, ref: a.entity });
        if (!r.ok) return refused(r.refusal);
        const campaign = await engine.sessionCampaign(s.value);
        const pcKnows = new Set<string>();
        if (a.view === "player" && campaign.ok) {
          const pc = await engine.pcEntity(campaign.value);
          if (pc) {
            for (const i of r.value.context.items) if (i.kind === "update" && (await engine.storage.listKnowers("update", i.update.id)).includes(pc.id)) pcKnows.add(i.update.id);
            for (const s of r.value.page.sections) if (s.visibility === "secret" && (await engine.storage.listKnowers("section", s.id)).includes(pc.id)) pcKnows.add(s.id);
          }
        }
        return reply(md.renderEntity(r.value.page, r.value.context, a.view, pcKnows), { entity_id: r.value.page.id, slug: r.value.page.slug, view: a.view });
      })(),
  );

  server.registerTool(
    "amend_log",
    {
      title: "Amend log",
      description:
        "Fix your own logging mistakes from this session: retract updates you logged by mistake (a wrong fact, the wrong page), or correct the last logged scene's summary, present, place or story time. Older entries and the user's own are refused: log an update with supersedes instead, or ask the user.",
      inputSchema: {
        campaign_id: z.string().optional(),
        retract: z.array(z.object({ seq: z.number().int().positive(), reason: z.string().min(1) })).default([]).describe("updates to take back, by number, each with why"),
        scene: z
          .object({ summary: z.string().optional(), present: z.array(z.string()).optional(), place: z.string().nullable().optional(), story_time: z.string().nullable().optional() })
          .optional()
          .describe("corrections to the last logged scene"),
      },
    },
    (a) =>
      guard(async () => {
        const s = await session(a.campaign_id);
        if (!s.ok) return refused(s.refusal);
        const r = await engine.amendLog({
          sessionId: s.value,
          retract: a.retract,
          ...(a.scene && {
            scene: {
              ...(a.scene.summary !== undefined && { summary: a.scene.summary }),
              ...(a.scene.present && { present: a.scene.present }),
              ...(a.scene.place !== undefined && { place: a.scene.place }),
              ...(a.scene.story_time !== undefined && { storyTime: a.scene.story_time }),
            },
          }),
        });
        if (!r.ok) return refused(r.refusal);
        return reply(md.renderAmended(r.value), { retracted: r.value.retracted.map((u) => u.seq), restored: r.value.restored.map((u) => u.seq), scene_id: r.value.scene?.id ?? null });
      })(),
  );

  server.registerTool(
    "who_knows",
    {
      title: "Who knows",
      description:
        "Before a character reveals, hides, lies about or acts on something secret: lists the secret sections, secret quick facts and updates about a page, with who knows each. Pass character to see what that character knows and doesn't; about narrows to items naming those words. Marks the page as read.",
      inputSchema: {
        campaign_id: z.string().optional(),
        subject: z.string().describe("the page the secret is about: id, slug, name or alias"),
        character: z.string().optional().describe("the character whose knowledge you're checking"),
        about: z.string().optional().describe("a few words to narrow the items, e.g. \"mother Maegyr\""),
      },
    },
    (a) =>
      guard(async () => {
        const s = await session(a.campaign_id);
        if (!s.ok) return refused(s.refusal);
        const r = await engine.whoKnows({ sessionId: s.value, subject: a.subject, ...(a.character && { character: a.character }), ...(a.about && { about: a.about }) });
        if (!r.ok) return refused(r.refusal);
        return reply(md.renderWhoKnows(r.value), { subject: r.value.subject.slug, character: r.value.character?.slug ?? null, items: r.value.items.length });
      })(),
  );

  server.registerTool(
    "search_wiki",
    {
      title: "Search wiki",
      description: "Full-text search over names, aliases, summaries and sections. Returns one line per match. Use view player when answering the player out of character.",
      inputSchema: { query: z.string().min(1), type: EntityType.optional(), campaign_id: z.string().optional(), view: z.enum(["gm", "player"]).default("gm") },
    },
    (a) =>
      guard(async () => {
        const s = await session(a.campaign_id);
        if (!s.ok) return refused(s.refusal);
        const r = await engine.searchWiki({ sessionId: s.value, query: a.query, view: a.view, ...(a.type && { type: a.type }) });
        if (!r.ok) return refused(r.refusal);
        return reply(md.renderSearch(r.value, a.query), { matches: r.value.map((h) => h.entity.slug) });
      })(),
  );

  server.registerTool(
    "log_scene",
    {
      title: "Log scene",
      description: "Call when a scene ends: a summary plus one update per change, inventions included. Tag every entity, set severity, list who knows. Each update is stored or refused on its own; check the statuses.",
      inputSchema: {
        campaign_id: campaignId,
        summary: z.string().min(1),
        present: z.array(z.string()),
        place: z.string().optional(),
        updates: z
          .array(
            z.object({
              entities: z.array(z.string()).default([]),
              tags: z.array(z.string()).default([]).describe("ch-NN time tags or entity names/slugs"),
              type: UpdateType,
              severity: Severity,
              body: z.string().min(1),
              story_time: z.string().optional(),
              supersedes: z.number().int().positive().optional().describe("seq of the update this replaces"),
              knows: z.array(z.string()).default([]).describe("everyone who knows this; include the PC if they do"),
              proposes_section: z.object({ entity: z.string(), key: kebab }).optional().describe("for a change to a section the user locked"),
            }),
          )
          .default([]),
        thread_changes: z
          .array(z.object({ thread: z.string().optional().describe("id or title of an existing thread; omit to open one"), title: z.string().optional(), body: z.string().optional(), state: z.enum(["open", "resolved"]).optional(), tags: z.array(kebab).optional() }))
          .default([]),
        pc_changes: PcSheetData.passthrough().optional().describe("fields to merge into the PC sheet: name, stats, health, stress, inventory, bonds, trackers, flaw_notes"),
        secrets_learned: z
          .array(
            z.object({
              entity: z.string().optional().describe("the page the secret is on"),
              section: kebab.optional().describe("key of the secret section"),
              fact: kebab.optional().describe("or: the field of a secret quick fact on that page (e.g. faction), instead of section"),
              timeline_entry: z.string().optional().describe("or: the id of a secret timeline entry (from read_timeline), instead of entity and section"),
              by: z.array(z.string()).min(1).describe("who learned it; include the PC if they did"),
            }),
          )
          .default([])
          .describe("secret sections, secret quick facts or secret timeline entries someone learned this scene; the PC learning one shows it in the player view"),
        story_time: z.string().optional().describe("when this scene happens in the story, e.g. \"dusk, 3rd day after the siege\"; moves the story's now, and updates without their own story_time take it"),
        prose: z
          .string()
          .max(60000)
          .optional()
          .describe("the scene's whole narration, every reply of it word for word as you posted it (your replies only), for the prose check: the server counts stock phrases, avoid-list phrases, prose patterns, hits against each voice rule and wording copied from the sample or favorites, and stores only the counts"),
        slips: z
          .array(z.string())
          .default([])
          .describe("short ids of the voice rules your own audit of this scene found broken (one entry per broken rule); counted so rules that keep slipping come back first in the next Before you write block"),
        voice_check: z
          .array(z.object({ speaker: z.string().describe("a character who spoke in the scene"), fixed: z.string().describe("what you changed in their lines after checking them against their voice card, or \"nothing\"") }))
          .default([])
          .describe("your draft check, one entry per character (not the PC) who spoke: you read their lines against their voice card before posting. Characters in the scene with a card you leave out are flagged"),
        next: z
          .object({ present: z.array(z.string()), place: z.string().optional(), threads: z.array(z.string()).default([]) })
          .optional()
          .describe("the next scene, if you know it: returns its get_context in the same call, so you don't need a separate get_context"),
      },
    },
    (a) =>
      guard(async () => {
        const s = await session(a.campaign_id);
        if (!s.ok) return refused(s.refusal);
        const r = await engine.logScene({
          sessionId: s.value,
          summary: a.summary,
          present: a.present,
          ...(a.place && { place: a.place }),
          updates: a.updates,
          threadChanges: a.thread_changes,
          ...(a.pc_changes && { pcChanges: a.pc_changes }),
          secretsLearned: a.secrets_learned,
          ...(a.story_time && { storyTime: a.story_time }),
          ...(a.prose && { prose: a.prose }),
          ...(a.slips.length && { slips: a.slips }),
          ...(a.voice_check.length && { voiceCheck: a.voice_check }),
        });
        if (!r.ok) return refused(r.refusal);
        let text = md.renderLogged(r.value, { reanchor: !a.next });
        let nextScene: string | null = null;
        if (a.next) {
          const n = await engine.getContext({ sessionId: s.value, present: a.next.present, ...(a.next.place && { place: a.next.place }), threads: a.next.threads });
          text += n.ok ? `\n\n---\n\n${md.renderContext(n.value)}` : `\n\nNext scene's context wasn't loaded: ${md.refusalText(n.refusal)} Call get_context before narrating.`;
          nextScene = n.ok ? n.value.scene.id : null;
        }
        return reply(text, {
          next_scene_id: nextScene,
          scene_id: r.value.scene.id,
          updates: r.value.results.map((x) => (x.ok ? { seq: x.update.seq, status: x.status } : { status: "refused", rule: x.refusal.rule })),
          voice_audit_due: r.value.voiceAuditDue,
          ...(r.value.voiceStats && { prose_check: { words: r.value.voiceStats.words, tells_per_1k: r.value.voiceStats.tellsPer1k, copied: r.value.voiceStats.copied.length } }),
        });
      })(),
  );

  server.registerTool(
    "close_chapter",
    {
      title: "Close chapter",
      description:
        "Call at chapter end with a recap for the next chat. Returns a checklist (summaries to refresh, clocks to advance, voice audit); work through it with edit_entity and gm_write, then tell the user to start a new chat for the next chapter.",
      inputSchema: {
        campaign_id: campaignId,
        title: z.string().min(1),
        summary: z.string().min(1).describe("one paragraph for the chapter list"),
        recap: z
          .string()
          .optional()
          .describe(
            "what the next chat starts from, in Markdown: what happened, where each recurring character stands now, open threads and promises, and a tone note. Only what the PC knows; secrets stay in GM notes. The user may approve or edit it in the web app.",
          ),
      },
    },
    (a) =>
      guard(async () => {
        const s = await session(a.campaign_id);
        if (!s.ok) return refused(s.refusal);
        const r = await engine.closeChapter({ sessionId: s.value, title: a.title, summary: a.summary, ...(a.recap !== undefined && { recap: a.recap }) });
        if (!r.ok) return refused(r.refusal);
        return reply(md.renderChapterClosed(r.value), {
          chapter: r.value.chapter.number,
          status: "confirmed",
          recap: r.value.chapter.recapStatus,
          next_chapter: r.value.nextChapter,
          voice_audit_due: r.value.voiceAuditDue,
        });
      })(),
  );

  server.registerTool(
    "save_passage",
    {
      title: "Save favorite passage",
      description: `On (OOC) favorite: saves a passage of your narration the user liked as a style example (by default your last narration, trimmed to the part they liked, at most ${PASSAGE_WORDS} words). Two or three favorites come back in every Before you write block.`,
      inputSchema: { campaign_id: campaignId, passage: z.string().min(1).describe("the passage word for word as you posted it") },
    },
    (a) =>
      guard(async () => {
        const s = await session(a.campaign_id);
        if (!s.ok) return refused(s.refusal);
        const r = await engine.savePassage({ sessionId: s.value, passage: a.passage });
        if (!r.ok) return refused(r.refusal);
        return reply(md.renderPassageSaved(r.value), { passage_id: r.value.passage.id, existing: r.value.existing, favorites: r.value.total });
      })(),
  );

  server.registerTool(
    "update_campaign",
    {
      title: "Update campaign",
      description: "Stores the PC sheet at character creation, the story's as-of moment, or a settings change the user asks for with (OOC) settings. Fields are merged into what is stored. Changes during a scene go in log_scene's pc_changes instead.",
      inputSchema: {
        campaign_id: campaignId,
        settings: CampaignSettings.optional().describe("settings fields to change: genre, tone, difficulty, length, pacing, dice, turn_length, lines, veils, tells (\"off\" drops the built-in stock-phrase list from the phrases to avoid)"),
        as_of: z.string().optional().describe("the story's current moment, for the era rule"),
        pc_sheet: PcSheetData.passthrough().optional().describe("PC sheet fields to set: name, stats, health, stress, inventory, bonds, trackers, flaw_notes"),
      },
    },
    (a) =>
      guard(async () => {
        const s = await session(a.campaign_id);
        if (!s.ok) return refused(s.refusal);
        const r = await engine.updateCampaign({
          sessionId: s.value,
          ...(a.settings && { settings: a.settings }),
          ...(a.as_of !== undefined && { asOf: a.as_of }),
          ...(a.pc_sheet && { pcSheet: a.pc_sheet }),
        });
        if (!r.ok) return refused(r.refusal);
        return reply(md.renderCampaignUpdated(r.value.campaign, r.value.pcSheet), { campaign_id: r.value.campaign.id, status: "confirmed" });
      })(),
  );

  const rulingKind = z.enum(["canon", "voice", "character_inner_life", "play"]);
  const prosePattern = z.enum(["not_x_but_y", "simile_rider", "list_of_three", "one_line_paragraphs", "same_openings", "question_ending", "tidy_ending"]);
  const rulingFields = {
    rule: z.string().max(400).optional().describe("the rule as you will apply it: one short, plain instruction (e.g. \"End scenes on an action or an interruption, not a tidy image.\"). This is what you are shown from now on"),
    about: z.array(z.string()).optional().describe("pages the ruling is about (slug, name or alias): it then shows with those pages in get_context instead of in the general list"),
    watch: z.array(z.string()).optional().describe("literal words or phrases the prose check should count against this rule (e.g. [\"bread\", \"flour\"] for a rule to use bread rarely)"),
    patterns: z.array(prosePattern).optional().describe("prose patterns the prose check should count against this rule, on top of those its wording implies"),
  };

  server.registerTool(
    "record_ruling",
    {
      title: "Record ruling",
      description:
        "Call when the user makes a ruling in play. Store their words verbatim in text and the rule you will follow in rule. If it restates or overrides an earlier ruling, pass that ruling's short id in replaces so the old one is retired. Rulings take top precedence.",
      inputSchema: {
        campaign_id: campaignId,
        text: z.string().min(1).describe("the user's exact words"),
        kind: rulingKind.default("canon").describe("canon (story facts), voice (how narration and dialogue read), character_inner_life, or play (how the table runs: dice, checks, OOC habits)"),
        ...rulingFields,
        replaces: z.array(z.string()).optional().describe("short ids (in brackets beside each ruling) of rulings this one restates or overrides; they are retired"),
      },
    },
    (a) =>
      guard(async () => {
        const s = await session(a.campaign_id);
        if (!s.ok) return refused(s.refusal);
        const r = await engine.recordRuling({ sessionId: s.value, text: a.text, kind: a.kind, rule: a.rule, replaces: a.replaces, about: a.about, watch: a.watch, patterns: a.patterns });
        if (!r.ok) return refused(r.refusal);
        return reply(md.renderRuling(r.value), { ruling_id: r.value.ruling.id, status: "confirmed" });
      })(),
  );

  server.registerTool(
    "edit_ruling",
    {
      title: "Edit ruling",
      description:
        "Only when the user asks (or agrees to your offer): reword a ruling's rule, change its kind or pages, set what the prose check watches for, retire it or bring it back, or merge other rulings into it with replaces. The user's words never change.",
      inputSchema: {
        campaign_id: campaignId,
        ruling: z.string().min(6).describe("the ruling's short id, as shown in brackets"),
        kind: rulingKind.optional(),
        ...rulingFields,
        retire: z.boolean().optional().describe("true retires it (no longer shown); false brings it back"),
        replaces: z.array(z.string()).optional().describe("short ids of rulings to merge into this one; they are retired"),
      },
    },
    (a) =>
      guard(async () => {
        const s = await session(a.campaign_id);
        if (!s.ok) return refused(s.refusal);
        const r = await engine.editRuling({ sessionId: s.value, ruling: a.ruling, kind: a.kind, rule: a.rule, about: a.about, watch: a.watch, patterns: a.patterns, retire: a.retire, replaces: a.replaces });
        if (!r.ok) return refused(r.refusal);
        return reply(md.renderRuling(r.value), { ruling_id: r.value.ruling.id, status: r.value.ruling.status });
      })(),
  );

  server.registerTool(
    "gm_read",
    { title: "GM read", description: "Reads the hidden story design, clocks, twists and endings. GM only.", inputSchema: { campaign_id: campaignId } },
    (a) =>
      guard(async () => {
        const s = await session(a.campaign_id);
        if (!s.ok) return refused(s.refusal);
        const r = await engine.gmRead({ sessionId: s.value });
        if (!r.ok) return refused(r.refusal);
        return reply(md.renderGmNotes(r.value), { notes: r.value.length });
      })(),
  );

  server.registerTool(
    "gm_write",
    {
      title: "GM write",
      description: "Creates or replaces a GM note (design, clock, twist, ending, setup, motif, agenda). Clocks need data {step, steps, advances_on}. An agenda is keyed by a character's slug: what they want and are doing off-screen; get_context shows it in GM ONLY while they are present. Every change is versioned.",
      inputSchema: { campaign_id: campaignId, kind: GmNoteKind, key: kebab, body: z.string(), data: z.record(z.string(), z.unknown()).optional() },
    },
    (a) =>
      guard(async () => {
        const s = await session(a.campaign_id);
        if (!s.ok) return refused(s.refusal);
        const r = await engine.gmWrite({ sessionId: s.value, kind: a.kind, key: a.key, body: a.body, ...(a.data && { data: a.data }) });
        if (!r.ok) return refused(r.refusal);
        return reply(`GM note ${r.value.kind}/${r.value.key} stored as **confirmed**.`, { note_id: r.value.id, status: "confirmed" });
      })(),
  );

  server.registerTool(
    "read_timeline",
    {
      title: "Read timeline",
      description:
        "Reads the world's history as ordered timeline entries, plus this campaign's own entries among them, each with its id. Secret entries come in the GM ONLY block. During play pass campaign_id; while building the world pass world_id.",
      inputSchema: { campaign_id: z.string().optional(), world_id: z.string().optional().describe("while building the world, with no campaign open") },
    },
    (a) =>
      guard(async () => {
        let where: { sessionId: string } | { worldId: string };
        if (a.world_id && !a.campaign_id) where = { worldId: a.world_id };
        else {
          const s = await session(a.campaign_id);
          if (!s.ok) return refused(s.refusal);
          where = { sessionId: s.value };
        }
        const r = await engine.readTimeline(where);
        if (!r.ok) return refused(r.refusal);
        const knows = new Map<string, string[]>();
        for (const t of r.value.entries.filter((x) => x.visibility === "secret")) knows.set(t.id, await engine.storage.listKnowers("timeline_entry", t.id));
        const names = new Map<string, string>();
        for (const id of new Set([...r.value.entries.flatMap((t) => t.entityIds), ...[...knows.values()].flat()])) {
          const e = await engine.storage.getEntity(id);
          if (e && (!e.campaignId || e.campaignId === r.value.campaign?.id)) names.set(id, e.slug);
        }
        return reply(md.renderTimeline(r.value, r.value.entries, names, knows), { entries: r.value.entries.length });
      })(),
  );

  server.registerTool(
    "write_timeline",
    {
      title: "Write timeline",
      description:
        "Adds, changes, moves or removes one timeline entry of in-world history. A secret entry stays out of the player view until the PC knows it: pass knows here, or name it in log_scene secrets_learned when the PC finds out. Without entry_id it adds one (title required; it goes last unless after is given). Pass after (an entry id, or \"start\") to place or move it. While building the world pass world_id: entries are the world's. During play pass campaign_id: new entries are this campaign's own history (an existing entry is changed where it lives). remove: true takes an entry off the timeline (kept in history). Story events during play belong in log_scene, not here.",
      inputSchema: {
        campaign_id: z.string().optional(),
        world_id: z.string().optional().describe("while building the world, with no campaign open"),
        entry_id: z.string().optional().describe("the entry to change, move or remove, from read_timeline"),
        when: z.string().optional().describe('free text, e.g. "Year 201" or "Before the Compact"'),
        title: z.string().optional().describe("what happened, in a few words"),
        body: z.string().optional().describe("detail in Markdown"),
        entities: z.array(z.string()).optional().describe("pages it concerns: ids, slugs, names or aliases (replaces the list)"),
        visibility: Visibility.optional().describe("secret hides it in the player view"),
        source: z.enum(["canon", "invention", "unverified"]).optional(),
        after: z.string().optional().describe('place it after this entry id, or "start" for first'),
        knows: z.array(z.string()).optional().describe("secret entries only: who in the story knows it (adds to the list); naming the PC shows it in the player view"),
        remove: z.boolean().optional().describe("true takes the entry off the timeline; false puts a removed entry back"),
      },
    },
    (a) =>
      guard(async () => {
        let where: { sessionId: string } | { worldId: string };
        if (a.world_id && !a.campaign_id) where = { worldId: a.world_id };
        else {
          const s = await session(a.campaign_id);
          if (!s.ok) return refused(s.refusal);
          where = { sessionId: s.value };
        }
        const { campaign_id: _c, world_id: _w, ...rest } = a;
        const r = await engine.writeTimeline({ ...where, ...rest });
        if (!r.ok) return refused(r.refusal);
        return reply(md.renderTimelineWritten(r.value), { entry_id: r.value.id, status: r.value.removed ? "removed" : "confirmed" });
      })(),
  );

  const { writer } = opts;
  if (writer) {
    server.registerTool(
      "write_scene",
      {
        title: "Write scene",
        description:
          "Has GLM plan, write and check a scene's prose from your brief; takes up to about three minutes and costs the user a few cents. You stay the game master: decide what happens, then pass it here instead of writing the narration yourself. Read the scene that comes back against the wiki, fix only wrong facts and what its check lists, and post the rest word for word. The writer sees every field and nothing else, so leave out any secret the viewpoint character doesn't know. With campaign_id (after get_context) the campaign's voice, voice rules, avoid list and the voice cards of everyone in present are added for you, and the scene is checked against them, and a brief that repeats a secret's wording is refused. The scene follows the campaign's turn_length unless you give target_words. Without a campaign, pass voice. After a voice check the user agreed with, pass its corrected lines in fixes. Saves nothing: call log_scene as usual when the scene ends.",
        inputSchema: { campaign_id: campaignId.optional(), voice: SceneVoice.optional().describe("needed without campaign_id; with it, replaces the campaign's own voice"), ...sceneInput },
      },
      ({ campaign_id, voice: given, target_words, ...scene }) =>
        guard(async () => {
          let voice: SceneBrief["voice"] | undefined = given;
          let sessionId: string | null = null;
          let turn: string | undefined;
          if (campaign_id) {
            const s = await session(campaign_id);
            if (!s.ok) return refused(s.refusal);
            sessionId = s.value;
            const r = await engine.refreshVoice({ sessionId, count: false, present: scene.present, place: scene.place });
            if (!r.ok) return refused(r.refusal);
            const { voice: own, voiceCards, slipping } = r.value.beforeYouWrite;
            const { pcCard } = r.value;
            const profile = (await engine.storage.getVoiceAnchor(campaign_id))?.profileMd;
            const c = await engine.sessionCampaign(sessionId);
            if (c.ok) turn = c.value.settings.turn_length;
            if (!voice && own) {
              const targets = c.ok ? ruleTargets(await engine.storage.listRulings(c.value.worldId, campaign_id), null) : [];
              voice = {
                description: profile || "Match the voice sample.",
                ...(own.interiorLevel.trim() && { interior: own.interiorLevel }),
                // The rules that keep slipping go first.
                rules: [...new Set([...slipping.map((x) => x.text), ...own.voiceRulings.map((v) => v.text)])],
                watch: targets.flatMap((t) => t.watch.map((phrase) => ({ phrase, rule: t.text }))),
                patterns: [...new Set(targets.flatMap((t) => t.patterns))],
                ...(own.sample.trim() && { sample: own.sample }),
                avoid: [...own.avoid, ...own.habits],
              };
            }
            const cards = [
              // Under the name the brief uses for them, which may be an alias.
              ...(pcCard ? [{ name: scene.player?.character ?? pcCard.entity.name, card: pcCard.body }] : []),
              ...voiceCards.map((c) => ({ name: c.entity.name, card: c.body })),
            ];
            if (voice && cards.length) voice = { ...voice, cards: [...(voice.cards ?? []), ...cards.filter((c) => !voice!.cards?.some((x) => x.name === c.name))] };
          }
          if (!voice) return refused({ rule: "invalid", message: campaign_id ? "This campaign has no voice sample yet. Pass voice, or store one with set_voice_anchor." : "Pass voice, or the campaign_id whose voice to use." });
          const brief: SceneBrief = { ...scene, voice, ...sceneLength(target_words, turn) };
          const problems = briefProblems(brief);
          if (sessionId) {
            const leaks = await engine.briefLeaks({ sessionId, pages: [...scene.present, scene.place], text: renderBrief({ ...brief, voice: { description: "-", avoid: [] }, previous_text: undefined }) });
            if (!leaks.ok) return refused(leaks.refusal);
            problems.push(...leaks.value.map((l) => `${l.text.split(", which the PC doesn't know")[0]}, which the PC doesn't know. Say only what they could notice; if they do know it, record that in the wiki first`));
          }
          if (problems.length) return refused({ rule: "invalid", message: `Nothing was sent to the writer. Fix the brief: ${problems.join("; ")}.` });
          const written = await writer(brief);
          return reply(renderWritten(written), { problems: written.problems?.length ?? null, corrected: written.corrected, words: written.words.count, cost_usd: Number(written.cost.toFixed(4)) });
        })(),
    );
  }

  return server;
}

function stripFrontMatter(md: string): string {
  return md.replace(/^---\n[\s\S]*?\n---\n/, "");
}
