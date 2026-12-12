// Canon pages (SPEC "Canon pages") and refresh_voice bookkeeping, as Claude reads them.
import { describe, expect, it } from "vitest";
import { RulesEngine, SqliteStorage } from "@continuity/core";
import { renderCanonGaps, renderLogged, renderOpened, renderRefresh } from "../src/render";

async function setup() {
  const storage = SqliteStorage.open(":memory:");
  const user = await storage.createUser({ name: "P" }, { author: "user" });
  const world = await storage.createWorld({ ownerId: user.id, name: "W", pitch: "", depth: "compact", defaultApprovalMode: "autopilot" }, { author: "user" });
  const campaign = await storage.createCampaign({ worldId: world.id, ownerId: user.id, name: "C", approvalMode: "autopilot" }, { author: "user" });
  const engine = new RulesEngine(storage);
  const opened = await engine.openCampaign(campaign.id);
  if (!opened.ok) throw new Error(opened.refusal.message);
  await engine.createEntity({ worldId: world.id, campaignId: campaign.id, type: "character", name: "Gail", source: "ruling", summary: "The PC." });
  await engine.updateCampaign({ sessionId: opened.value.session.id, pcSheet: { name: "Gail" } });
  const dancer = await engine.createEntity({ worldId: world.id, campaignId: campaign.id, type: "character", name: "Dancer", source: "canon", summary: "A lieutenant." });
  if (!dancer.ok) throw new Error(dancer.refusal.message);
  return { engine, campaign, dancer: dancer.value };
}

describe("canon pages", () => {
  it("create_entity's reply asks for the missing canon slots, with secrets kept from the PC", async () => {
    const { engine, campaign, dancer } = await setup();
    const text = renderCanonGaps(await engine.canonGapsOf(dancer.id, campaign.id));
    expect(text).toContain("## Canon page still thin");
    expect(text).toContain("Missing: To the PC, Background, Appearance, Personality, Voice, Wants, Relationships.");
    expect(text).toContain("setting's source files");
    expect(text).toContain("`knows`");
    expect(renderCanonGaps([])).toBe("");
    expect(renderCanonGaps(null)).toBe("");
  });

  it("open_campaign lists thin canon pages", async () => {
    const { engine, campaign } = await setup();
    const opened = await engine.openCampaign(campaign.id);
    if (!opened.ok) throw new Error(opened.refusal.message);
    const text = renderOpened(opened.value, "");
    expect(text).toContain("## Canon characters with thin pages");
    expect(text).toContain("- Dancer (dancer): To the PC, Background");
    expect(text).not.toContain("- Gail (gail):");
  });
});

describe("refresh_voice log", () => {
  it("numbers each refresh and log_scene reports the count", async () => {
    const { engine, campaign } = await setup();
    const opened = await engine.openCampaign(campaign.id);
    if (!opened.ok) throw new Error(opened.refusal.message);
    const sessionId = opened.value.session.id;
    await engine.getContext({ sessionId, present: ["Gail", "Dancer"] });
    await engine.refreshVoice({ sessionId });
    const second = await engine.refreshVoice({ sessionId });
    if (!second.ok) throw new Error(second.refusal.message);
    expect(renderRefresh(second.value)).toMatch(/^# Mid-scene refresh \(ch-01-s1, refresh 2 this scene\)/);
    const logged = await engine.logScene({ sessionId, summary: "They meet.", present: ["Gail", "Dancer"], updates: [] });
    if (!logged.ok) throw new Error(logged.refusal.message);
    expect(renderLogged(logged.value)).toContain("Voice refreshed 2 times this scene (refresh_voice).");
  });
});
