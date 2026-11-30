// Coherence round B (Parker asked for all eight "help Claude" ideas, 2026-11-30): a leak check on log_scene, NPC
// agendas off-screen (GM notes of kind agenda), and a pacing line in get_context.
import { describe, expect, it } from "vitest";
import { RulesEngine, containsPhrase, sharedPhrase } from "../src";
import { USER, seed, setup } from "./helpers";

async function game() {
  const base = await setup();
  const pages = await seed(base.storage, base.world.id);
  const campaign = await base.storage.createCampaign({ worldId: base.world.id, ownerId: base.user.id, name: "Run 1", approvalMode: "autopilot", settings: { pacing: "slow burn" } }, USER);
  const engine = new RulesEngine(base.storage);
  const opened = await engine.openCampaign(campaign.id);
  if (!opened.ok) throw new Error(opened.refusal.message);
  const sessionId = opened.value.session.id;
  await engine.createEntity({ worldId: base.world.id, campaignId: campaign.id, type: "character", name: "Marro", source: "ruling", summary: "The PC." });
  await engine.updateCampaign({ sessionId, pcSheet: { name: "Marro" } });
  const ctx = async (present: string[], place?: string) => {
    const r = await engine.getContext({ sessionId, present, ...(place && { place }) });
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

const upd = (entities: string[], body: string, knows: string[], severity: "minor" | "major" = "minor") => ({ entities, tags: ["ch-01"], type: "status-change" as const, severity, body, knows });

describe("leak check", () => {
  it("sharedPhrase finds four shared words with real content, and ignores stopword runs", () => {
    expect(sharedPhrase("Marro guesses his mother was a Maegyr of Volantis.", "His mother was a Maegyr; he hides it.")).toBe("mother was a maegyr");
    expect(sharedPhrase("and it was in the", "it was in the")).toBeNull();
    expect(sharedPhrase("A quiet night.", "His mother was a Maegyr.")).toBeNull();
    expect(containsPhrase("They meet the Iron Bank's envoy.", "Iron Bank")).toBe("iron bank");
    expect(containsPhrase("He is dead.", "dead")).toBeNull();
  });

  it("flags a scene summary that repeats a secret section the PC doesn't know, in GM ONLY", async () => {
    const g = await game();
    const hiding = g.rickard.sections.find((s) => s.key === "hiding")!;
    await g.ctx(["Marro", "Rickard Snow"]);
    const r = await g.log(`Rickard drinks. ${hiding.bodyMd}`, ["Marro", "Rickard Snow"]);
    const leak = r.checks.find((c) => c.kind === "possible_leak")!;
    expect(leak).toMatchObject({ secret: true, entity: { slug: "rickard-snow" } });
    expect(leak.text).toContain("The scene summary repeats");
    expect(leak.text).toContain("secret section");
  });

  it("doesn't flag what the PC learned in the same call, or an update the PC isn't told", async () => {
    const g = await game();
    const hiding = g.rickard.sections.find((s) => s.key === "hiding")!;
    await g.ctx(["Marro", "Rickard Snow"]);
    const learned = await g.log(`Rickard confides: ${hiding.bodyMd}`, ["Marro", "Rickard Snow"], { secretsLearned: [{ entity: "rickard-snow", section: "hiding", by: ["Marro"] }] });
    expect(learned.checks.filter((c) => c.kind === "possible_leak")).toEqual([]);
    const npcOnly = await g.log("Rickard writes a letter.", ["Marro", "Rickard Snow"], { updates: [upd(["rickard-snow"], "Rickard owes the Iron Bank forty thousand dragons.", ["rickard-snow"])] });
    expect(npcOnly.checks.filter((c) => c.kind === "possible_leak")).toEqual([]);
  });

  it("flags an update the PC knows that repeats one only an NPC knows", async () => {
    const g = await game();
    await g.ctx(["Marro", "Rickard Snow"]);
    await g.log("Rickard writes a letter.", ["Marro", "Rickard Snow"], { updates: [upd(["rickard-snow"], "Rickard owes the Iron Bank forty thousand dragons.", ["rickard-snow"])] });
    const r = await g.log("Talk at supper.", ["Marro", "Rickard Snow"], { updates: [upd(["rickard-snow"], "Marro hears that Rickard owes the Iron Bank forty thousand.", ["Marro", "rickard-snow"])] });
    const leak = r.checks.find((c) => c.kind === "possible_leak")!;
    expect(leak.text).toMatch(/^Update #\d+ repeats "/);
  });
});

describe("NPC agendas", () => {
  it("get_context returns the agenda of a character present; close_chapter lists agendas and recurring characters without one", async () => {
    const g = await game();
    const w = await g.engine.gmWrite({ sessionId: g.sessionId, kind: "agenda", key: "rickard-snow", body: "Wants the Company's gold; quietly selling maps to Volantis." });
    if (!w.ok) throw new Error(w.refusal.message);
    const c = await g.ctx(["Marro", "Rickard Snow"]);
    expect(c.agendas.map((a) => [a.entity.slug, a.note.bodyMd])).toEqual([["rickard-snow", "Wants the Company's gold; quietly selling maps to Volantis."]]);
    expect((await g.ctx(["Marro"])).agendas).toEqual([]);

    await g.engine.createEntity({ worldId: g.world.id, type: "character", name: "Hesse", source: "invention", summary: "A sister." });
    for (let i = 0; i < 3; i++) await g.log(`Scene ${i}.`, ["Marro", "Hesse"]);
    const closed = await g.engine.closeChapter({ sessionId: g.sessionId, title: "One", summary: "Done." });
    if (!closed.ok) throw new Error(closed.refusal.message);
    expect(closed.value.agendas.map((a) => a.entity?.slug)).toEqual(["rickard-snow"]);
    expect(closed.value.missingAgendas.map((m) => [m.entity.slug, m.scenes])).toEqual([["hesse", 3]]);
  });
});

describe("pacing line", () => {
  it("counts the scene in the chapter, closed chapters' average, scenes since a major turn, and a place run", async () => {
    const g = await game();
    let c = await g.ctx(["Marro"], "Volantis");
    expect(c.pacing).toEqual({ chapter: 1, scene: 1, avgChapterScenes: null, sinceMajor: null, samePlace: 0, setting: "slow burn" });
    await g.log("Arrival.", ["Marro"], { place: "Volantis", updates: [upd(["Marro"], "Marro is exiled.", ["Marro"], "major")] });
    await g.ctx(["Marro"], "Volantis");
    await g.log("Market.", ["Marro"], { place: "Volantis" });
    await g.engine.closeChapter({ sessionId: g.sessionId, title: "One", summary: "x" });
    await g.ctx(["Marro"], "Volantis");
    await g.log("Docks.", ["Marro"], { place: "Volantis" });
    c = await g.ctx(["Marro"], "Volantis");
    expect(c.pacing).toEqual({ chapter: 2, scene: 2, avgChapterScenes: 2, sinceMajor: 2, samePlace: 3, setting: "slow burn" });
  });
});
