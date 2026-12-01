// Drift reduction round 3: what Claude reads from the prose check (SPEC "Prose check").
import { describe, expect, it } from "vitest";
import { RulesEngine, SqliteStorage } from "@continuity/core";
import { BEFORE_YOU_WRITE, GM_ONLY, renderContext, renderLogged } from "../src/render";

async function setup() {
  const storage = SqliteStorage.open(":memory:");
  const user = await storage.createUser({ name: "P" }, { author: "user" });
  const world = await storage.createWorld({ ownerId: user.id, name: "W", pitch: "", depth: "compact", defaultApprovalMode: "autopilot" }, { author: "user" });
  const campaign = await storage.createCampaign({ worldId: world.id, ownerId: user.id, name: "C", approvalMode: "autopilot" }, { author: "user" });
  const engine = new RulesEngine(storage);
  const opened = await engine.openCampaign(campaign.id);
  if (!opened.ok) throw new Error(opened.refusal.message);
  const sessionId = opened.value.session.id;
  await engine.createEntity({ worldId: world.id, type: "character", name: "Marro", source: "ruling", summary: "The PC." });
  await engine.updateCampaign({ sessionId, pcSheet: { name: "Marro" } });
  await engine.setVoiceAnchor({ campaignId: campaign.id, sample: "Rain on the wall.", profile: "Clipped.", interiorLevel: "deep", avoidList: ["iron will"] });
  return { engine, sessionId };
}

describe("prose check", () => {
  it("log_scene reports the hits, before the re-anchor", async () => {
    const { engine, sessionId } = await setup();
    const r = await engine.logScene({ sessionId, summary: "S.", present: ["Marro"], updates: [], prose: "The weight of it. The weight of his iron will." });
    if (!r.ok) throw new Error(r.refusal.message);
    const text = renderLogged(r.value, { reanchor: true });
    const at = text.indexOf("## Prose check (");
    expect(at).toBeGreaterThan(0);
    expect(text).toContain('- Your avoid list: "iron will"');
    expect(text).toContain('- Stock phrases: "the weight of" ×2');
    expect(text.indexOf("## Before the next scene")).toBeGreaterThan(at);
  });

  it("says clean when nothing was found, and nothing at all without prose", async () => {
    const { engine, sessionId } = await setup();
    const clean = await engine.logScene({ sessionId, summary: "S.", present: ["Marro"], updates: [], prose: "Rain. Then a bell." });
    if (!clean.ok) throw new Error(clean.refusal.message);
    expect(renderLogged(clean.value)).toContain("Clean: nothing from the avoid list");
    const none = await engine.logScene({ sessionId, summary: "S.", present: ["Marro"], updates: [] });
    if (!none.ok) throw new Error(none.refusal.message);
    expect(renderLogged(none.value)).not.toContain("Prose check");
  });

  it("the next Before you write block names what the last scene overused", async () => {
    const { engine, sessionId } = await setup();
    await engine.logScene({ sessionId, summary: "S.", present: ["Marro"], updates: [], prose: "Something shifted. Something shifted again." });
    const ctx = await engine.getContext({ sessionId, present: ["Marro"] });
    if (!ctx.ok) throw new Error(ctx.refusal.message);
    const text = renderContext(ctx.value);
    const closing = text.slice(text.indexOf(BEFORE_YOU_WRITE)).split(GM_ONLY)[0]!;
    expect(closing).toContain("Last scene (ch-01-s1) overused these; vary them this time:\n- Stock phrases: \"something shifted\" ×2");
  });
});
