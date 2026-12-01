// Drift reduction round 2 (Parker's go-ahead, 2026-12-01; SPEC "Chapter recaps" and "Favorite passages"): recaps
// written at close_chapter and approved (optionally) by the user, and favorite passages rotating into each scene.
import { describe, expect, it } from "vitest";
import { MAX_PINNED_SHOWN, PASSAGE_WORDS, PASSAGES_PER_SCENE, RulesEngine, exportCampaign, importCampaign, pickPassages, type VoicePassage } from "../src";
import { USER, setup } from "./helpers";

async function game() {
  const base = await setup();
  const campaign = await base.storage.createCampaign({ worldId: base.world.id, ownerId: base.user.id, name: "Run 1", approvalMode: "autopilot" }, USER);
  const engine = new RulesEngine(base.storage);
  const opened = await engine.openCampaign(campaign.id);
  if (!opened.ok) throw new Error(opened.refusal.message);
  const sessionId = opened.value.session.id;
  await engine.createEntity({ worldId: base.world.id, type: "character", name: "Marro", source: "ruling", summary: "The PC." });
  await engine.updateCampaign({ sessionId, pcSheet: { name: "Marro" } });
  await engine.setVoiceAnchor({ campaignId: campaign.id, sample: "Rain on the wall.", profile: "Clipped.", interiorLevel: "deep" });
  const log = async (summary = "A scene.") => {
    const r = await engine.logScene({ sessionId, summary, present: ["Marro"], updates: [] });
    if (!r.ok) throw new Error(r.refusal.message);
    return r.value;
  };
  const close = async (recap?: string) => {
    const r = await engine.closeChapter({ sessionId, title: "The Gate", summary: "Marro got through the gate.", ...(recap !== undefined && { recap }) });
    if (!r.ok) throw new Error(r.refusal.message);
    return r.value;
  };
  const save = async (passage: string) => {
    const r = await engine.savePassage({ sessionId, passage });
    if (!r.ok) throw new Error(r.refusal.message);
    return r.value;
  };
  return { ...base, campaign, engine, sessionId, log, close, save };
}

const RECAP = "### What happened\nMarro got through the gate.\n\n### Where people stand\n- Hesse: hurt, at the inn.";

describe("chapter recaps", () => {
  it("close_chapter stores the recap as proposed and says which chapter comes next", async () => {
    const g = await game();
    await g.log();
    const closed = await g.close(RECAP);
    expect(closed.chapter.recapMd).toBe(RECAP);
    expect(closed.chapter.recapStatus).toBe("proposed");
    expect(closed.nextChapter).toBe(2);
  });

  it("stores no recap when none is given, and refuses a ## heading inside one", async () => {
    const g = await game();
    await g.log();
    const bad = await g.engine.closeChapter({ sessionId: g.sessionId, title: "T", summary: "S", recap: "## Oops\nx" });
    expect(bad.ok).toBe(false);
    expect((await g.storage.listChapters(g.campaign.id))).toHaveLength(0);
    const closed = await g.close();
    expect(closed.chapter.recapStatus).toBe("none");
  });

  it("open_campaign returns the newest recap, approved or not", async () => {
    const g = await game();
    await g.log();
    await g.close("First recap.");
    await g.log();
    await g.close();
    await g.log();
    await g.close("Third recap.");
    const o = await g.engine.openCampaign(g.campaign.id);
    if (!o.ok) throw new Error(o.refusal.message);
    expect(o.value.recap!.number).toBe(3);
    expect(o.value.recap!.recapMd).toBe("Third recap.");
    expect(o.value.recap!.recapStatus).toBe("proposed");
  });

  it("the user approves it or edits it (an edit counts as approved), and the next chat's change feed shows it", async () => {
    const g = await game();
    await g.log();
    const { chapter } = await g.close(RECAP);
    const approved = await g.engine.userEditRecap({ chapterId: chapter.id, approve: true });
    if (!approved.ok) throw new Error(approved.refusal.message);
    expect(approved.value.recapStatus).toBe("approved");
    expect(approved.value.recapMd).toBe(RECAP);
    const edited = await g.engine.userEditRecap({ chapterId: chapter.id, recap: "  Marro is through.  " });
    if (!edited.ok) throw new Error(edited.refusal.message);
    expect(edited.value).toMatchObject({ recapMd: "Marro is through.", recapStatus: "approved" });
    const o = await g.engine.openCampaign(g.campaign.id);
    if (!o.ok) throw new Error(o.refusal.message);
    expect(o.value.changes.map((c) => c.label)).toContain("chapter recaps");
  });

  it("refuses an empty recap, approving a chapter with none, and a missing chapter", async () => {
    const g = await game();
    await g.log();
    const { chapter } = await g.close();
    expect((await g.engine.userEditRecap({ chapterId: chapter.id, approve: true })).ok).toBe(false);
    expect((await g.engine.userEditRecap({ chapterId: chapter.id, recap: "   " })).ok).toBe(false);
    expect((await g.engine.userEditRecap({ chapterId: "nope", approve: true })).ok).toBe(false);
  });

  it("an approval can be undone by restoring the chapter's earlier version", async () => {
    const g = await game();
    await g.log();
    const { chapter } = await g.close(RECAP);
    await g.engine.userEditRecap({ chapterId: chapter.id, approve: true });
    const versions = (await g.storage.listVersions({ objectType: "chapter", objectId: chapter.id })).filter((v) => v.author === "user");
    expect(versions).toHaveLength(1);
    const r = await g.engine.restoreVersion(versions[0]!.id, "forward", "before");
    if (!r.ok) throw new Error(r.refusal.message);
    expect((await g.storage.getChapter(chapter.id))!.recapStatus).toBe("proposed");
  });
});

const p = (id: string, pinned = false, retired = false): VoicePassage => ({ id, campaignId: "c", bodyMd: id, sceneId: null, pinned, retired, createdAt: id });

describe("favorite passage rotation", () => {
  it("rotates unpinned passages by logged scene count", () => {
    const all = [p("a"), p("b"), p("c"), p("d")];
    expect(PASSAGES_PER_SCENE).toBe(2);
    expect(pickPassages(all, 0).map((x) => x.id)).toEqual(["a", "b"]);
    expect(pickPassages(all, 1).map((x) => x.id)).toEqual(["c", "d"]);
    expect(pickPassages(all, 2).map((x) => x.id)).toEqual(["a", "b"]);
    expect(pickPassages([p("a"), p("b"), p("c")], 1).map((x) => x.id)).toEqual(["c", "a"]);
  });

  it("puts pinned ones first, up to MAX_PINNED_SHOWN, and never shows a retired one", () => {
    expect(pickPassages([p("a"), p("b", true), p("c")], 0).map((x) => x.id)).toEqual(["b", "a"]);
    const pins = [p("p1", true), p("p2", true), p("p3", true), p("p4", true), p("x")];
    expect(pickPassages(pins, 0).map((x) => x.id)).toEqual(["p1", "p2", "p3"]);
    expect(MAX_PINNED_SHOWN).toBe(3);
    expect(pickPassages([p("a", false, true), p("b")], 0).map((x) => x.id)).toEqual(["b"]);
    expect(pickPassages([], 5)).toEqual([]);
  });
});

describe("favorite passages", () => {
  it("save_passage stores the passage against the latest scene, and a repeat returns the stored one", async () => {
    const g = await game();
    const scene = await g.log();
    const first = await g.save("The rain kept on.\nNobody spoke.");
    expect(first).toMatchObject({ existing: false, total: 1 });
    expect(first.passage.sceneId).toBe(scene.scene.id);
    const again = await g.save("  the rain kept on. nobody   spoke. ");
    expect(again).toMatchObject({ existing: true, total: 1 });
    expect(again.passage.id).toBe(first.passage.id);
  });

  it(`refuses a passage over ${PASSAGE_WORDS} words`, async () => {
    const g = await game();
    const long = "word ".repeat(PASSAGE_WORDS + 1);
    const r = await g.engine.savePassage({ sessionId: g.sessionId, passage: long });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.refusal.message).toContain(`${PASSAGE_WORDS + 1} words`);
    expect(await g.storage.listPassages(g.campaign.id)).toHaveLength(0);
  });

  it("two ride along in get_context's Before you write block and change as scenes are logged", async () => {
    const g = await game();
    for (const t of ["One.", "Two.", "Three.", "Four."]) await g.save(t);
    const ctx = async () => {
      const r = await g.engine.getContext({ sessionId: g.sessionId, present: ["Marro"] });
      if (!r.ok) throw new Error(r.refusal.message);
      return r.value.beforeYouWrite.passages.map((x) => x.body);
    };
    expect(await ctx()).toEqual(["One.", "Two."]);
    await g.log();
    expect(await ctx()).toEqual(["Three.", "Four."]);
    const refreshed = await g.engine.refreshVoice({ sessionId: g.sessionId });
    if (!refreshed.ok) throw new Error(refreshed.refusal.message);
    expect(refreshed.value.beforeYouWrite.passages.map((x) => x.body)).toEqual(["Three.", "Four."]);
    const o = await g.engine.openCampaign(g.campaign.id);
    if (!o.ok) throw new Error(o.refusal.message);
    expect(o.value.passages.map((x) => x.body)).toEqual(["Three.", "Four."]);
  });

  it("the user adds, pins and retires passages in the web app", async () => {
    const g = await game();
    const a = await g.engine.userAddPassage({ campaignId: g.campaign.id, passage: "Mine." });
    if (!a.ok) throw new Error(a.refusal.message);
    const b = await g.save("Yours.");
    const pinned = await g.engine.userUpdatePassage({ passageId: b.passage.id, pinned: true });
    expect(pinned.ok && pinned.value.pinned).toBe(true);
    const retired = await g.engine.userUpdatePassage({ passageId: a.value.id, retired: true });
    expect(retired.ok && retired.value.retired).toBe(true);
    expect((await g.storage.listPassages(g.campaign.id)).map((x) => x.bodyMd)).toEqual(["Yours."]);
    expect(await g.storage.listPassages(g.campaign.id, { includeRetired: true })).toHaveLength(2);
    const r = await g.engine.getContext({ sessionId: g.sessionId, present: ["Marro"] });
    if (!r.ok) throw new Error(r.refusal.message);
    expect(r.value.beforeYouWrite.passages).toEqual([{ id: b.passage.id, body: "Yours.", pinned: true }]);
    const tooLong = await g.engine.userAddPassage({ campaignId: g.campaign.id, passage: "w ".repeat(PASSAGE_WORDS + 5) });
    expect(tooLong.ok).toBe(false);
  });
});

describe("campaign export keeps recaps and passages", () => {
  it("round-trips the recap and its status, and each passage with its flags and scene", async () => {
    const g = await game();
    await g.log();
    const { chapter } = await g.close(RECAP);
    await g.engine.userEditRecap({ chapterId: chapter.id, approve: true });
    await g.save("Rain on the stones.");
    const second = await g.save("Then the bell.");
    await g.engine.userUpdatePassage({ passageId: second.passage.id, pinned: true });
    const third = await g.save("Gone.");
    await g.engine.userUpdatePassage({ passageId: third.passage.id, retired: true });
    const files = await exportCampaign(g.storage, g.campaign.id);
    const own = (f: Map<string, string>) => new Map([...f].filter(([k]) => k.startsWith("campaigns/")).map(([k, v]) => [k.replace(/^campaigns\/[^/]+\//, ""), v]));
    const before = own(files);
    expect(before.get("voice-passages.md")).toContain("pinned: true");
    expect(before.get("voice-passages.md")).toContain("scene: ch-01-s1");
    expect(before.get("voice-passages.md")).toContain("retired: true");
    expect(before.get("chapters/ch-01.md")).toContain("## Recap  <!-- {status: approved} -->");
    const imported = await importCampaign(g.storage, files, { ownerId: g.user.id, meta: USER, worldId: g.world.id });
    const after = own(await exportCampaign(g.storage, imported.campaign.id));
    expect(after.get("voice-passages.md")).toBe(before.get("voice-passages.md"));
    expect(after.get("chapters/ch-01.md")).toBe(before.get("chapters/ch-01.md"));
  });
});
