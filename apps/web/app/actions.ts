"use server";
/**
 * Server actions. Each one calls RulesEngine (or WebViews) in packages/core and nothing else,
 * so every rule applies to the web app exactly as it does to Claude.
 */
import { convertLegendKeeper, convertObsidian, isCampaignExport, isLegendKeeperExport, isMarkdownFolder, type Converted, type StoredFile } from "@continuity/core";
import { unzipSync, strFromU8 } from "fflate";
import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { app, campaignScope, gmViewCookie, isRemote, keptCookie, reviewedCookie, WORLD_SPOILERS_COOKIE } from "@/lib/server";
import type { ActionState } from "@/components/action-form";
import { prepareUpload } from "@/lib/files";
import { currentAccount } from "@/lib/auth";

const str = (f: FormData, k: string) => {
  const v = f.get(k);
  return typeof v === "string" ? v : undefined;
};
const req = (f: FormData, k: string) => {
  const v = str(f, k);
  if (v === undefined) throw new Error(`Missing ${k}.`);
  return v;
};
const editKind = (f: FormData) => {
  const k = str(f, "editKind");
  return k === "retcon" || k === "forward" ? k : undefined;
};
const done = (f: FormData, message = "Saved."): ActionState => {
  revalidatePath(str(f, "path") || "/", "layout");
  return { ok: message, at: Date.now() };
};
const fail = (message: string): ActionState => ({ error: message, at: Date.now() });
/** The signed-in account's id (hosted), or null for a local install. */
const accountId = async () => (isRemote() ? ((await currentAccount())?.id ?? null) : null);

// ---------------- spoilers ----------------

/** GM view lasts this long on a device, then player view comes back. */
const GM_VIEW_SECONDS = 60 * 60 * 12;
const gmView = async (cookie: string, on: boolean) => {
  const jar = await cookies();
  if (on) jar.set(cookie, "on", { path: "/", sameSite: "lax", maxAge: GM_VIEW_SECONDS });
  else jar.delete(cookie);
};

/** What this device shows is a cookie. The campaign's own flag is what the GM is told ("Spoilers: on"); it follows the last switch. */
export async function setCampaignSpoilers(f: FormData) {
  const campaignId = req(f, "campaignId");
  const on = str(f, "on") === "1";
  const r = await (await app()).engine.setSpoilers(campaignId, on);
  if (r.ok) await gmView(gmViewCookie(campaignId), on);
  revalidatePath("/", "layout");
}

export async function setWorldSpoilers(f: FormData) {
  await gmView(WORLD_SPOILERS_COOKIE, str(f, "on") === "1");
  revalidatePath("/", "layout");
}

// ---------------- home ----------------

export async function createWorld(_: ActionState, f: FormData): Promise<ActionState> {
  const r = await (await app()).engine.createWorld({
    name: req(f, "name"),
    pitch: str(f, "pitch") ?? "",
    depth: str(f, "depth") === "full" ? "full" : "compact",
    approvalMode: (str(f, "approvalMode") ?? "batch") as "review" | "batch" | "autopilot" | "mixed",
    author: "user",
  });
  if (!r.ok) return fail(r.refusal.message);
  redirect(`/w/${r.value.id}`);
}

export async function createCampaign(_: ActionState, f: FormData): Promise<ActionState> {
  const r = await (await app()).engine.createCampaign({ worldId: req(f, "worldId"), name: req(f, "name").trim(), author: "user" });
  if (!r.ok) return fail(r.refusal.message);
  redirect(`/c/${r.value.id}`);
}

/** Import a world or a campaign from a .zip of its Markdown export (the same layout Export produces). */
export async function importWorld(_: ActionState, f: FormData): Promise<ActionState> {
  const file = f.get("file");
  if (!(file instanceof File) || file.size === 0) return fail("Choose a .zip exported from a world or a campaign.");
  const { engine } = await app();
  const baseName = file.name.replace(/\.(zip|json)$/i, "").trim();
  // Gap list Phase 6: another tool's export is converted into a world whose pages wait in its review queue.
  const importConverted = async (convert: () => Converted): Promise<ActionState> => {
    let converted: Converted;
    try {
      converted = convert();
    } catch (e) {
      return fail(`Nothing was imported: ${(e as Error).message}`);
    }
    const w = await engine.importWorld(converted.files);
    if (!w.ok) return fail(`Nothing was imported: ${w.refusal.message}`);
    redirect(`/w/${w.value.id}/review`);
  };
  const legendKeeper = (text: string) => {
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {
      return null;
    }
    return isLegendKeeperExport(data) ? data : null;
  };
  if (/\.json$/i.test(file.name)) {
    const data = legendKeeper(await file.text());
    if (!data) return fail("That .json isn't a LegendKeeper export.");
    return importConverted(() => convertLegendKeeper(data));
  }
  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipSync(new Uint8Array(await file.arrayBuffer()));
  } catch {
    return fail("That file isn't a readable .zip.");
  }
  const files = new Map(Object.entries(entries).filter(([p]) => p.endsWith(".md")).map(([p, b]) => [p, strFromU8(b)]));
  const jsons = Object.entries(entries).filter(([p]) => p.toLowerCase().endsWith(".json") && !p.includes(".obsidian/"));
  if (files.size === 0 && jsons.length === 1) {
    const data = legendKeeper(strFromU8(jsons[0]![1]));
    if (data) return importConverted(() => convertLegendKeeper(data));
  }
  // Image files the pages name (SPEC "Images"), from each export's images/ folder.
  const images = new Map(Object.entries(entries).filter(([p]) => /(^|\/)images\/[^/]+\.(png|jpe?g|webp)$/i.test(p)));
  if (isCampaignExport(files)) {
    const c = await engine.importCampaign(files, { images });
    if (!c.ok) return fail(`Nothing was imported: ${c.refusal.message}`);
    redirect(`/c/${c.value.campaign.id}`);
  }
  // Gap list Phase 6: a folder of notes (Obsidian, or another tool's Markdown export) is converted first; its
  // pages arrive as drafts for the world's review queue.
  if (isMarkdownFolder([...files.keys()])) return importConverted(() => convertObsidian(files, { worldName: baseName }));
  const r = await engine.importWorld(files, images);
  if (!r.ok) return fail(`Nothing was imported: ${r.refusal.message}`);
  redirect(`/w/${r.value.id}`);
}

// ---------------- entity page ----------------

export async function editSection(_: ActionState, f: FormData): Promise<ActionState> {
  const kind = editKind(f);
  const r = await (await app()).engine.userEditSection({
    entityId: req(f, "entityId"),
    key: req(f, "key"),
    campaignId: str(f, "campaignId") || null,
    body: req(f, "body"),
    ...(str(f, "heading") && { heading: str(f, "heading") }),
    ...(kind && { editKind: kind }),
    ...(f.has("expected") && { expectedBody: str(f, "expected") }),
  });
  if (!r.ok) return r.refusal.rule === "stale" ? { ...fail(r.refusal.message), stale: true } : fail(r.refusal.message);
  return done(f, `Saved as ${kind === "retcon" ? "a retcon" : "a change from now on"}. The section is now locked against AI edits; Unlock in its header lets the GM edit it again.`);
}

export async function addSection(_: ActionState, f: FormData): Promise<ActionState> {
  const heading = req(f, "heading").trim();
  if (!heading) return fail("A section needs a heading.");
  const key = heading.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  if (!key || key === "summary") return fail("Pick another heading.");
  const kind = editKind(f);
  const r = await (await app()).engine.userEditSection({
    entityId: req(f, "entityId"),
    key,
    campaignId: str(f, "campaignId") || null,
    heading,
    body: req(f, "body"),
    visibility: str(f, "visibility") === "secret" ? "secret" : "public",
    ...(kind && { editKind: kind }),
  });
  if (!r.ok) return fail(r.refusal.message);
  return done(f, "Section added.");
}

export async function setSectionVisibility(f: FormData) {
  await (await app()).engine.userEditSection({
    entityId: req(f, "entityId"),
    key: req(f, "key"),
    campaignId: str(f, "campaignId") || null,
    visibility: str(f, "visibility") === "secret" ? "secret" : "public",
  });
  revalidatePath(str(f, "path") || "/", "layout");
}

/** The Lock / Unlock toggle on a section: whether GM writes to it are refused. */
export async function setSectionLock(f: FormData) {
  await (await app()).engine.userEditSection({
    entityId: req(f, "entityId"),
    key: req(f, "key"),
    campaignId: str(f, "campaignId") || null,
    locked: str(f, "locked") === "true",
  });
  revalidatePath(str(f, "path") || "/", "layout");
}

export async function editSummary(_: ActionState, f: FormData): Promise<ActionState> {
  const kind = editKind(f);
  const r = await (await app()).engine.userEditEntity({
    entityId: req(f, "entityId"),
    patch: { summary: req(f, "body") },
    ...(kind && { editKind: kind }),
    ...(f.has("expected") && { expectedSummary: str(f, "expected") }),
  });
  if (!r.ok) return r.refusal.rule === "stale" ? { ...fail(r.refusal.message), stale: true } : fail(r.refusal.message);
  return done(f, `Summary saved as ${kind === "retcon" ? "a retcon" : "a change from now on"}.`);
}

const TYPES = ["character", "place", "faction", "item", "event", "concept", "rule"] as const;

/** Rename a page or change its type. The engine keeps the old name as an alias and the page's address. */
export async function editIdentity(_: ActionState, f: FormData): Promise<ActionState> {
  const { engine } = await app();
  const entity = await engine.storage.getEntity(req(f, "entityId"));
  if (!entity) return fail("That page isn't here any more.");
  const name = req(f, "name").trim();
  const type = TYPES.find((t) => t === str(f, "type"));
  const patch = { ...(name !== entity.name && { name }), ...(type && type !== entity.type && { type }) };
  if (!Object.keys(patch).length) return fail("Nothing changed.");
  const kind = editKind(f);
  const r = await engine.userEditEntity({ entityId: entity.id, patch, ...(kind && { editKind: kind }) });
  if (!r.ok) return fail(r.refusal.message);
  const lost = entity.facts.length - r.value.facts.length;
  return done(f, `Saved.${lost ? ` ${lost} quick fact${lost === 1 ? " that didn't fit was" : "s that didn't fit were"} taken off; Undo in History brings ${lost === 1 ? "it" : "them"} back.` : ""}`);
}

export async function editAliases(_: ActionState, f: FormData): Promise<ActionState> {
  const aliases = req(f, "aliases")
    .split(",")
    .map((a) => a.trim())
    .filter(Boolean);
  const r = await (await app()).engine.userEditEntity({ entityId: req(f, "entityId"), patch: { aliases } });
  if (!r.ok) return fail(r.refusal.message);
  return done(f, "Aliases saved.");
}

/**
 * Quick facts (SPEC "Quick facts"). The form sends every field it shows with its value as shown (`was-<key>`),
 * so only the fields the user changed are written: in a campaign they go to the campaign layer and win there.
 */
export async function setFacts(_: ActionState, f: FormData): Promise<ActionState> {
  const engine = (await app()).engine;
  const groups: Record<"public" | "secret", Record<string, string | null>> = { public: {}, secret: {} };
  for (const key of f.getAll("field").filter((k): k is string => typeof k === "string")) {
    const value = (str(f, `fact-${key}`) ?? "").trim();
    const secret = str(f, `secret-${key}`) === "1";
    if (value === (str(f, `was-${key}`) ?? "") && secret === (str(f, `wassecret-${key}`) === "1")) continue;
    groups[secret ? "secret" : "public"][key] = value || null;
  }
  const input = { entityId: req(f, "entityId"), campaignId: str(f, "campaignId") || null };
  let changed = 0;
  for (const vis of ["public", "secret"] as const) {
    if (!Object.keys(groups[vis]).length) continue;
    const r = await engine.userSetFacts({ ...input, facts: groups[vis], secret: vis === "secret" });
    if (!r.ok) return fail(r.refusal.message);
    changed += Object.keys(groups[vis]).length;
  }
  if (!changed) return fail("Nothing changed.");
  return done(f, changed === 1 ? "Quick fact saved." : "Quick facts saved.");
}

/**
 * A page's image or a world's cover (SPEC "Images"): `intent` upload (a file, resized here), alt (alt text only)
 * or remove. The form names `entityId` or `worldId`.
 */
export async function setImage(_: ActionState, f: FormData): Promise<ActionState> {
  const engine = (await app()).engine;
  const target = str(f, "entityId") ? { entityId: req(f, "entityId") } : { worldId: req(f, "worldId") };
  const intent = str(f, "intent") ?? "upload";
  const alt = str(f, "alt");
  let file: StoredFile | null | undefined;
  if (intent === "remove") file = null;
  else if (intent === "upload") {
    const raw = f.get("file");
    if (!(raw instanceof File) || raw.size === 0) {
      if (alt === undefined) return fail("Choose an image file.");
    } else {
      const prepared = await prepareUpload(raw);
      if (typeof prepared === "string") return fail(prepared);
      file = prepared;
    }
  }
  const r = await engine.userSetImage({ ...target, ...(file !== undefined && { file }), ...(alt !== undefined && { alt }), uploadedBy: await accountId() });
  if (!r.ok) return fail(r.refusal.message);
  return done(f, file === null ? "Image removed." : file ? "Image saved." : "Alt text saved.");
}

/** Nested pages (SPEC "Nested pages"): put a page inside another page, or (empty) take it out. */
export async function setParent(_: ActionState, f: FormData): Promise<ActionState> {
  const parent = (str(f, "parent") ?? "").trim();
  const r = await (await app()).engine.userSetParent({ entityId: req(f, "entityId"), parent: parent || null, campaignId: str(f, "campaignId") || null });
  if (!r.ok) return fail(r.refusal.message);
  return done(f, parent ? "Moved." : "Taken out of its parent page.");
}

/** Upgrade an unverified page once the user has checked it (SPEC Phase 0, path C). */
export async function markCanon(_: ActionState, f: FormData): Promise<ActionState> {
  const r = await (await app()).engine.userEditEntity({ entityId: req(f, "entityId"), patch: { source: "canon" }, reason: "checked by the user" });
  if (!r.ok) return fail(r.refusal.message);
  return done(f, "Marked as canon. The GM no longer sees it labeled unverified.");
}

/** Approve or reject a page the GM drafted (it follows the approval mode). */
export async function approvePage(_: ActionState, f: FormData): Promise<ActionState> {
  const r = await (await app()).engine.approvePage(req(f, "entityId"));
  if (!r.ok) return fail(r.refusal.message);
  return done(f, `Approved. ${r.value.name} is canon now.`);
}

/** Approve every drafted page the user saw listed (the ids on the form), so a page that arrives later isn't approved unseen. */
export async function approvePages(_: ActionState, f: FormData): Promise<ActionState> {
  const ids = f.getAll("entityId").filter((v): v is string => typeof v === "string");
  if (!ids.length) return fail("No pages to approve.");
  const { engine } = await app();
  let approved = 0;
  const errors: string[] = [];
  for (const id of ids) {
    const r = await engine.approvePage(id);
    if (r.ok) approved++;
    else errors.push(r.refusal.message);
  }
  if (errors.length) return fail(`Approved ${approved} of ${ids.length}. ${errors[0]}`);
  return done(f, `Approved ${approved} page${approved === 1 ? "" : "s"}. They are canon now.`);
}

export async function rejectPage(_: ActionState, f: FormData): Promise<ActionState> {
  const r = await (await app()).engine.rejectPage(req(f, "entityId"));
  if (!r.ok) return fail(r.refusal.message);
  const back = str(f, "back");
  if (back) {
    revalidatePath("/", "layout");
    redirect(back);
  }
  return done(f, `Rejected. ${r.value.name} is kept as a record but left out of the wiki and the GM's context.`);
}

export async function deleteWorld(_: ActionState, f: FormData): Promise<ActionState> {
  const r = await (await app()).engine.deleteWorld({ worldId: req(f, "worldId"), confirmName: str(f, "confirmName") ?? "" });
  if (!r.ok) return fail(r.refusal.message);
  revalidatePath("/", "layout");
  redirect("/?deleted=" + encodeURIComponent(r.value.id));
}

export async function restoreWorld(_: ActionState, f: FormData): Promise<ActionState> {
  const r = await (await app()).engine.restoreWorld({ worldId: req(f, "worldId") });
  if (!r.ok) return fail(r.refusal.message);
  return done(f, `Restored ${r.value.name}.`);
}

export async function setWorldAsOf(_: ActionState, f: FormData): Promise<ActionState> {
  const r = await (await app()).engine.updateWorld({ worldId: req(f, "worldId"), asOf: str(f, "asOf") ?? "", author: "user" });
  if (!r.ok) return fail(r.refusal.message);
  return done(f, r.value.asOfStoryTime ? "Saved. New campaigns start at this moment." : "Cleared.");
}

export async function restoreVersion(_: ActionState, f: FormData): Promise<ActionState> {
  const kind = editKind(f);
  if (!kind) return fail("Choose retcon or change from now on.");
  const r = await (await app()).engine.restoreVersion(req(f, "versionId"), kind, str(f, "side") === "before" ? "before" : "after");
  if (!r.ok) return fail(r.refusal.message);
  return done(f, "Restored. The restore is itself a new version.");
}

// ---------------- review queue ----------------

const YEAR = 60 * 60 * 24 * 365;

/** Keep one GM page edit (UX review #4): its version ids join the campaign's kept list in a browser cookie. */
export async function keepPageChange(_: ActionState, f: FormData): Promise<ActionState> {
  const campaignId = req(f, "campaignId");
  const jar = await cookies();
  const cur = (jar.get(keptCookie(campaignId))?.value ?? "").split(",").filter(Boolean);
  // A cookie holds about 4 KB, so the list keeps the newest 90 ids; Keep all clears it.
  const next = [...new Set([...cur, ...req(f, "versionIds").split(",").filter(Boolean)])].slice(-90);
  jar.set(keptCookie(campaignId), next.join(","), { path: "/", maxAge: YEAR, sameSite: "lax" });
  return done(f, "Kept.");
}

/** Keep every GM page edit shown: "reviewed up to now", and the kept list starts over. */
export async function keepAllPageChanges(_: ActionState, f: FormData): Promise<ActionState> {
  const campaignId = req(f, "campaignId");
  const jar = await cookies();
  jar.set(reviewedCookie(campaignId), new Date().toISOString(), { path: "/", maxAge: YEAR, sameSite: "lax" });
  jar.delete(keptCookie(campaignId));
  return done(f, "All kept.");
}

export async function approveUpdate(_: ActionState, f: FormData): Promise<ActionState> {
  const r = await (await app()).engine.approveUpdate(req(f, "updateId"));
  if (!r.ok) return fail(r.refusal.message);
  return done(f, `Update #${r.value.seq} confirmed.`);
}

export async function rejectUpdate(_: ActionState, f: FormData): Promise<ActionState> {
  const r = await (await app()).engine.setUpdateStatus(req(f, "updateId"), "rejected");
  if (!r.ok) return fail(r.refusal.message);
  return done(f, `Update #${r.value.seq} rejected. It stays on record.`);
}

export async function editUpdate(_: ActionState, f: FormData): Promise<ActionState> {
  const severity = str(f, "severity");
  const kind = editKind(f);
  const r = await (await app()).engine.userEditUpdate(req(f, "updateId"), {
    body: req(f, "body"),
    ...((severity === "minor" || severity === "major") && { severity }),
    ...(kind && { editKind: kind }),
  });
  if (!r.ok) return fail(r.refusal.message);
  return done(f, `Update #${r.value.seq} edited. It is still ${r.value.status}.`);
}

/** Take back a confirmed update (it becomes retconned); the one it had replaced stands again. */
export async function undoUpdate(_: ActionState, f: FormData): Promise<ActionState> {
  const r = await (await app()).engine.userUndoUpdate(req(f, "updateId"));
  if (!r.ok) return fail(r.refusal.message);
  return done(f, `Update #${r.value.update.seq} undone.${r.value.restored ? ` #${r.value.restored.seq} stands again.` : ""}`);
}

export async function bringBackUpdate(_: ActionState, f: FormData): Promise<ActionState> {
  const r = await (await app()).engine.userBringBackUpdate(req(f, "updateId"));
  if (!r.ok) return fail(r.refusal.message);
  return done(f, `Update #${r.value.seq} is confirmed again.`);
}

export async function approveAllMinor(_: ActionState, f: FormData): Promise<ActionState> {
  const scope = await campaignScope(req(f, "campaignId"));
  const approved = await (await app()).views.approveVisibleMinor(scope);
  return done(f, approved.length ? `Approved ${approved.length} minor update${approved.length === 1 ? "" : "s"}.` : "No minor updates to approve.");
}

/** Approve one scene's updates together (UX review #23); parked conflicts stay for their own decision. */
export async function approveScene(_: ActionState, f: FormData): Promise<ActionState> {
  const scope = await campaignScope(req(f, "campaignId"));
  const approved = await (await app()).views.approveVisibleScene(scope, req(f, "sceneId"));
  return done(f, approved.length ? `Approved ${approved.length} update${approved.length === 1 ? "" : "s"} from that scene.` : "Nothing in that scene to approve.");
}

// ---------------- campaign dashboard ----------------

export async function editVoiceAnchor(_: ActionState, f: FormData): Promise<ActionState> {
  const avoid = str(f, "avoidList");
  const r = await (await app()).engine.editVoiceAnchor({
    campaignId: req(f, "campaignId"),
    sample: req(f, "sample"),
    ...(str(f, "profile") !== undefined && { profile: str(f, "profile") }),
    ...(str(f, "interiorLevel") !== undefined && { interiorLevel: str(f, "interiorLevel") }),
    ...(avoid !== undefined && { avoidList: avoid.split("\n") }),
  });
  if (!r.ok) return fail(r.refusal.message);
  return done(f, "Voice saved. The GM checks every scene against it from the next one.");
}

// ---------------- recaps and favorite passages (drift reduction round 2) ----------------

/** Approve a chapter recap as the GM wrote it, or save the user's own text (which counts as approved). */
export async function saveRecap(_: ActionState, f: FormData): Promise<ActionState> {
  const recap = str(f, "recap");
  const r = await (await app()).engine.userEditRecap({ chapterId: req(f, "chapterId"), approve: true, ...(recap !== undefined && { recap }) });
  if (!r.ok) return fail(r.refusal.message);
  return done(f, recap !== undefined ? "Recap saved and approved. The next chat starts from it." : "Recap approved. The next chat starts from it.");
}

export async function addPassage(_: ActionState, f: FormData): Promise<ActionState> {
  const r = await (await app()).engine.userAddPassage({ campaignId: req(f, "campaignId"), passage: req(f, "passage") });
  if (!r.ok) return fail(r.refusal.message);
  return done(f, "Favorite saved. It joins the rotation from the next scene.");
}

/** Pin, unpin, retire or bring back a favorite passage: the button sends one of pinned=1|0 or retired=1|0. */
export async function updatePassage(_: ActionState, f: FormData): Promise<ActionState> {
  const flag = (k: string) => (str(f, k) === undefined ? undefined : str(f, k) === "1");
  const pinned = flag("pinned");
  const retired = flag("retired");
  const r = await (await app()).engine.userUpdatePassage({ passageId: req(f, "passageId"), ...(pinned !== undefined && { pinned }), ...(retired !== undefined && { retired }) });
  if (!r.ok) return fail(r.refusal.message);
  return done(f, retired === true ? "Retired. It no longer comes back in scenes." : retired === false ? "Back in the rotation." : pinned ? "Pinned. It comes back in every scene." : "Unpinned. It rotates with the others.");
}

export async function editRuling(_: ActionState, f: FormData): Promise<ActionState> {
  const retire = str(f, "retire");
  const rule = f.get("rule");
  const kind = str(f, "kind") as "canon" | "voice" | "character_inner_life" | "play" | undefined;
  const r = await (await app()).engine.userEditRuling({
    campaignId: req(f, "campaignId"),
    rulingId: req(f, "rulingId"),
    ...(typeof rule === "string" && { rule }),
    ...(kind && { kind }),
    ...(retire !== undefined && { retire: retire === "1" }),
  });
  if (!r.ok) return fail(r.refusal.message);
  return done(f, retire === "1" ? "Retired. The GM no longer sees it." : retire === "0" ? "Brought back." : "Rule saved. The GM sees it from the next scene.");
}

export async function setApprovalMode(_: ActionState, f: FormData): Promise<ActionState> {
  const mode = req(f, "mode") as "review" | "batch" | "autopilot" | "mixed";
  const minor = str(f, "minor") as "review" | "batch" | "autopilot" | undefined;
  const major = str(f, "major") as "review" | "batch" | "autopilot" | undefined;
  const r = await (await app()).engine.setApprovalMode(req(f, "campaignId"), mode, minor && major ? { minor, major } : undefined);
  if (!r.ok) return fail(r.refusal.message);
  return done(f, "Approval mode saved.");
}

// ---------------- new page ----------------

const SOURCES = ["canon", "invention", "unverified"] as const;

/** A page the user writes by hand (UX review #5): confirmed at once, then opened so they can fill in its sections. */
export async function createPage(_: ActionState, f: FormData): Promise<ActionState> {
  const type = TYPES.find((t) => t === str(f, "type"));
  if (!type) return fail("Choose what kind of page this is.");
  const name = req(f, "name").trim();
  if (!name) return fail("Give the page a name.");
  const campaignId = str(f, "campaignId") || null;
  const r = await (await app()).engine.userCreateEntity({
    worldId: req(f, "worldId"),
    campaignId,
    type,
    name,
    aliases: (str(f, "aliases") ?? "").split(",").map((a) => a.trim()).filter(Boolean),
    source: SOURCES.find((s) => s === str(f, "source")) ?? "canon",
    summary: (str(f, "summary") ?? "").trim(),
  });
  if (!r.ok) {
    if (r.refusal.rule === "duplicate" && r.refusal.ref) {
      const res = await (await app()).engine.storage.resolveEntity(req(f, "worldId"), r.refusal.ref, { campaignId });
      const other = res.status === "resolved" ? res.entity.name : r.refusal.ref;
      const taken = r.refusal.message.match(/^"([^"]+)"/)?.[1] ?? name;
      return fail(`“${taken}” is already used by ${other}. Open that page and add to it, or pick another name.`);
    }
    return fail(r.refusal.message);
  }
  revalidatePath("/", "layout");
  redirect(`${req(f, "base")}/e/${r.value.slug}`);
}

// ---------------- timeline (SPEC "Timelines") ----------------

const list = (s: string | undefined) => (s ?? "").split(",").map((x) => x.trim()).filter(Boolean);

/** Add an entry (no entryId) or change one. In a campaign, a new entry joins that campaign's own history. */
export async function writeTimelineEntry(_: ActionState, f: FormData): Promise<ActionState> {
  const entryId = str(f, "entryId");
  const after = str(f, "after");
  const r = await (await app()).engine.userWriteTimeline({
    worldId: req(f, "worldId"),
    campaignId: str(f, "campaignId") || null,
    ...(entryId && { entry_id: entryId }),
    when: str(f, "when") ?? "",
    title: str(f, "title") ?? "",
    body: str(f, "body") ?? "",
    entities: list(str(f, "entities")),
    visibility: str(f, "visibility") === "secret" ? "secret" : "public",
    ...(after && { after }),
  });
  if (!r.ok) return fail(r.refusal.message);
  return done(f, entryId ? "Saved." : "Added to the timeline.");
}

/** Move an entry: `after` is the entry it should follow, or "start". */
export async function moveTimelineEntry(_: ActionState, f: FormData): Promise<ActionState> {
  const r = await (await app()).engine.userWriteTimeline({ worldId: req(f, "worldId"), campaignId: str(f, "campaignId") || null, entry_id: req(f, "entryId"), after: req(f, "after") });
  if (!r.ok) return fail(r.refusal.message);
  return done(f, "Moved.");
}

/** Take an entry off the timeline. The row stays, and Removed entries can put it back. */
export async function removeTimelineEntry(_: ActionState, f: FormData): Promise<ActionState> {
  const r = await (await app()).engine.userWriteTimeline({ worldId: req(f, "worldId"), campaignId: str(f, "campaignId") || null, entry_id: req(f, "entryId"), remove: true });
  if (!r.ok) return fail(r.refusal.message);
  return done(f, "Removed from the timeline.");
}

export async function entriesFromTimelinePage(_: ActionState, f: FormData): Promise<ActionState> {
  const r = await (await app()).engine.entriesFromTimelinePage(req(f, "worldId"));
  if (!r.ok) return fail(r.refusal.message);
  return done(f, `Made ${r.value.length} entries from the Timeline page.`);
}

export async function restoreTimelineEntry(_: ActionState, f: FormData): Promise<ActionState> {
  const r = await (await app()).engine.userWriteTimeline({ worldId: req(f, "worldId"), campaignId: str(f, "campaignId") || null, entry_id: req(f, "entryId"), remove: false });
  if (!r.ok) return fail(r.refusal.message);
  return done(f, "Back on the timeline.");
}
