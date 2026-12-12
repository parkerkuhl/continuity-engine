// Coherence phase 2 (Parker asked for all seven coherence ideas, 2026-11-29): a current-state digest in
// get_context, a confirmed update retiring the one it supersedes, the story clock, and threads gone quiet.
import { describe, expect, it } from "vitest";
import { RulesEngine, STALE_THREAD_SCENES, digestUpdates, exportCampaign, importCampaign, type Update } from "../src";
import { USER, seed, setup } from "./helpers";

async function game() {
  const base = await setup();
  const pages = await seed(base.storage, base.world.id);
  const campaign = await base.storage.createCampaign({ worldId: base.world.id, ownerId: base.user.id, name: "Run 1", approvalMode: "autopilot" }, USER);
  const engine = new RulesEngine(base.storage);
  const opened = await engine.openCampaign(campaign.id);
  if (!opened.ok) throw new Error(opened.refusal.message);
  const sessionId = opened.value.session.id;
  await engine.createEntity({ worldId: base.world.id, campaignId: campaign.id, type: "character", name: "Marro", source: "ruling", summary: "The PC." });
  await engine.createEntity({ worldId: base.world.id, type: "item", name: "Iron Signet", source: "invention", summary: "A ring." });
  await engine.updateCampaign({ sessionId, pcSheet: { name: "Marro" }, asOf: "Spring, year 3" });
  const ctx = async (present: string[], place?: string) => {
    const r = await engine.getContext({ sessionId, present, ...(place && { place }), full: true });
    if (!r.ok) throw new Error(r.refusal.message);
    return r.value;
  };
  const log = async (summary: string, present: string[], rest: Partial<Parameters<RulesEngine["logScene"]>[0]> = {}) => {
    const r = await engine.logScene({ sessionId, summary, present, updates: [], ...rest });
    if (!r.ok) throw new Error(r.refusal.message);
    return r.value;
  };
  return { ...base, ...pages, campaign, engine, sessionId, ctx, log };
}

const u = (seq: number, type: Update["type"], severity: Update["severity"], entityIds: string[], extra: Partial<Update> = {}) =>
  ({ id: `u${seq}`, seq, type, severity, entityIds, conflictsWith: null, ...extra }) as Update;

describe("Current-state digest", () => {
  it("keeps the newest location and faction update for a character, every major, conflicts and the newest minor ones of each type", () => {
    const list = [
      u(1, "location", "minor", ["m"]),
      u(2, "location", "major", ["m", "h"]),
      u(3, "death", "major", ["x"]),
      ...Array.from({ length: 8 }, (_, i) => u(4 + i, "new-fact", "minor", ["m"])),
      u(12, "status-change", "minor", ["m"], { conflictsWith: { type: "update", id: "u1" } }),
      u(16, "status-change", "minor", ["m"]),
      u(13, "location", "minor", ["m"]),
      u(14, "item", "minor", ["m", "ring"]),
      u(15, "item", "minor", ["m", "sword"]),
    ];
    const d = digestUpdates(list, { type: "character" });
    // #1 and #2 sit behind #13; #4 to #7 are the oldest of eight minor new facts; the lone minor status change and a
    // character's item updates all stay, however many new facts come after them.
    expect(d.folded).toEqual([1, 2, 4, 5, 6, 7]);
    expect(["u3", "u12", "u14", "u15", "u16"].every((id) => d.keep.has(id))).toBe(true);
    // On an item's own page, only its newest item update is current.
    expect(digestUpdates([u(1, "item", "minor", ["ring", "m"]), u(2, "item", "minor", ["ring", "h"])], { type: "item" }).folded).toEqual([1]);
  });

  it("get_context folds older updates and says so; read_entity still shows them all", async () => {
    const g = await game();
    await g.ctx(["Marro", "Rickard Snow"]);
    await g.log("Travel.", ["Marro", "Rickard Snow"], {
      updates: [
        { entities: ["rickard-snow"], type: "location", severity: "minor", body: "Rickard rides to Volantis.", knows: ["Marro"] },
        { entities: ["rickard-snow"], type: "location", severity: "minor", body: "Rickard rides on to Braavos.", knows: ["Marro"] },
      ],
    });
    const c = await g.ctx(["Marro", "Rickard Snow"]);
    const rickard = c.entities.find((e) => e.entity.slug === "rickard-snow")!;
    const shown = rickard.items.flatMap((i) => (i.kind === "update" ? [i.update.bodyMd] : []));
    expect(shown).toEqual(["Rickard rides on to Braavos."]);
    expect(rickard.folded.updates).toEqual([1]);
    const full = await g.engine.readEntity({ sessionId: g.sessionId, ref: "rickard-snow" });
    expect(full.ok && full.value.context.items.filter((i) => i.kind === "update")).toHaveLength(2);
  });
});

describe("Superseding in play", () => {
  it("a confirmed update that supersedes another marks the old one superseded, so it drops out of context", async () => {
    const g = await game();
    await g.ctx(["Marro", "Rickard Snow"]);
    await g.log("Wounded.", ["Marro", "Rickard Snow"], { updates: [{ entities: ["rickard-snow"], type: "status-change", severity: "minor", body: "Rickard's arm is broken.", knows: ["Marro"] }] });
    await g.ctx(["Marro", "Rickard Snow"]);
    await g.log("Healed.", ["Marro", "Rickard Snow"], { updates: [{ entities: ["rickard-snow"], type: "status-change", severity: "minor", body: "Rickard's arm has healed.", knows: ["Marro"], supersedes: 1 }] });
    const old = await g.storage.getUpdateBySeq(g.campaign.id, 1);
    expect(old?.status).toBe("superseded");
    const v = await g.storage.listVersions({ objectType: "update", objectId: old!.id });
    expect(v.at(-1)?.reason).toMatch(/superseded by #2/);
  });

  it("superseding a confirmed major update still parks the new one as a conflict and leaves the old one", async () => {
    const g = await game();
    await g.ctx(["Marro", "Rickard Snow"]);
    await g.log("Dies.", ["Marro", "Rickard Snow"], { updates: [{ entities: ["rickard-snow"], type: "death", severity: "major", body: "Rickard dies.", knows: ["Marro"] }] });
    await g.ctx(["Marro", "Rickard Snow"]);
    const r = await g.log("Lives?", ["Marro"], { updates: [{ entities: ["rickard-snow"], type: "status-change", severity: "minor", body: "Rickard lived.", knows: ["Marro"], supersedes: 1 }] });
    expect(r.results[0]!.ok && r.results[0]!.status).toBe("proposed");
    expect((await g.storage.getUpdateBySeq(g.campaign.id, 1))?.status).toBe("confirmed");
  });
});

describe("Story clock", () => {
  it("log_scene story_time moves the story's now, fills in updates without one, and survives a campaign export", async () => {
    const g = await game();
    let c = await g.ctx(["Marro"]);
    expect(c.recap.now).toBe("Spring, year 3");
    await g.log("Dawn.", ["Marro"], {
      storyTime: "Dawn, day 2",
      updates: [
        { entities: ["marro"], type: "new-fact", severity: "minor", body: "Marro wakes.", knows: ["Marro"] },
        { entities: ["marro"], type: "new-fact", severity: "minor", body: "A dream of the day before.", knows: ["Marro"], story_time: "Night, day 1" },
      ],
    });
    await g.ctx(["Marro"]);
    await g.log("Nothing dated.", ["Marro"]);
    c = await g.ctx(["Marro"]);
    expect(c.recap.now).toBe("Dawn, day 2");
    expect(c.recap.asOf).toBe("Spring, year 3");
    expect(c.recap.recent.map((r) => r.scene.storyTime)).toEqual([null, "Dawn, day 2"]);
    const ups = await g.storage.listUpdates(g.campaign.id);
    expect(ups.map((x) => x.storyTime)).toEqual(["Dawn, day 2", "Night, day 1"]);
    const opened = await g.engine.openCampaign(g.campaign.id);
    expect(opened.ok && opened.value.storyNow).toBe("Dawn, day 2");

    const files = await exportCampaign(g.storage, g.campaign.id);
    const chapter = [...files.entries()].find(([k]) => k.endsWith("chapters/ch-01.md"))![1];
    expect(chapter).toContain("story_time");
    const copy = await setup();
    const r = await importCampaign(copy.storage, files, { ownerId: copy.user.id, meta: USER });
    const scenes = await copy.storage.listScenes(r.campaign.id);
    expect(scenes.map((x) => x.storyTime)).toContain("Dawn, day 2");
  });
});

describe("Threads gone quiet", () => {
  it("open_campaign and close_chapter list open threads untouched for STALE_THREAD_SCENES logged scenes", async () => {
    const g = await game();
    await g.ctx(["Marro"]);
    await g.log("Threads open.", ["Marro"], { threadChanges: [{ title: "The debt" }, { title: "The letter" }] });
    for (let i = 0; i < STALE_THREAD_SCENES; i++) {
      await g.ctx(["Marro"]);
      await g.log(`Scene ${i}.`, ["Marro"], i === 2 ? { threadChanges: [{ thread: "The letter", body: "A seal is found." }] } : {});
    }
    const opened = await g.engine.openCampaign(g.campaign.id);
    expect(opened.ok && opened.value.staleThreads.map((x) => [x.thread.title, x.scenesSince])).toEqual([["The debt", STALE_THREAD_SCENES]]);
    const closed = await g.engine.closeChapter({ sessionId: opened.ok ? opened.value.session.id : "", title: "One", summary: "x" });
    expect(closed.ok && closed.value.staleThreads.map((x) => x.thread.title)).toEqual(["The debt"]);
  });
});
