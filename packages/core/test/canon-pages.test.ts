// Canon pages and refresh_voice bookkeeping (Parker's pick, 2026-12-02; SPEC "Canon pages"): canon characters get
// a fill nudge until their page carries the canon slots, and each refresh_voice call is stamped on its scene.
import { describe, expect, it } from "vitest";
import { CANON_SLOTS, RulesEngine } from "../src";
import { USER, setup } from "./helpers";

async function game() {
  const base = await setup();
  const campaign = await base.storage.createCampaign({ worldId: base.world.id, ownerId: base.user.id, name: "Run 1", approvalMode: "autopilot" }, USER);
  const engine = new RulesEngine(base.storage);
  const opened = await engine.openCampaign(campaign.id);
  if (!opened.ok) throw new Error(opened.refusal.message);
  const sessionId = opened.value.session.id;
  await engine.createEntity({ worldId: base.world.id, type: "character", name: "Gail", source: "canon", summary: "The PC." });
  await engine.updateCampaign({ sessionId, pcSheet: { name: "Gail" } });
  const dancer = await engine.createEntity({
    worldId: base.world.id,
    campaignId: campaign.id,
    type: "character",
    name: "Dancer",
    source: "canon",
    summary: "A Sons of Ares lieutenant.",
    sections: [{ key: "appearance", heading: "Appearance", body: "Lean, scarred." }],
  });
  if (!dancer.ok) throw new Error(dancer.refusal.message);
  await engine.createEntity({ worldId: base.world.id, campaignId: campaign.id, type: "character", name: "Pell", source: "invention", summary: "A miner." });
  return { ...base, campaign, engine, sessionId, dancer: dancer.value };
}

describe("canon page gaps", () => {
  it("lists the canon slots a canon character lacks, and nothing for invented characters", async () => {
    const g = await game();
    const gaps = await g.engine.canonGapsOf(g.dancer.id, g.campaign.id);
    expect(gaps).toEqual(["To the PC", ...CANON_SLOTS.filter((s) => s !== "Appearance")]);
    const pell = await g.storage.resolveEntity(g.world.id, "Pell", { campaignId: g.campaign.id });
    expect(pell.status === "resolved" && (await g.engine.canonGapsOf(pell.entity.id, g.campaign.id))).toBeNull();
    // Outside a campaign there is no To the PC line to ask for.
    expect(await g.engine.canonGapsOf(g.dancer.id, null)).not.toContain("To the PC");
  });

  it("counts secret sections and voice variants as filled", async () => {
    const g = await game();
    await g.engine.readEntity({ sessionId: g.sessionId, ref: "Dancer" });
    const r = await g.engine.editEntity({
      sessionId: g.sessionId,
      entity: "Dancer",
      sections: [{ key: "background", heading: "Background", body: "Recruited from the mines." }],
      knows: ["Dancer"],
    });
    if (!r.ok) throw new Error(r.refusal.message);
    const v = await g.engine.editEntity({ sessionId: g.sessionId, entity: "Dancer", sections: [{ key: "speech", heading: "Speech", body: "Dry, patient." }] });
    if (!v.ok) throw new Error(v.refusal.message);
    expect(r.value.sections.some((s) => s.key === "background-secret")).toBe(true);
    const gaps = await g.engine.canonGapsOf(g.dancer.id, g.campaign.id);
    expect(gaps).not.toContain("Background");
    expect(gaps).not.toContain("Voice");
  });

  it("open_campaign and GM health list thin canon pages, not the PC, until they are filled", async () => {
    const g = await game();
    const opened = await g.engine.openCampaign(g.campaign.id);
    if (!opened.ok) throw new Error(opened.refusal.message);
    expect(opened.value.thinCanon.map((x) => x.entity.name)).toEqual(["Dancer"]);
    expect((await g.engine.health(opened.value.campaign)).thinCanon.map((x) => x.entity.name)).toEqual(["Dancer"]);

    const sessionId = opened.value.session.id;
    await g.engine.readEntity({ sessionId, ref: "Dancer" });
    const r = await g.engine.editEntity({
      sessionId,
      entity: "Dancer",
      sections: [
        { key: "to-the-pc", heading: "To the PC", body: "Recruiter" },
        ...["Background", "Personality", "Voice", "Wants", "Relationships"].map((h) => ({ key: h.toLowerCase(), heading: h, body: `${h} text.` })),
      ],
    });
    if (!r.ok) throw new Error(r.refusal.message);
    expect(await g.engine.canonGapsOf(g.dancer.id, g.campaign.id)).toEqual([]);
    expect(await g.engine.thinCanon(opened.value.campaign)).toEqual([]);
  });
});

describe("refresh_voice bookkeeping", () => {
  it("stamps each call on the scene without a versions row, and GM health counts them", async () => {
    const g = await game();
    const ctx = await g.engine.getContext({ sessionId: g.sessionId, present: ["Gail", "Dancer"] });
    if (!ctx.ok) throw new Error(ctx.refusal.message);
    const versions = (await g.storage.listVersions({})).length;
    const a = await g.engine.refreshVoice({ sessionId: g.sessionId });
    const b = await g.engine.refreshVoice({ sessionId: g.sessionId });
    if (!a.ok || !b.ok) throw new Error("refresh refused");
    expect(a.value.scene!.voiceRefreshes).toHaveLength(1);
    expect(b.value.scene!.voiceRefreshes).toHaveLength(2);
    // write_scene reads the voice for another model, which isn't the GM refreshing it
    expect((await g.engine.refreshVoice({ sessionId: g.sessionId, count: false })).ok).toBe(true); // the logged count below stays 2
    expect((await g.storage.listVersions({})).length).toBe(versions);

    const logged = await g.engine.logScene({ sessionId: g.sessionId, summary: "They meet.", present: ["Gail", "Dancer"], updates: [] });
    if (!logged.ok) throw new Error(logged.refusal.message);
    expect(logged.value.scene.voiceRefreshes).toHaveLength(2);
    const health = await g.engine.health((await g.storage.getCampaign(g.campaign.id))!);
    expect(health.voiceRefreshes).toEqual([{ scene: { id: logged.value.scene.id, chapter: 1, number: 1, logged: true }, count: 2, last: b.value.scene!.voiceRefreshes[1] }]);
  });
});
