// Drift reduction round 1 (Parker's OK, 2026-12-01): the Before you write block that closes get_context, its facts to
// honor and voice cards, the built-in tell list, and the voice lines log_scene and open_campaign carry.
import { describe, expect, it } from "vitest";
import { DEFAULT_TELLS, FACTS_TO_HONOR, RulesEngine, clip } from "../src";
import { USER, seed, setup } from "./helpers";

async function game() {
  const base = await setup();
  const pages = await seed(base.storage, base.world.id);
  const campaign = await base.storage.createCampaign({ worldId: base.world.id, ownerId: base.user.id, name: "Run 1", approvalMode: "autopilot" }, USER);
  const engine = new RulesEngine(base.storage);
  const opened = await engine.openCampaign(campaign.id);
  if (!opened.ok) throw new Error(opened.refusal.message);
  const sessionId = opened.value.session.id;
  await engine.createEntity({ worldId: base.world.id, campaignId: campaign.id, type: "character", name: "Marro", source: "ruling", summary: "The PC.", sections: [{ key: "voice", heading: "Voice", body: "The PC's own voice." }] });
  await engine.createEntity({ worldId: base.world.id, type: "character", name: "Hesse", source: "invention", summary: "A sellsword.", sections: [{ key: "voice", heading: "Voice", body: "Short sentences. Calls him little brother." }] });
  await engine.createEntity({ worldId: base.world.id, type: "character", name: "Tamsin", source: "invention", summary: "A clerk.", sections: [{ key: "voice", heading: "Voice", body: "Never answers a question directly." }] });
  await engine.updateCampaign({ sessionId, pcSheet: { name: "Marro" } });
  await engine.setVoiceAnchor({ campaignId: campaign.id, sample: "Rain on the wall.\nThen nothing.", profile: "Clipped.", interiorLevel: "deep", avoidList: ["Iron will", "The weight of", "Triplet lists"] });
  const log = async (summary: string, present: string[], rest: Partial<Parameters<RulesEngine["logScene"]>[0]> = {}) => {
    const r = await engine.logScene({ sessionId, summary, present, updates: [], ...rest });
    if (!r.ok) throw new Error(r.refusal.message);
    return r.value;
  };
  const context = async (present: string[], place?: string) => {
    const r = await engine.getContext({ sessionId, present, ...(place && { place }) });
    if (!r.ok) throw new Error(r.refusal.message);
    return r.value;
  };
  return { ...base, ...pages, campaign, engine, sessionId, log, context };
}

const upd = (entities: string[], body: string, over: Record<string, unknown> = {}) => ({ entities, tags: ["ch-01"], type: "status-change" as const, severity: "minor" as const, body, knows: ["Marro"], ...over });

describe("Before you write: voice", () => {
  it("carries the sample, the avoid list with the built-in tells (deduped), and the habits", async () => {
    const g = await game();
    const b = (await g.context(["Marro", "Hesse"])).beforeYouWrite;
    expect(b.voice!.sample).toBe("Rain on the wall.\nThen nothing.");
    expect(b.voice!.avoid.slice(0, 2)).toEqual(["Iron will", "The weight of"]);
    expect(b.voice!.avoid.filter((p) => p.toLowerCase() === "the weight of")).toHaveLength(1);
    expect(b.voice!.avoid).toContain("a testament to");
    expect(b.voice!.habits).toEqual(["Triplet lists", ...DEFAULT_TELLS.habits]);
  });

  it("leaves the built-in tells out when the campaign's tells setting is off", async () => {
    const g = await game();
    await g.engine.updateCampaign({ sessionId: g.sessionId, settings: { tells: "off" } });
    const b = (await g.context(["Marro"])).beforeYouWrite;
    expect(b.voice!.avoid).toEqual(["Iron will", "The weight of"]);
    expect(b.voice!.habits).toEqual(["Triplet lists"]);
  });

  it("has no voice when the campaign has no anchor yet", async () => {
    const base = await setup();
    const campaign = await base.storage.createCampaign({ worldId: base.world.id, ownerId: base.user.id, name: "Bare", approvalMode: "autopilot" }, USER);
    const engine = new RulesEngine(base.storage);
    const opened = await engine.openCampaign(campaign.id);
    if (!opened.ok) throw new Error(opened.refusal.message);
    expect(opened.value.voice).toBeNull();
    const r = await engine.getContext({ sessionId: opened.value.session.id, present: [] });
    if (!r.ok) throw new Error(r.refusal.message);
    expect(r.value.beforeYouWrite.voice).toBeNull();
  });
});

describe("Before you write: voice cards", () => {
  it("lists the cards of the characters present, not the PC's and not anyone absent", async () => {
    const g = await game();
    const b = (await g.context(["Marro", "Hesse"], "Volantis")).beforeYouWrite;
    expect(b.voiceCards.map((v) => v.entity.name)).toEqual(["Hesse"]);
    expect(b.voiceCards[0]!.body).toBe("Short sentences. Calls him little brother.");
  });
});

describe("Before you write: facts to honor", () => {
  it("takes each page's newest status change and newest other major update, the PC first", async () => {
    const g = await game();
    await g.log("Hesse is hurt.", ["Marro", "Hesse"], { updates: [upd(["hesse"], "Hesse breaks her arm."), upd(["hesse"], "Hesse's arm is splinted.")] });
    await g.log("Marro's oath.", ["Marro", "Hesse"], {
      updates: [upd(["marro"], "Marro swore to find his sister.", { type: "new-fact", severity: "major" }), upd(["marro"], "Marro has a cough.")],
    });
    const facts = (await g.context(["Hesse", "Marro"])).beforeYouWrite.facts;
    expect(facts.map((f) => f.text)).toEqual([
      "Marro: Marro has a cough.",
      "Marro: Marro swore to find his sister.",
      "Hesse: Hesse's arm is splinted.",
    ]);
    expect(facts.every((f) => !f.secret)).toBe(true);
  });

  it("adds a status quick fact other than alive and an item's holder", async () => {
    const g = await game();
    await g.engine.editEntity({ worldId: g.world.id, entity: "tamsin", facts: { status: "missing" } });
    await g.engine.editEntity({ worldId: g.world.id, entity: "hesse", facts: { status: "alive" } });
    await g.engine.createEntity({ worldId: g.world.id, type: "item", name: "Iron Signet", source: "invention", summary: "A ring.", facts: { holder: "Hesse" } });
    const facts = (await g.context(["Marro", "Hesse", "Tamsin", "Iron Signet"])).beforeYouWrite.facts;
    expect(facts.map((f) => f.text)).toEqual(["Tamsin: Status: missing", "Iron Signet: Holder: Hesse"]);
  });

  it("marks a fact the PC doesn't know as secret", async () => {
    const g = await game();
    await g.log("Off-screen.", ["Hesse", "Tamsin"], { updates: [upd(["hesse"], "Hesse took a knife wound.", { knows: ["Tamsin"] })] });
    const facts = (await g.context(["Marro", "Hesse"])).beforeYouWrite.facts;
    expect(facts).toEqual([expect.objectContaining({ text: "Hesse: Hesse took a knife wound.", secret: true })]);
  });

  it("keeps at most FACTS_TO_HONOR and clips long ones", async () => {
    const g = await game();
    const long = `Hesse ${"walks a long way through the rain ".repeat(10)}`;
    await g.log("Long.", ["Marro", "Hesse"], { updates: [upd(["hesse"], long)] });
    for (const name of ["Rickard Snow", "Tamsin"]) await g.engine.editEntity({ worldId: g.world.id, entity: name, facts: { status: "missing" } });
    for (let i = 0; i < 5; i++) await g.engine.createEntity({ worldId: g.world.id, type: "character", name: `Ghost ${i}`, source: "invention", summary: "Gone.", facts: { status: "dead" } });
    const facts = (await g.context(["Marro", "Hesse", "Rickard Snow", "Tamsin", "Ghost 0", "Ghost 1", "Ghost 2", "Ghost 3", "Ghost 4"])).beforeYouWrite.facts;
    expect(facts).toHaveLength(FACTS_TO_HONOR);
    expect(facts[0]!.text).toBe(`Hesse: ${clip(long)}`);
    expect(facts[0]!.text.length).toBeLessThan(180);
    expect(facts[0]!.text.endsWith("…")).toBe(true);
  });
});

describe("log_scene and open_campaign carry the voice", () => {
  it("returns the voice lines on every logged scene and when a chat opens", async () => {
    const g = await game();
    const logged = await g.log("A scene.", ["Marro"]);
    expect(logged.voice!.sample).toBe("Rain on the wall.\nThen nothing.");
    expect(logged.voice!.avoid).toContain("a testament to");
    const opened = await g.engine.openCampaign(g.campaign.id);
    if (!opened.ok) throw new Error(opened.refusal.message);
    expect(opened.value.voice!.interiorLevel).toBe("deep");
  });
});

async function changes(g: Awaited<ReturnType<typeof game>>) {
  const r = await g.engine.changelog(g.campaign.id);
  if (!r.ok) throw new Error(r.refusal.message);
  return r.value.length;
}

describe("refresh_voice mid-scene", () => {
  it("returns the block for the open scene's cast without opening a scene or writing anything", async () => {
    const g = await game();
    await g.log("Hesse is hurt.", ["Marro", "Hesse"], { updates: [upd(["hesse"], "Hesse's arm is splinted.")] });
    const ctx = await g.context(["Hesse", "Marro"], "Volantis");
    const scenes = (await g.storage.listScenes(g.campaign.id)).length;
    const versions = await changes(g);
    const r = await g.engine.refreshVoice({ sessionId: g.sessionId });
    if (!r.ok) throw new Error(r.refusal.message);
    expect(r.value.scene!.id).toBe(ctx.scene.id);
    expect(r.value.beforeYouWrite).toEqual(ctx.beforeYouWrite);
    expect((await g.storage.listScenes(g.campaign.id)).length).toBe(scenes);
    expect(await changes(g)).toBe(versions);
  });

  it("falls back to the last logged scene, and to no scene at all", async () => {
    const g = await game();
    const empty = await g.engine.refreshVoice({ sessionId: g.sessionId });
    if (!empty.ok) throw new Error(empty.refusal.message);
    expect(empty.value.scene).toBeNull();
    expect(empty.value.beforeYouWrite.voiceCards).toEqual([]);
    await g.log("A talk.", ["Marro", "Hesse"]);
    const r = await g.engine.refreshVoice({ sessionId: g.sessionId });
    if (!r.ok) throw new Error(r.refusal.message);
    expect(r.value.scene!.loggedAt).not.toBeNull();
    expect(r.value.beforeYouWrite.voiceCards.map((v) => v.entity.name)).toEqual(["Hesse"]);
  });
});
