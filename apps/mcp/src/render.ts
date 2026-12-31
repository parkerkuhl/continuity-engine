/**
 * Compact Markdown for Claude. Secret material (secret sections, GM notes) always goes in one final
 * `GM ONLY` block so it is easy not to read out (SPEC "Spoiler model").
 */
import { FACT_FIELDS, PATTERN_LABELS, findVoiceSection, hasHits, hitList, rulingText, shortId } from "@continuity/core";
import type {
  TimelineEntry,
  CampaignOpened,
  ChangeGroup,
  ChapterClosed,
  Pacing,
  ContextItem,
  Entity,
  EntityContext,
  EntityPage,
  GmNote,
  ImportReport,
  Refusal,
  Ruling,
  SceneContext,
  SceneLogged,
  Update,
  Version,
  World,
  Campaign,
  PcSheet,
  WhoKnows,
  VoiceReminder,
  BeforeYouWrite,
  PassageExample,
  ScenePace,
  VoiceStats,
  VoicePassage,
  RulingRecorded,
  RuleLine,
  SlippingRule,
  ProsePattern,
} from "@continuity/core";

export const GM_ONLY = "## GM ONLY (secrets: don't show the player unless spoilers are on and they ask)";

const sceneTag = (chapter: number, number: number) => `ch-${String(chapter).padStart(2, "0")}-s${number}`;

/** A ruling line: its short id in brackets (what replaces, edit_ruling and slips take), then the rule. */
const ruleItem = (r: RuleLine) => `- ${r.ref ? `[${r.ref}] ` : ""}${r.text.replace(/\n+/g, " ")}`;
const rulingItem = (r: Ruling) => ruleItem({ ref: shortId(r.id), text: rulingText(r) });
const KIND_HEADINGS: [Ruling["kind"], string][] = [
  ["voice", "Voice rules"],
  ["play", "How we play"],
  ["canon", "Canon"],
  ["character_inner_life", "The PC's inner life"],
];

const sceneRef = (r: SceneContext["recap"]["recent"][number]) => `${sceneTag(r.scene.chapter, r.scene.number)}${r.place ? ` at ${r.place.name}` : ""}`;

export function refusalText(r: Refusal): string {
  const lines = [`**Refused (${r.rule}).** ${r.message}`];
  if (r.suggestions?.length) lines.push(`Closest matches: ${r.suggestions.join(", ")}`);
  return lines.join("\n");
}

function mode(c: Campaign): string {
  return c.approvalMode === "mixed" ? `mixed (minor: ${c.severityPolicy.minor}, major: ${c.severityPolicy.major})` : c.approvalMode;
}

function updateLine(u: Update, label?: string | null): string {
  const status = label ? ` **${label}**` : ` [${u.status}]`;
  const meta = [u.type, u.severity, u.storyTime].filter(Boolean).join(", ");
  return `- #${u.seq}${status} (${meta}) ${u.bodyMd.replace(/\n+/g, " ")}`;
}

function changeLine(v: Version): string {
  const kind =
    v.editKind === "retcon"
      ? "RETCON: this was always so; don't explain it"
      : v.editKind === "forward"
        ? "FORWARD: this changed in the story; account for it if it matters"
        : "edit";
  const after = v.after as Record<string, unknown> | null;
  let what = v.objectType as string;
  let text = "";
  if (v.objectType === "section" && after) {
    what = `section "${after.heading}"`;
    text = String(after.bodyMd ?? "");
  } else if (v.objectType === "entity" && after) {
    const before = (v.before ?? {}) as Record<string, unknown>;
    const fields = Object.keys(after).filter((k) => JSON.stringify(after[k]) !== JSON.stringify(before[k]) && k !== "sections");
    what = `page fields (${fields.join(", ") || "created"})`;
    text = fields.map((f) => `${f}: ${JSON.stringify(after[f])}`).join("; ");
  } else if (v.objectType === "update" && after) {
    const before = v.before as Record<string, unknown> | null;
    what = `update #${after.seq} is now ${after.status}`;
    if (after.status === "retconned") text = `${after.bodyMd} (the user took this back: it never happened)`;
    else if (before && (before.bodyMd !== after.bodyMd || before.status === "retconned" || before.status === "rejected")) text = String(after.bodyMd);
  } else if (v.objectType === "ruling" && after) {
    const r = after as unknown as Ruling;
    const was = v.before as Ruling | null;
    what = `ruling [${shortId(r.id)}]${was && r.status !== was.status ? (r.status === "retired" ? " retired" : " brought back") : was ? " reworded" : ""}`;
    text = r.status === "retired" ? `"${rulingText(r)}" (no longer applies)` : `"${rulingText(r)}"`;
  } else if (v.objectType === "voice_anchor" && after) {
    const before = (v.before ?? {}) as Record<string, unknown>;
    const fields = ["sampleVerbatim", "profileMd", "interiorLevel", "avoidList"].filter((k) => JSON.stringify(after[k]) !== JSON.stringify(before[k]));
    what = "voice anchor (write against the new version from the next turn)";
    text = fields.map((f) => `${f}: ${Array.isArray(after[f]) ? (after[f] as string[]).join("; ") : String(after[f])}`).join("\n");
  }
  return `- ${what} [${kind}]${text ? `\n  > ${text.replace(/\n/g, "\n  > ")}` : ""}`;
}

function changeFeed(groups: ChangeGroup[]): string[] {
  if (!groups.length) return ["Nothing changed since the last session."];
  const out = ["The user changed these since the last session. They override anything you remember from chat."];
  for (const g of groups) {
    out.push(`### ${g.entity ? `${g.entity.name} (${g.entity.slug})` : g.label}`);
    for (const v of g.changes) out.push(changeLine(v));
  }
  return out;
}

const staleLines = (xs: { thread: { title: string; bodyMd: string }; scenesSince: number }[]) =>
  xs.map((x) => `- [ ] **${x.thread.title}** (untouched for ${x.scenesSince} scenes)${x.thread.bodyMd ? `: ${x.thread.bodyMd.replace(/\n+/g, " ")}` : ""}`);

export function renderOpened(o: CampaignOpened, guide: string): string {
  const c = o.campaign;
  const lines = [
    `# ${c.name} (world: ${o.world.name})`,
    `Session open. Chapter ${c.currentChapter}. Approval: ${mode(c)}. Spoilers: ${c.spoilersOn ? "on" : "off"}.`,
  ];
  if (o.warnings.length) lines.push("", ...o.warnings.map((w) => `> ⚠ ${w}`));
  lines.push("", "## Changed since last session", ...changeFeed(o.changes));
  const settings = Object.entries(c.settings).map(([k, v]) => `- ${k}: ${Array.isArray(v) ? v.join("; ") : v}`);
  if (c.asOfStoryTime) settings.unshift(`- as of: ${c.asOfStoryTime}`);
  if (o.storyNow && o.storyNow !== c.asOfStoryTime) settings.unshift(`- story now: ${o.storyNow} (the latest logged scene)`);
  if (settings.length) lines.push("", "## Settings", ...settings);
  if (o.pcSheet) lines.push("", "## PC sheet", "```json", JSON.stringify(o.pcSheet.data, null, 2), "```");
  lines.push("", "## Pinned: load guide", guide.replace(/^(#+) /gm, "#$1 "));
  lines.push("", "## Open threads", ...(o.openThreads.length ? o.openThreads.map((t) => `- ${t.title}${t.bodyMd ? `: ${t.bodyMd}` : ""}`) : ["None."]));
  if (o.staleThreads.length) lines.push("", "## Threads gone quiet (bring one back soon: pay it off, move it, or resolve it)", ...staleLines(o.staleThreads));
  if (o.missingToPc.length)
    lines.push(
      "",
      `## Characters with no "To the PC" line`,
      `Before play, give each a short line saying who they are to the PC (e.g. "Older brother"), from what their page says: \`edit_entity\` with section key \`to-the-pc\`, after reading them.`,
      ...o.missingToPc.map((e) => `- ${e.name} (${e.slug})`),
    );
  if (o.missingVoice.length)
    lines.push(
      "",
      "## Recurring characters with no voice card",
      `Give each one before they speak again, after reading them: \`edit_entity\` with section key \`voice\`. ${VOICE_CARD_FORMAT}`,
      ...o.missingVoice.map((x) => `- ${x.entity.name} (${x.entity.slug}, in ${x.scenes} scenes)`),
    );
  if (o.thinCanon.length)
    lines.push(
      "",
      "## Canon characters with thin pages",
      CANON_FILL,
      ...o.thinCanon.map((x) => `- ${x.entity.name} (${x.entity.slug}): ${x.missing.join(", ")}`),
    );
  if (o.looseVoice.length)
    lines.push(
      "",
      "## Voice cards to tighten",
      `Before they speak again, rewrite each card with \`edit_entity\` (section key \`voice\`): ${VOICE_CARD_FORMAT}`,
      ...o.looseVoice.map((x) => `- ${x.entity.name} (${x.entity.slug}): ${x.issues.join("; ")}`),
    );
  const live = o.rulings.filter((r) => r.status === "active");
  const retiredCount = o.rulings.length - live.length;
  lines.push("", "## Rulings (top precedence; the id in brackets is what record_ruling replaces and edit_ruling take)");
  if (!live.length) lines.push("None yet.");
  for (const [kind, title] of KIND_HEADINGS) {
    const xs = live.filter((r) => r.kind === kind);
    if (xs.length) lines.push(`### ${title}`, ...xs.map((r) => `${rulingItem(r)}${r.origin === "user_edit" ? " (from a page edit)" : ""}`));
  }
  if (retiredCount) lines.push(`_${retiredCount} retired or replaced ruling${retiredCount === 1 ? "" : "s"} not shown._`);
  // The story so far and the voice come last: the freshest text in a new chat is where to pick up and how to sound.
  if (o.chapters.length) lines.push("", "## Chapters", ...o.chapters.map((ch) => `- ch-${String(ch.number).padStart(2, "0")} ${ch.title}: ${ch.summaryMd}`));
  if (o.recap) {
    const approved = o.recap.recapStatus === "approved";
    lines.push(
      "",
      `## Where the story stands: recap of ch-${String(o.recap.number).padStart(2, "0")} (${approved ? "approved by the user: it wins over anything you remember" : "written by the GM, not yet approved by the user"})`,
      o.recap.recapMd,
    );
  }
  if (o.chapterScenes.length)
    lines.push("", `## This chapter so far (ch-${String(c.currentChapter).padStart(2, "0")})`, ...o.chapterScenes.map((sc) => `- Scene ${sc.number}: ${sc.summaryMd}`));
  if (o.voiceAnchor && o.voice) lines.push("", "## Voice anchor (write every reply against this)", o.voiceAnchor.profileMd, "", ...voiceLines(o.voice), ...passageLines(o.passages));
  return lines.join("\n");
}

function itemText(i: ContextItem): string {
  const label = i.label ? `**${i.label}** ` : "";
  if (i.kind === "summary") return `${label}${i.text}`;
  if (i.kind === "section") {
    const src = i.rank === 1 ? " [user edit]" : i.layer === "campaign" ? " [campaign]" : "";
    return `### ${i.section.heading}${src}\n${label}${i.section.bodyMd}`;
  }
  return updateLine(i.update, i.label);
}

/** Claude never sees images (SPEC "Images"); it only learns that the user gave the page one. */
const IMAGE_NOTE = "Has an image (the user added it in the web app; you can't see it).";

/** One entity's context. Secret items are returned separately for the GM ONLY block. */
function entityBlock(ctx: EntityContext, extra: string[] = []): { open: string; secret: string[] } {
  const e = ctx.entity;
  const open = [
    `## ${e.name} (${e.type}, ${e.slug})${e.aliases.length ? ` aka ${e.aliases.join(", ")}` : ""}${
      e.source === "unverified" ? " — UNVERIFIED page: drafted from an established setting, not yet checked; don't treat it as settled canon" : ""
    }${e.status === "proposed" ? " — PROPOSED page: drafted by the GM, not yet approved by the user" : ""}`,
  ];
  open.push(...extra);
  // The voice card is left out here: it goes in the closing Before you write block (beforeYouWrite).
  const voiceItem = e.type === "character" ? findVoiceSection(ctx.items.flatMap((i) => (i.kind === "section" ? [i.section] : []))) : undefined;
  const secret: string[] = [];
  const updates: string[] = [];
  const openFacts = ctx.facts.filter((f) => !f.secret);
  const secretFacts = ctx.facts.filter((f) => f.secret);
  if (openFacts.length) open.push(`Quick facts: ${openFacts.map((f) => `${f.label}: ${f.text}`).join(" · ")}`);
  if (ctx.parents.length) open.push(`Inside: ${ctx.parents.map((p) => p.name).join(" › ")}`);
  if (e.image) open.push(IMAGE_NOTE);
  if (secretFacts.length) {
    secret.push(`### ${e.name}: quick facts the PC doesn't know`, ...secretFacts.map((f) => `- ${f.label}: ${f.text}${f.knowers.length ? ` (known to ${f.knowers.join(", ")})` : ""}`));
  }
  for (const i of ctx.items) {
    if (i.secret && i.kind === "update") secret.push(`### ${e.name}: update the PC doesn't know\n${itemText(i)}`);
    else if (i.secret) secret.push(`### ${e.name}: ${i.kind === "section" ? i.section.heading : "secret"}\n${i.kind === "section" ? i.section.bodyMd : ""}`);
    else if (i.kind === "update") updates.push(itemText(i));
    else if (i.kind === "section" && i.section === voiceItem) continue;
    else open.push(itemText(i));
  }
  if (updates.length) open.push(ctx.short ? "### Updates from this chat" : "### Updates", ...updates);
  if (ctx.short) open.push(`_Short page: you had it in full earlier in this chat (${ctx.short.sections} section(s), ${ctx.short.updates} older update(s) left out). read_entity, or get_context with full: true, shows it all again._`);
  const folded = ctx.folded.updates.length + ctx.folded.knows.length;
  if (folded) open.push(`_${folded} older update(s) folded: replaced by a newer location, item or faction update, or older minor ones (${[...ctx.folded.updates, ...ctx.folded.knows].sort((a, b) => a - b).map((n) => `#${n}`).join(", ")}). read_entity shows the full history._`);
  const knowsOpen = ctx.knows.filter((u) => !ctx.secretUpdateIds.has(u.id));
  const knowsSecret = ctx.knows.filter((u) => ctx.secretUpdateIds.has(u.id));
  if (knowsOpen.length) open.push(`### Knows`, ...knowsOpen.map((u) => updateLine(u)));
  if (knowsSecret.length) secret.push(`### ${e.name} knows (the PC doesn't)`, ...knowsSecret.map((u) => updateLine(u)));
  return { open: open.join("\n"), secret };
}

export function renderContext(c: SceneContext): string {
  const lines = [`# Scene context (${sceneTag(c.scene.chapter, c.scene.number)})`];
  if (c.warnings.length) lines.push(...c.warnings.map((w) => `> ⚠ ${w}`));
  const secret: string[] = [];
  // Before you write comes first: a long reply may be saved to a file the GM only skims from the top.
  const closing = beforeYouWrite(c.beforeYouWrite);
  lines.push(...closing.open);
  secret.push(...closing.secret);
  const openChecks = c.checks.filter((x) => !x.secret);
  const secretChecks = c.checks.filter((x) => x.secret);
  if (openChecks.length) lines.push("", "## Continuity checks (fix the scene or the wiki before narrating)", ...openChecks.map((x) => `- ${x.text}`));
  if (secretChecks.length) secret.push("### Continuity checks on secret facts", ...secretChecks.map((x) => `- ${x.text}`));
  if (c.recap.now || c.recap.asOf || c.recap.recent.length) {
    lines.push("", "## Where we left off");
    if (c.recap.now) lines.push(`Story moment now: ${c.recap.now}`);
    if (c.recap.asOf && c.recap.asOf !== c.recap.now) lines.push(`The campaign began: ${c.recap.asOf}`);
    for (const r of c.recap.recent) lines.push(`- ${sceneRef(r)}${r.scene.storyTime ? ` (${r.scene.storyTime})` : ""}: ${r.scene.summaryMd.replace(/\n+/g, " ")}`);
  }
  lines.push("", "## Pacing", pacingLine(c.pacing, c.entities.find((x) => x.entity.type === "place" && c.pacing.samePlace > 0)?.entity.name ?? null));
  if (c.agendas.length) secret.push("### Off-screen agendas of those present (what they want and are doing now)", ...c.agendas.map((a) => `- **${a.entity.name}**: ${a.note.bodyMd.replace(/\n+/g, " ")}`));
  if (c.threads.length) lines.push("", "## Threads in play", ...c.threads.map(({ thread: t, why }) => `- **${t.title}** (${why}): ${t.bodyMd.replace(/\n+/g, " ")}`));
  const play = c.rulings.filter((r) => r.kind === "play");
  const canon = c.rulings.filter((r) => r.kind !== "play");
  if (play.length) lines.push("", "## How we play (top precedence)", ...play.map(rulingItem));
  if (canon.length) lines.push("", "## Canon rulings (top precedence)", ...canon.map(rulingItem));
  const term = (t: SceneContext["glossary"][number]) => `- **${t.term}** (${t.category}): ${t.definition.replace(/\n+/g, " ")}`;
  const openTerms = c.glossary.filter((t) => !t.secret);
  const secretTerms = c.glossary.filter((t) => t.secret);
  if (openTerms.length) lines.push("", "## Glossary (terms named below; use them as written)", ...openTerms.map(term));
  if (secretTerms.length) secret.push("### Secret glossary terms", ...secretTerms.map(term));
  for (const e of c.entities) {
    const last = c.lastWithPc[e.entity.id];
    const extra = e.entity.id in c.lastWithPc ? [last ? `${e.entity.type === "place" ? "Last scene here" : "Last with the PC"}: ${sceneRef(last)}` : `${e.entity.type === "place" ? "No logged scene here yet" : "No logged scene with the PC yet"}`] : [];
    const b = entityBlock(e, extra);
    lines.push("", b.open);
    secret.push(...b.secret);
  }
  if (closing.open.length) lines.push("", DRAFT_CHECK_AGAIN);
  if (secret.length) lines.push("", "---", GM_ONLY, ...secret);
  return lines.join("\n");
}

const CANON_FILL =
  "Before they next speak or act, read their entry in the setting's source files and fill what's missing with `edit_entity`, as canon says it at the story's moment (canon detail, not a stub). Where canon covers something (their voice, looks, history, ties), use canon and invent nothing; invent only where canon is silent. What the PC doesn't know yet goes in a secret section: pass `knows` with the characters who do, without the PC.";

/** The fill nudge after create_entity or edit_entity on a canon character (SPEC "Canon pages"); empty when complete. */
export function renderCanonGaps(missing: string[] | null): string {
  if (!missing?.length) return "";
  return ["", "## Canon page still thin", `Missing: ${missing.join(", ")}.`, CANON_FILL].join("\n");
}

/** refresh_voice: the Before you write block for the scene in progress, mid-scene. */
export function renderRefresh(r: { scene: { chapter: number; number: number; loggedAt: string | null; voiceRefreshes?: string[] } | null; beforeYouWrite: BeforeYouWrite }): string {
  const n = r.scene?.voiceRefreshes?.length ?? 0;
  const head = r.scene
    ? `# Mid-scene refresh (${sceneTag(r.scene.chapter, r.scene.number)}${r.scene.loggedAt ? ", the last logged scene" : ""}${n ? `, refresh ${n} this scene` : ""})`
    : "# Mid-scene refresh (no scene yet)";
  const closing = beforeYouWrite(r.beforeYouWrite);
  const lines = [head, "Write the next reply against this, not against your last few replies.", ...(closing.open.length ? closing.open : ["", "No voice anchor or facts stored yet."])];
  if (closing.secret.length) lines.push("", "---", GM_ONLY, ...closing.secret);
  return lines.join("\n");
}

/** The voice card format every nudge asks for (SPEC "Voice cards"). */
export const VOICE_CARD_FORMAT =
  "Three short lines: **Speaks:** rhythm, register and verbal habits. **Humor:** the kind of joke they make, or none. **Sample:** one line in their own words. Keep it under 450 characters; no two characters share a kind of humor.";

export const BEFORE_YOU_WRITE = "## Before you write (check your draft against this before posting)";
/** The last line of get_context, pointing back to the block at the top. */
export const DRAFT_CHECK_AGAIN = "Before posting: run the draft check in the Before you write block at the top of this reply.";

/** Questions the GM runs on its finished draft before posting it. */
function draftCheck(o: { cards: boolean; slipping?: boolean; canon?: boolean }): string[] {
  const steps = [
    ...(o.slipping ? ["Each rule under Keep slipping: find every line that breaks it and rewrite that line. These are the ones you have been missing."] : []),
    "Read the draft beside the sample: same rhythm, diction and narrative distance? Rewrite any paragraph that sounds like your last few replies instead.",
    "Each voice rule above, one at a time: does every paragraph obey it?",
    ...(o.cards ? ["Every line of dialogue: does it match its speaker's card? No two characters share a joke, a turn of phrase or a register."] : []),
    ...(o.canon ? ["Each fact to honor and canon ruling: does the draft contradict any of them?"] : []),
    "Any phrase or habit from the avoid lists: cut it.",
  ];
  return ["### Draft check (do this on the finished draft, then fix it, before posting)", ...steps.map((x, i) => `${i + 1}. ${x}`)];
}

/** Rules that keep slipping, first in the block (SPEC "Repeat slips"). */
function slippingLines(xs: SlippingRule[]): string[] {
  if (!xs.length) return [];
  return [
    "### Keep slipping (recent scenes broke these; check them first)",
    ...xs.map((x) => `${ruleItem({ ref: x.ref, text: x.text })} (slipped in ${x.scenes.join(", ")})`),
  ];
}

/** The voice anchor's lines, shared by get_context, log_scene and open_campaign (SPEC "Re-anchoring"). */
function voiceLines(v: VoiceReminder): string[] {
  const out = ["Sample (match its rhythm, diction and distance; imitate the manner, never reuse its phrases):", `> ${v.sample.replace(/\n/g, "\n> ")}`, `Interior level: ${v.interiorLevel}`];
  if (v.voiceRulings.length) out.push("Voice rules (they outrank the sample):", ...v.voiceRulings.map(ruleItem));
  if (v.avoid.length) out.push(`Avoid these phrases: ${v.avoid.join("; ")}`);
  if (v.habits.length) out.push(`Avoid these habits: ${v.habits.join("; ")}`);
  return out;
}

/** What the prose check found in one scene, one line per kind (SPEC "Prose check"). */
function proseLines(v: VoiceStats): string[] {
  const out: string[] = [];
  const tells = hitList(v.tells);
  const avoid = hitList(v.avoid);
  if (avoid.length) out.push(`- Your avoid list: ${avoid.join(", ")}`);
  if (tells.length) out.push(`- Stock phrases: ${tells.join(", ")}`);
  if (v.copied.length) out.push(`- Copied from the sample or a favorite: ${v.copied.map((c) => `"${c}"`).join(", ")}`);
  if (v.repeatedOpenings) out.push(`- ${v.repeatedOpenings} paragraph${v.repeatedOpenings === 1 ? "" : "s"} opened with the same word as the one before`);
  const patterns = Object.entries(v.patterns ?? {}).filter(([p]) => p !== "same_openings" || !v.repeatedOpenings);
  if (patterns.length) out.push(`- Patterns: ${patterns.map(([p, n]) => `${PATTERN_LABELS[p as ProsePattern] ?? p}${n > 1 ? ` ×${n}` : ""}`).join("; ")}`);
  return out;
}

/** The last scene's hits, inside the next Before you write block's voice part. */
function lastProseLines(p: ScenePace | null): string[] {
  if (!p || !hasHits(p.stats)) return [];
  return [`Last scene (${sceneTag(p.scene.chapter, p.scene.number)}) overused these; vary them this time:`, ...proseLines(p.stats)];
}

/** Favorite passages, quoted: the manner to match, never phrases to reuse (SPEC "Favorite passages"). */
function passageLines(ps: PassageExample[]): string[] {
  if (!ps.length) return [];
  return ["Favorite passages (the user picked these; match their manner, never reuse their phrases):", ...ps.map((p) => `> ${p.body.replace(/\n/g, "\n> ")}`)];
}

/** save_passage: the favorite stored (or already there). */
export function renderPassageSaved(r: { passage: VoicePassage; total: number; existing: boolean }): string {
  return r.existing
    ? `That passage is already a favorite (${r.total} saved). Nothing changed.`
    : `Saved as a favorite (${r.total} saved). Two or three come back in every Before you write block; the user can pin or retire them on the campaign's Voice card.`;
}

/** The closing block of a scene's context: last before GM ONLY, where it is read most. Secret facts go to GM ONLY. */
function beforeYouWrite(b: BeforeYouWrite): { open: string[]; secret: string[] } {
  const open: string[] = [];
  const openFacts = b.facts.filter((f) => !f.secret);
  const secretFacts = b.facts.filter((f) => f.secret);
  if (b.voice) open.push(...slippingLines(b.slipping));
  if (b.voice) open.push("### Voice", ...voiceLines(b.voice), ...passageLines(b.passages), ...lastProseLines(b.lastProse));
  if (b.voiceCards.length) open.push("### Voices in this scene (every line they speak follows their card)", ...b.voiceCards.map((v) => `- **${v.entity.name}:** ${v.body.replace(/\n+/g, " ")}`));
  const canon = b.canon.map((c) => `${ruleItem(c.rule).replace(/^- /, `- Ruling about ${c.entity.map((e) => e.name).join(", ")}: `)}`);
  if (openFacts.length || canon.length) open.push("### Facts to honor", ...canon, ...openFacts.map((f) => `- ${f.text}`));
  if (b.voice) open.push(...draftCheck({ cards: b.voiceCards.length > 0, slipping: b.slipping.length > 0, canon: openFacts.length + canon.length > 0 }));
  const secret = secretFacts.length ? ["### Facts to honor that the PC doesn't know", ...secretFacts.map((f) => `- ${f.text}`)] : [];
  return { open: open.length ? ["", BEFORE_YOU_WRITE, ...open] : [], secret };
}

export function renderEntity(page: EntityPage, ctx: EntityContext, view: "gm" | "player", pcKnows: Set<string>): string {
  if (view === "player") {
    const lines = [`# ${page.name} (${page.type})`];
    const facts = ctx.facts.filter((f) => !f.secret);
    if (facts.length) lines.push(`Quick facts: ${facts.map((f) => `${f.label}: ${f.text}`).join(" · ")}`);
    if (ctx.parents.length) lines.push(`Inside: ${ctx.parents.map((p) => p.name).join(" › ")}`);
    if (page.image) lines.push(IMAGE_NOTE);
    if (page.summary) lines.push(page.summary);
    for (const s of page.sections.filter((s) => s.visibility === "public" || pcKnows.has(s.id))) lines.push("", `## ${s.heading}`, s.bodyMd);
    const known = ctx.items.filter((i): i is Extract<ContextItem, { kind: "update" }> => i.kind === "update" && pcKnows.has(i.update.id));
    if (known.length) lines.push("", "## What the character knows", ...known.map((i) => updateLine(i.update, i.label)));
    lines.push("", "_Player view: secrets and things the character doesn't know are left out._");
    return lines.join("\n");
  }
  const b = entityBlock(ctx);
  return [b.open, ...(b.secret.length ? ["", "---", GM_ONLY, ...b.secret] : [])].join("\n");
}

export function renderStoredPage(p: EntityPage, note: string): string {
  const lines = [`${note}`, `# ${p.name} (${p.type}, ${p.slug}, source: ${p.source}${p.status === "proposed" ? ", proposed" : ""})`];
  if (p.aliases.length) lines.push(`Aliases: ${p.aliases.join(", ")}`);
  if (p.facts.length) {
    const kinds = new Map(FACT_FIELDS[p.type].map((f) => [f.key, f.kind]));
    const shown = p.facts.map((f) => `${f.field}${kinds.get(f.field) === "page" ? "" : `: ${f.value}`}${f.campaignId ? " [campaign]" : ""}${f.visibility === "secret" ? " [secret]" : ""}`);
    lines.push(`Quick facts set: ${shown.join(" · ")}`);
  }
  if (p.summary) lines.push("", p.summary);
  const secret: string[] = [];
  for (const s of p.sections) {
    const head = `## ${s.heading}${s.lockedByUser ? " [locked by user]" : ""}${s.campaignId ? " [campaign]" : ""}`;
    if (s.visibility === "secret") secret.push(`### ${s.heading}\n${s.bodyMd}`);
    else lines.push("", head, s.bodyMd);
  }
  if (secret.length) lines.push("", "---", GM_ONLY, ...secret);
  return lines.join("\n");
}

export function renderLogged(r: SceneLogged, opts: { reanchor?: boolean } = {}): string {
  const lines = [`# Scene ${sceneTag(r.scene.chapter, r.scene.number)} logged`];
  const stored = r.results.filter((x) => x.ok);
  const refused = r.results.filter((x) => !x.ok);
  lines.push(`${stored.length} update(s) stored, ${refused.length} refused.`);
  for (const x of r.results) {
    if (x.ok) {
      const notes = [x.forcedMajor ? "severity forced to major" : "", x.update.conflictsWith ? "parked as a conflict for the user to review" : ""].filter(Boolean);
      lines.push(`- Update ${x.index + 1} → #${x.update.seq} stored as **${x.status}**${notes.length ? ` (${notes.join("; ")})` : ""}. Tags: ${Object.entries(x.tagTypes).map(([t, k]) => `${t} (${k})`).join(", ") || "none"}`);
    } else {
      lines.push(`- Update ${x.index + 1} **refused (${x.refusal.rule})**: ${x.refusal.message}`);
    }
  }
  if (refused.length) lines.push("", "Fix the refused updates and log them again with log_scene; the stored ones are kept.");
  if (stored.some((x) => x.ok && x.status === "proposed")) lines.push("Proposed updates are soft canon until the user approves them.");
  if (r.threads.length) lines.push("", "Threads:", ...r.threads.map((t) => `- ${t.title} [${t.state}]`));
  if (r.factsLearned.length) {
    lines.push("", "Secret quick facts learned:", ...r.factsLearned.map((x) => `- ${x.entity.name}, ${x.fact.field}: now known by ${x.knowers.map((k) => k.name).join(", ")}`));
  }
  if (r.historyLearned.length) {
    lines.push("", "Timeline secrets learned:", ...r.historyLearned.map((x) => `- "${x.entry.title}": now known by ${x.knowers.map((k) => k.name).join(", ")}`));
  }
  if (r.secretsLearned.length) {
    lines.push("", "Secrets learned:", ...r.secretsLearned.map((x) => `- "${x.section.heading}" of ${x.entity.name}: now known by ${x.knowers.map((k) => k.name).join(", ")}`));
  }
  const openChecks = r.checks.filter((x) => !x.secret);
  const secretChecks = r.checks.filter((x) => x.secret);
  if (openChecks.length) lines.push("", "Continuity checks (fix these in this turn):", ...openChecks.map((x) => `- ${x.text}`));
  if (secretChecks.length) lines.push("", "---", GM_ONLY, "Continuity checks on secret facts:", ...secretChecks.map((x) => `- ${x.text}`));
  if (r.voiceStats) {
    const v = r.voiceStats;
    const found = proseLines(v);
    lines.push(
      "",
      `## Prose check (${v.words} words, ${v.tellsPer1k} stock or avoid-list phrases per 1,000 words${v.dashesPer1k ? `, ${v.dashesPer1k} dashes per 1,000` : ""})`,
      ...(found.length ? [...found, "Vary these from the next reply on; the next Before you write block lists them again."] : [v.words ? "Clean: nothing from the avoid list, the stock phrases or the patterns, and nothing copied." : "No prose checked."]),
    );
  }
  const refreshes = r.scene.voiceRefreshes?.length ?? 0;
  lines.push("", refreshes ? `Voice refreshed ${refreshes === 1 ? "once" : `${refreshes} times`} this scene (refresh_voice).` : "Voice not refreshed this scene (refresh_voice wasn't called).");
  if (r.proseNote) lines.push("", `> ⚠ ${r.proseNote}`);
  if (r.ruleHits.length) lines.push("", "## Rules the prose check flagged in this scene", ...r.ruleHits.map((h) => `${ruleItem(h)} (${h.hits} hit${h.hits === 1 ? "" : "s"})`), "Fix these from the next reply on. If one was flagged by mistake, ignore it.");
  if (r.unknownSlips.length) lines.push("", `> ⚠ These slips match no active ruling and weren't counted: ${r.unknownSlips.join(", ")}. Use the short ids in brackets.`);
  if (r.voiceChecked.length || r.voiceUnchecked.length || r.unknownSpeakers.length) {
    lines.push("", "## Voice check");
    for (const v of r.voiceChecked) lines.push(`- ${v.entity.name}: checked against the card${v.fixed && !/^(nothing|none|no changes?)\.?$/i.test(v.fixed) ? `; fixed: ${v.fixed}` : ", nothing to fix"}`);
    if (r.voiceUnchecked.length)
      lines.push(`> ⚠ No voice check for ${r.voiceUnchecked.map((e) => e.name).join(", ")}. If they spoke in this scene, check their lines against their card now, fix any that drifted in your next reply, and name them in voice_check next time.`);
    if (r.unknownSpeakers.length) lines.push(`> ⚠ These voice_check speakers match no page: ${r.unknownSpeakers.join(", ")}.`);
  }
  if (r.voiceAuditDue) {
    const d = r.drift;
    lines.push(
      "",
      `Voice audit due: before the next turn, compare the last few turns against the voice sample and the avoid list, check each recurring NPC's lines against their voice card, and correct any drift silently.${d ? ` Prose check over the last ${d.scenes} checked scene${d.scenes === 1 ? "" : "s"} (${d.words} words): ${d.tellsPer1k} stock or avoid-list phrases per 1,000 words, ${d.copied} copied run${d.copied === 1 ? "" : "s"}.` : ""}`,
    );
  }
  if (opts.reanchor && r.voice) {
    lines.push("", "## Before the next scene", "Call get_context with who is there before narrating. Write it against this voice, not against your last few replies:", ...slippingLines(r.slipping), ...voiceLines(r.voice));
    if (r.voiceCards.length) lines.push("### Voices from this scene (anyone who carries on speaks by their card)", ...r.voiceCards.map((v) => `- **${v.entity.name}:** ${v.body.replace(/\n+/g, " ")}`));
    lines.push(...draftCheck({ cards: r.voiceCards.length > 0, slipping: r.slipping.length > 0 }));
  }
  return lines.join("\n");
}

export function renderWorlds(rows: { world: World; campaigns: Campaign[] }[]): string {
  if (!rows.length) return "No worlds yet. Create one with create_world.";
  return rows
    .map(({ world, campaigns }) =>
      [
        `## ${world.name} (world_id: ${world.id})`,
        world.pitch,
        `Depth: ${world.depth}. Default approval: ${world.defaultApprovalMode}.${world.asOfStoryTime ? ` As of: ${world.asOfStoryTime}.` : ""}`,
        ...(campaigns.length ? campaigns.map((c) => `- Campaign "${c.name}" (campaign_id: ${c.id}), chapter ${c.currentChapter}`) : ["- No campaigns."]),
      ]
        .filter(Boolean)
        .join("\n"),
    )
    .join("\n\n");
}

export function renderWorldUpdated(w: World): string {
  return [
    `World "${w.name}" updated (world_id: ${w.id}).`,
    w.pitch && `Pitch: ${w.pitch}`,
    `Default approval: ${w.defaultApprovalMode}.`,
    `As of: ${w.asOfStoryTime ?? "not set"}. New campaigns start here.`,
  ]
    .filter(Boolean)
    .join("\n");
}

export function renderSearch(hits: { entity: Entity; line: string }[], query: string): string {
  if (!hits.length) return `No matches for "${query}".`;
  return [`# Matches for "${query}"`, ...hits.map((h) => `- ${h.entity.name} (${h.entity.type}, ${h.entity.slug}): ${h.line}`)].join("\n");
}

export function renderImport(r: ImportReport): string {
  const lines = [`# Import "${r.title}" (import_id: ${r.importId})`, "Nothing is written until confirm_import. Show the user this summary first."];
  for (const i of r.items) {
    lines.push(`- [${i.index}] ${i.name} (${i.type})${i.duplicateOf ? ` — likely duplicate of **${i.duplicateOf}**` : " — new"}`);
    for (const d of i.disagreements) lines.push(`  - disagrees on ${d.field}: wiki says "${d.existing}", file says "${d.incoming}"`);
    if (i.newAliases.length) lines.push(`  - adds aliases the wiki lacks: ${i.newAliases.join(", ")}`);
    for (const o of i.alsoIn) {
      const where = o.importId === r.importId ? `item [${o.index}] of this file` : `item [${o.index}] of pending import "${o.title}" (${o.importId})`;
      lines.push(`  - also in ${where} as ${o.name}; confirm only one of them`);
      for (const d of o.disagreements) lines.push(`    - the files disagree on ${d.field}: "${d.existing}" vs "${d.incoming}"`);
    }
  }
  return lines.join("\n");
}

/** One line on where the scene sits in the story's rhythm. */
export function pacingLine(p: Pacing, placeName: string | null): string {
  const parts = [`Chapter ${p.chapter}, scene ${p.scene}${p.avgChapterScenes !== null ? ` (closed chapters ran ${p.avgChapterScenes} scenes on average)` : ""}.`];
  parts.push(p.sinceMajor === null ? "No major turn logged yet." : p.sinceMajor === 0 ? "The last scene had a major turn." : `Last major turn: ${p.sinceMajor} scene(s) ago.`);
  if (placeName && p.samePlace >= 2) parts.push(`${p.samePlace} scenes in a row at ${placeName}.`);
  if (p.setting) parts.push(`Pacing setting: ${p.setting}.`);
  return parts.join(" ");
}

export function renderChapterClosed(r: ChapterClosed): string {
  const lines = [`# Chapter ${r.chapter.number} closed: ${r.chapter.title}`, "Work through this checklist now:"];
  lines.push(
    "",
    "## Refresh these summaries (edit_entity)",
    ...(r.refreshSummaries.length ? r.refreshSummaries.map((x) => `- [ ] ${x.entity.slug} (${x.updates} update(s) this chapter)`) : ["- Nothing changed."]),
  );
  lines.push(
    "",
    "## Advance clocks if they moved (gm_write)",
    ...(r.clocks.length ? r.clocks.map((c) => `- [ ] ${c.key}: step ${(c.data as { step?: number } | null)?.step ?? "?"}/${(c.data as { steps?: number } | null)?.steps ?? "?"}`) : ["- No clocks."]),
  );
  if (r.staleThreads.length) lines.push("", "## Threads gone quiet (plan where each comes back, or resolve it in log_scene thread_changes)", ...staleLines(r.staleThreads));
  lines.push("", "## Voice audit", r.voiceAuditDue ? `- [ ] Due (${r.scenesSinceAudit} scenes since the last one).` : "- Not due.");
  lines.push(
    "",
    "## Recap",
    r.chapter.recapMd.trim()
      ? "- Stored as proposed. The user can approve or edit it on the Story so far page; the next chat uses it either way."
      : "- [ ] None given. The next chat will only have the one-paragraph summary: next time pass `recap` to close_chapter.",
  );
  const tellUser = `## Tell the user, after the checklist\n"Chapter ${r.chapter.number} is closed. Start a new chat for chapter ${r.nextChapter}: it picks up from the recap${r.chapter.recapMd.trim() ? ", which you can approve or edit on the Story so far page" : ""}."`;
  lines.push("", tellUser);
  if (r.agendas.length || r.missingAgendas.length) {
    lines.push("", "---", GM_ONLY, "### Advance off-screen agendas (gm_write kind agenda, key the character's slug): what did each do this chapter while the PC wasn't looking?");
    for (const a of r.agendas) lines.push(`- [ ] ${a.entity?.name ?? a.note.key}: ${a.note.bodyMd.replace(/\n+/g, " ")}`);
    if (r.missingAgendas.length) lines.push("", "### Recurring characters with no agenda yet (give each one)", ...r.missingAgendas.map((m) => `- [ ] ${m.entity.name} (${m.entity.slug}, ${m.scenes} scenes)`));
  }
  return lines.join("\n");
}

export function renderGmNotes(notes: GmNote[]): string {
  const lines = [GM_ONLY];
  if (!notes.length) lines.push("No GM notes yet.");
  for (const n of notes) {
    lines.push(`### ${n.kind}: ${n.key}`, n.bodyMd);
    if (n.data) lines.push("```json", JSON.stringify(n.data), "```");
  }
  return lines.join("\n");
}

export function renderRuling(x: RulingRecorded): string {
  const r = x.ruling;
  const kindName = KIND_HEADINGS.find(([k]) => k === r.kind)?.[1].toLowerCase() ?? r.kind;
  const lines = [
    r.status === "active" ? `Ruling [${shortId(r.id)}] stored (${kindName}, top precedence). The user's words:` : `Ruling [${shortId(r.id)}] is retired; it is no longer shown. The user's words:`,
    `> ${r.text.replace(/\n/g, "\n> ")}`,
    `Rule you follow: ${rulingText(r)}`,
  ];
  if (!r.rule && r.status === "active") lines.push("_No rule given, so you see the user's words. Pass rule (one short instruction) to make it easy to follow._");
  if (r.entityIds.length) lines.push(`Shown with ${r.entityIds.length} page${r.entityIds.length === 1 ? "" : "s"} in get_context instead of the general list.`);
  if (r.watch.length || r.patterns.length) lines.push(`The prose check counts: ${[...r.watch.map((w) => `"${w}"`), ...r.patterns.map((p) => PATTERN_LABELS[p])].join("; ")}.`);
  if (x.retired.length) lines.push("", "Retired (replaced by this one):", ...x.retired.map(rulingItem));
  if (x.similar.length)
    lines.push(
      "",
      "Active rules that look alike:",
      ...x.similar.map(rulingItem),
      `If this restates one of them, tell the user and, with their OK, merge them: edit_ruling on [${shortId(r.id)}] with replaces and a rule that covers both. One clear rule is followed; three overlapping ones get skimmed.`,
    );
  if (r.kind === "voice" && x.active > 10) lines.push("", `${x.active} active voice rules now. Offer the user a consolidation: fold overlapping ones together with edit_ruling replaces.`);
  return lines.join("\n");
}

export function renderCampaignUpdated(c: Campaign, pcSheet: PcSheet | null): string {
  const lines = [`Campaign "${c.name}" updated (confirmed).`];
  const settings = Object.entries(c.settings).map(([k, v]) => `- ${k}: ${Array.isArray(v) ? v.join("; ") : v}`);
  if (c.asOfStoryTime) settings.unshift(`- as of: ${c.asOfStoryTime}`);
  if (settings.length) lines.push("", "## Settings", ...settings);
  if (pcSheet) lines.push("", "## PC sheet", "```json", JSON.stringify(pcSheet.data, null, 2), "```");
  return lines.join("\n");
}

/**
 * The timeline as the GM reads it (SPEC "Timelines"): entries in order, each with its id (for write_timeline's
 * entry_id and after), then secret entries in the GM ONLY block, each saying which public entry it follows.
 */
export function renderTimeline(
  scope: { world: World; campaign: Campaign | null },
  entries: TimelineEntry[],
  names: Map<string, string>,
  knows: Map<string, string[]> = new Map(),
): string {
  const head = scope.campaign ? `# Timeline: ${scope.world.name}, campaign "${scope.campaign.name}"` : `# Timeline: ${scope.world.name}`;
  const asOf = scope.campaign?.asOfStoryTime ?? scope.world.asOfStoryTime;
  const line = (t: TimelineEntry) => {
    const pages = t.entityIds.map((id) => names.get(id)).filter(Boolean);
    const bits = [`- ${t.when ? `**${t.when}**: ` : ""}${t.title}`];
    if (t.bodyMd.trim()) bits.push(` - ${t.bodyMd.trim().replace(/\s*\n\s*/g, " ")}`);
    const tail = [`id ${t.id}`, t.campaignId ? "this campaign" : null, t.source !== "canon" ? t.source : null, pages.length ? `pages: ${pages.join(", ")}` : null].filter(Boolean);
    return `${bits.join("")} _(${tail.join(" · ")})_`;
  };
  const lines = [head, "Ordered oldest first. Story time is free text; the order is what counts."];
  const pub = entries.filter((t) => t.visibility === "public");
  const secret = entries.filter((t) => t.visibility === "secret");
  lines.push("", ...(pub.length ? pub.map(line) : ["No entries yet. Add them with write_timeline."]));
  if (asOf) lines.push("", `Story starts: ${asOf}`);
  if (secret.length) {
    lines.push("", GM_ONLY);
    for (const t of secret) {
      const prev = entries[entries.indexOf(t) - 1];
      const who = (knows.get(t.id) ?? []).map((id) => names.get(id)).filter(Boolean);
      lines.push(`${line(t)}${prev ? ` (after "${prev.title}")` : " (first)"}${who.length ? `. Known by: ${who.join(", ")}` : ". Nobody in the story knows it yet"}`);
    }
  }
  return lines.join("\n");
}

export function renderTimelineWritten(t: TimelineEntry): string {
  if (t.removed) return `Timeline entry "${t.title}" removed (kept in history; the user can restore it).`;
  return `Timeline entry stored as **confirmed** (logged in the changelog): ${t.when ? `**${t.when}**: ` : ""}${t.title} _(id ${t.id}${t.campaignId ? ", this campaign" : ", world"}${t.visibility === "secret" ? ", secret" : ""})_`;
}

export function renderWhoKnows(w: WhoKnows): string {
  const who = w.character ? `${w.character.name} and ${w.subject.name}` : w.subject.name;
  const lines = [`# Who knows: ${who}`];
  if (!w.items.length) {
    lines.push("Nothing secret or knowledge-tracked about this page matches. Public sections and facts are open to anyone who could have heard them.");
    return lines.join("\n");
  }
  const line = (i: WhoKnows["items"][number]) => {
    const mark = i.known === null ? "" : i.known ? `**${w.character!.name} knows.** ` : `**${w.character!.name} doesn't know.** `;
    return `- ${mark}${i.label}: ${i.text.replace(/\n+/g, " ")}${i.knowers.length ? ` (known to ${i.knowers.map((k) => k.name).join(", ")})` : " (nobody recorded as knowing)"}`;
  };
  const open = w.items.filter((i) => i.pcKnows);
  const secret = w.items.filter((i) => !i.pcKnows);
  if (open.length) lines.push("", "## The PC knows these", ...open.map(line));
  if (secret.length) lines.push("", "---", GM_ONLY, ...secret.map(line));
  if (w.character) lines.push("", `Narrate ${w.character.name} as knowing only what's marked as known; anything else they'd have to guess, be told, or find out in a scene (then list it in log_scene secrets_learned or an update's knows).`);
  return lines.join("\n");
}

export function renderAmended(r: { retracted: Update[]; restored: Update[]; scene: { chapter: number; number: number } | null }): string {
  const lines = ["# Log amended"];
  for (const u of r.retracted) lines.push(`- #${u.seq} retracted (no longer canon): ${u.bodyMd.replace(/\n+/g, " ")}`);
  for (const u of r.restored) lines.push(`- #${u.seq} stands again (the retracted update had replaced it): ${u.bodyMd.replace(/\n+/g, " ")}`);
  if (r.scene) lines.push(`- Scene ${sceneTag(r.scene.chapter, r.scene.number)} corrected.`);
  lines.push("", "If the narration already showed the retracted detail, correct it in the fiction or with an (OOC) line to the user.");
  return lines.join("\n");
}
