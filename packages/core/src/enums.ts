import { z } from "zod";

export const Role = z.enum(["owner", "editor", "player", "viewer"]);
export const SubjectType = z.enum(["world", "campaign"]);
export const Depth = z.enum(["compact", "full"]);
export const ApprovalMode = z.enum(["review", "batch", "autopilot", "mixed"]);
export const EntityType = z.enum(["character", "place", "faction", "item", "event", "concept", "rule"]);
export const Source = z.enum(["canon", "ruling", "invention", "unverified"]);
export const Visibility = z.enum(["public", "secret"]);
/** A page Claude drafts follows the approval mode: proposed until the user approves or rejects it. */
export const PageStatus = z.enum(["proposed", "confirmed", "rejected"]);
export const UpdateType = z.enum([
  "new-fact",
  "status-change",
  "relationship",
  "location",
  "item",
  "knowledge",
  "death",
  "faction-shift",
  "world-rule",
]);
export const Severity = z.enum(["minor", "major"]);
export const UpdateStatus = z.enum(["proposed", "confirmed", "rejected", "retconned", "superseded"]);
export const Author = z.enum(["ai", "user"]);
export const EditKind = z.enum(["retcon", "forward"]);
export const KnowledgeTarget = z.enum(["update", "section", "timeline_entry", "fact"]);
export const RulingOrigin = z.enum(["in_play", "user_edit"]);
/** What a ruling governs (SPEC "Rulings"): story canon, the narration voice, the PC's inner life, or how the table plays. */
export const RulingKind = z.enum(["canon", "voice", "character_inner_life", "play"]);
/** A retired ruling stays stored (and in history) but is no longer shown to the GM. */
export const RulingStatus = z.enum(["active", "retired"]);
/** Prose patterns the prose check detects (SPEC "Prose check"); a ruling or an avoid-list habit can point at them. */
export const ProsePattern = z.enum(["not_x_but_y", "simile_rider", "list_of_three", "one_line_paragraphs", "same_openings", "question_ending", "tidy_ending"]);
export const ThreadState = z.enum(["open", "resolved"]);
export const GmNoteKind = z.enum(["design", "clock", "twist", "ending", "setup", "motif", "agenda"]);
export const ObjectType = z.enum([
  "user",
  "world",
  "campaign",
  "entity",
  "section",
  "update",
  "ruling",
  "thread",
  "chapter",
  "scene",
  "gm_note",
  "voice_anchor",
  "pc_sheet",
  "timeline_entry",
  "voice_passage",
]);
/** A chapter's recap (SPEC "Chapter recaps"): none, written by the GM and waiting, or approved (or written) by the user. */
export const RecapStatus = z.enum(["none", "proposed", "approved"]);

export type Role = z.infer<typeof Role>;
export type Depth = z.infer<typeof Depth>;
export type ApprovalMode = z.infer<typeof ApprovalMode>;
export type EntityType = z.infer<typeof EntityType>;
export type Source = z.infer<typeof Source>;
export type Visibility = z.infer<typeof Visibility>;
export type Author = z.infer<typeof Author>;
export type EditKind = z.infer<typeof EditKind>;
export type ObjectType = z.infer<typeof ObjectType>;
export type RecapStatus = z.infer<typeof RecapStatus>;

/** Lowercase kebab-case: the only allowed shape for slugs, keys and tags. */
export const Kebab = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "must be lowercase kebab-case");

/** Approval mode per severity, used when a campaign's approval_mode is "mixed". */
export const SeverityPolicy = z.object({
  minor: ApprovalMode.exclude(["mixed"]),
  major: ApprovalMode.exclude(["mixed"]),
});
export type SeverityPolicy = z.infer<typeof SeverityPolicy>;
export const DEFAULT_SEVERITY_POLICY: SeverityPolicy = { minor: "autopilot", major: "batch" };

/** Campaign settings, mirroring the GM prompt's intake answers. */
export const CampaignSettings = z
  .object({
    genre: z.string(),
    tone: z.string(),
    difficulty: z.string(),
    length: z.string(),
    pacing: z.string(),
    dice: z.string(),
    turn_length: z.string(),
    lines: z.array(z.string()),
    veils: z.array(z.string()),
    /** "off" leaves the built-in default-voice tells out of the phrases to avoid (SPEC "Re-anchoring"). */
    tells: z.enum(["on", "off"]),
  })
  .partial();
export type CampaignSettings = z.infer<typeof CampaignSettings>;

export const ClockData = z.object({ step: z.number().int(), steps: z.number().int(), advances_on: z.string() });

/**
 * Drift reduction round 3 (SPEC "Prose check"): what the server counted in one scene's narration. Only counts and
 * short matched phrases are stored, never the prose.
 */
export const VoiceStats = z.object({
  words: z.number().int().min(0),
  /** Built-in tell phrases found, phrase -> count. */
  tells: z.record(z.string(), z.number().int().min(1)),
  /** The campaign's own avoid-list phrases found, phrase -> count. */
  avoid: z.record(z.string(), z.number().int().min(1)),
  /** Word runs copied from the voice sample or a favorite passage. */
  copied: z.array(z.string()),
  repeatedOpenings: z.number().int().min(0),
  dashesPer1k: z.number().min(0),
  /** Tell and avoid-list hits per 1,000 words. */
  tellsPer1k: z.number().min(0),
  /** Prose pattern hits, pattern -> count (added with ruling checks; older scenes have none). */
  patterns: z.record(z.string(), z.number().int().min(1)).optional(),
  /** Hits per active rule found by the server: ruling id (or `avoid:<habit>`) -> count, from its watch phrases and patterns. */
  rules: z.record(z.string(), z.number().int().min(1)).optional(),
  /** Slips the GM reported in log_scene `slips` after auditing the scene: ruling id -> count. */
  slips: z.record(z.string(), z.number().int().min(1)).optional(),
  /** Characters whose lines the GM checked against their voice card, from log_scene `voice_check` (entity ids). */
  checked: z.array(z.string()).optional(),
});
export type VoiceStats = z.infer<typeof VoiceStats>;

export const PcSheetData = z
  .object({
    name: z.string(),
    stats: z.record(z.string(), z.unknown()),
    health: z.unknown(),
    stress: z.unknown(),
    inventory: z.array(z.unknown()),
    bonds: z.array(z.unknown()),
    trackers: z.record(z.string(), z.unknown()),
    flaw_notes: z.string(),
  })
  .partial();

/** What a parked update conflicts with: a confirmed major or user-authored update, or a user-locked section. */
export const ConflictRef = z.object({ type: z.enum(["update", "section"]), id: z.string() });
export type ConflictRef = z.infer<typeof ConflictRef>;

/** Types the server always treats as major, whatever severity the AI sets (SPEC "Approval modes"). */
export const FORCED_MAJOR_TYPES: ReadonlySet<z.infer<typeof UpdateType>> = new Set(["death", "knowledge", "faction-shift", "world-rule"]);
export type UpdateType = z.infer<typeof UpdateType>;
export type Severity = z.infer<typeof Severity>;
export type UpdateStatus = z.infer<typeof UpdateStatus>;
export type PageStatus = z.infer<typeof PageStatus>;
export type RulingOrigin = z.infer<typeof RulingOrigin>;
export type RulingKind = z.infer<typeof RulingKind>;
export type RulingStatus = z.infer<typeof RulingStatus>;
export type ProsePattern = z.infer<typeof ProsePattern>;

/**
 * Quick facts (SPEC "Quick facts"): a few structured fields per page type. `page` fields store a page id;
 * `choice` fields one of their choices; `text` fields a short line.
 */
export interface FactField {
  key: string;
  label: string;
  kind: "text" | "page" | "choice";
  choices?: readonly string[];
}
export const FACT_FIELDS: Record<EntityType, readonly FactField[]> = {
  character: [
    { key: "age", label: "Age", kind: "text" },
    { key: "home", label: "Home", kind: "page" },
    { key: "faction", label: "Faction", kind: "page" },
    { key: "status", label: "Status", kind: "choice", choices: ["alive", "dead", "missing", "unknown"] },
    { key: "stance", label: "Stance to the PC", kind: "choice", choices: ["ally", "rival", "neutral"] },
  ],
  place: [
    { key: "region", label: "Region", kind: "page" },
    { key: "ruler", label: "Ruler", kind: "page" },
    { key: "population", label: "Population", kind: "text" },
  ],
  faction: [
    { key: "leader", label: "Leader", kind: "page" },
    { key: "base", label: "Base", kind: "page" },
  ],
  item: [{ key: "holder", label: "Holder", kind: "page" }],
  event: [
    { key: "when", label: "When", kind: "text" },
    { key: "where", label: "Where", kind: "page" },
  ],
  concept: [],
  rule: [],
};

/** One stored quick fact. A campaign's fact overrides the world's fact with the same field for that campaign. */
export const Fact = z.object({
  id: z.string().min(1),
  field: Kebab,
  value: z.string().min(1).max(200),
  campaignId: z.string().nullable(),
  visibility: Visibility,
});
export type Fact = z.infer<typeof Fact>;
export const Facts = z.array(Fact);

/** Image file types the web app accepts (SPEC "Images"). */
export const IMAGE_TYPES = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" } as const;
export type ImageType = keyof typeof IMAGE_TYPES;
/** The largest image the engine stores, after the web app resizes it. */
export const MAX_IMAGE_BYTES = 2 * 1024 * 1024;

/** A page's image or a world's cover: a key in the file store, alt text and who uploaded it (a user id, or null). */
export const ImageRef = z.object({ key: z.string().min(1).max(300), alt: z.string().max(300), uploadedBy: z.string().nullable() });
export type ImageRef = z.infer<typeof ImageRef>;
