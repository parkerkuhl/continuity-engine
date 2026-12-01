// Drift reduction round 3 (Parker's go-ahead, 2026-12-01; SPEC "Prose check"): log_scene counts tells, avoid-list
// phrases and copied wording in the scene's prose, stores only the counts, and feeds them to the next scene.
import { describe, expect, it } from "vitest";
import { COPY_WORDS, RulesEngine, measureProse } from "../src";
import { USER, setup } from "./helpers";

const SAMPLE = "Ash settled on the sill and nobody swept it away before dawn.";

async function game() {
  const base = await setup();
  const campaign = await base.storage.createCampaign({ worldId: base.world.id, ownerId: base.user.id, name: "Run 1", approvalMode: "autopilot" }, USER);
  const engine = new RulesEngine(base.storage);
  const opened = await engine.openCampaign(campaign.id);
  if (!opened.ok) throw new Error(opened.refusal.message);
  const sessionId = opened.value.session.id;
  await engine.createEntity({ worldId: base.world.id, type: "character", name: "Marro", source: "ruling", summary: "The PC." });
  await engine.updateCampaign({ sessionId, pcSheet: { name: "Marro" } });
  await engine.setVoiceAnchor({ campaignId: campaign.id, sample: SAMPLE, profile: "Clipped.", interiorLevel: "deep", avoidList: ["Iron Will"] });
  const log = async (prose?: string) => {
    const r = await engine.logScene({ sessionId, summary: "A scene.", present: ["Marro"], updates: [], ...(prose !== undefined && { prose }) });
    if (!r.ok) throw new Error(r.refusal.message);
    return r.value;
  };
  return { ...base, campaign, engine, sessionId, log };
}

describe("measureProse", () => {
  it("counts tells, avoid-list phrases (once, as avoid), copied runs, repeated openings and dashes", () => {
    const prose = [
      "It was a testament to his iron will. The weight of it pressed down — again.",
      "He waited. The weight of the night held.",
      "He went out. Ash settled on the sill and nobody swept it away.",
    ].join("\n\n");
    const v = measureProse(prose, { tells: ["a testament to", "the weight of", "iron will"], avoid: ["Iron Will"], examples: [SAMPLE] });
    expect(v.tells).toEqual({ "a testament to": 1, "the weight of": 2 });
    expect(v.avoid).toEqual({ "iron will": 1 });
    expect(v.copied).toEqual(["ash settled on the sill and"]);
    expect(v.copied[0]!.split(" ")).toHaveLength(COPY_WORDS);
    expect(v.repeatedOpenings).toBe(1);
    expect(v.dashesPer1k).toBeGreaterThan(0);
    expect(v.tellsPer1k).toBeCloseTo((4 / v.words) * 1000, 0);
  });

  it("matches whole words only and finds nothing in clean prose", () => {
    const v = measureProse("Theweight of nothing. Rain, then a bell.", { tells: ["the weight of"], avoid: [], examples: [SAMPLE] });
    expect(v.tells).toEqual({});
    expect(v.copied).toEqual([]);
    expect(v.tellsPer1k).toBe(0);
  });
});

describe("log_scene prose", () => {
  it("returns the counts and stores them on the scene, never the prose", async () => {
    const g = await game();
    const prose = "It was a testament to the night. Something shifted in him.";
    const r = await g.log(prose);
    expect(r.voiceStats!.tells).toMatchObject({ "a testament to": 1, "something shifted": 1 });
    const stored = (await g.storage.listScenes(g.campaign.id))[0]!;
    expect(stored.voiceStats).toEqual(r.voiceStats);
    expect(JSON.stringify(await g.storage.dump())).not.toContain("Something shifted in him");
  });

  it("stores nothing without prose, and skips the built-in tells when the tells setting is off", async () => {
    const g = await game();
    expect((await g.log()).voiceStats).toBeNull();
    await g.engine.updateCampaign({ sessionId: g.sessionId, settings: { tells: "off" } });
    const r = await g.log("A testament to iron will.");
    expect(r.voiceStats!.tells).toEqual({});
    expect(r.voiceStats!.avoid).toEqual({ "iron will": 1 });
  });

  it("counts wording copied from a favorite passage", async () => {
    const g = await game();
    await g.engine.savePassage({ sessionId: g.sessionId, passage: "The bell rang seven times and then stopped for good." });
    const r = await g.log("Far off, the bell rang seven times and then stopped for good.");
    expect(r.voiceStats!.copied).toEqual(["the bell rang seven times and"]);
  });

  it("puts the last scene's counts in the next Before you write block", async () => {
    const g = await game();
    const logged = await g.log("The weight of it. The weight of all of it.");
    const ctx = await g.engine.getContext({ sessionId: g.sessionId, present: ["Marro"] });
    if (!ctx.ok) throw new Error(ctx.refusal.message);
    expect(ctx.value.beforeYouWrite.lastProse).toEqual({ scene: { id: logged.scene.id, chapter: 1, number: 1 }, stats: logged.voiceStats });
    const refreshed = await g.engine.refreshVoice({ sessionId: g.sessionId });
    if (!refreshed.ok) throw new Error(refreshed.refusal.message);
    expect(refreshed.value.beforeYouWrite.lastProse).toEqual(ctx.value.beforeYouWrite.lastProse);
  });

  it("gives the audit numbers when a voice audit is due, and GM health lists every checked scene", async () => {
    const g = await game();
    await g.log("Clean prose here.");
    await g.log();
    await g.log("A testament to the rain.");
    const fourth = await g.log("Rain again, plain.");
    expect(fourth.voiceAuditDue).toBe(true);
    expect(fourth.drift).toMatchObject({ scenes: 3, copied: 0 });
    expect(fourth.drift!.tellsPer1k).toBeGreaterThan(0);
    const h = await g.engine.health(g.campaign);
    expect(h.drift.map((x) => x.scene.number)).toEqual([1, 3, 4]);
  });
});
