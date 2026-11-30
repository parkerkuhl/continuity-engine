// Coherence round C (Parker asked for all eight "help Claude" ideas, 2026-11-30): the GM health read model behind
// the web app's GM health page. Stored data only; GM view only.
import { describe, expect, it } from "vitest";
import { RulesEngine, WebViews } from "../src";
import { USER, seed, setup } from "./helpers";

describe("GM health", () => {
  it("reports missing story times, voice cards, agendas, labels, the review backlog and standing checks", async () => {
    const base = await setup();
    await seed(base.storage, base.world.id);
    const campaign = await base.storage.createCampaign({ worldId: base.world.id, ownerId: base.user.id, name: "Run", approvalMode: "autopilot" }, USER);
    const engine = new RulesEngine(base.storage);
    const opened = await engine.openCampaign(campaign.id);
    if (!opened.ok) throw new Error(opened.refusal.message);
    const sessionId = opened.value.session.id;
    await engine.createEntity({ worldId: base.world.id, campaignId: campaign.id, type: "character", name: "Marro", source: "ruling", summary: "The PC." });
    await engine.updateCampaign({ sessionId, pcSheet: { name: "Marro" } });
    const log = async (summary: string, rest: Partial<Parameters<RulesEngine["logScene"]>[0]> = {}) => {
      const r = await engine.logScene({ sessionId, summary, present: ["Marro", "Rickard Snow"], updates: [], ...rest });
      if (!r.ok) throw new Error(r.refusal.message);
    };
    await log("One.", { storyTime: "Dawn" });
    await log("Two.");
    await log("Three.", { updates: [{ entities: ["rickard-snow"], tags: ["ch-01"], type: "death", severity: "major", body: "Rickard falls.", knows: ["Marro"] }] });

    const h = await engine.health((await base.storage.getCampaign(campaign.id))!);
    expect(h.loggedScenes).toBe(3);
    expect(h.missingStoryTime.map((s) => s.number)).toEqual([2, 3]);
    expect(h.missingVoice.map((m) => m.entity.slug)).toEqual(["rickard-snow"]);
    expect(h.missingAgendas.map((m) => m.entity.slug)).toEqual(["rickard-snow"]);
    expect(h.missingToPc.map((e) => e.slug)).toContain("rickard-snow");
    expect(h.updates).toMatchObject({ live: 1, proposed: 0, missingStoryTime: 1 });
    expect(h.checks.map((c) => [c.kind, c.entity.slug])).toEqual([["fact_not_updated", "rickard-snow"]]);

    const views = new WebViews(engine);
    const scope = (await views.scope({ worldId: base.world.id, campaignId: campaign.id }))!;
    expect(await views.gmHealth({ ...scope, spoilers: false })).toBeNull();
    expect((await views.gmHealth({ ...scope, spoilers: true }))?.loggedScenes).toBe(3);
  });
});
