// Voice load (Parker asked for all four, 2026-12-12): short pages in get_context, a voice check on log_scene and
// nudges for long voice cards.
import { describe, expect, it } from "vitest";
import { RulesEngine, SqliteStorage } from "@continuity/core";
import { renderContext, renderLogged } from "../src/render";

async function setup() {
  const storage = SqliteStorage.open(":memory:");
  const user = await storage.createUser({ name: "P" }, { author: "user" });
  const world = await storage.createWorld({ ownerId: user.id, name: "W", pitch: "", depth: "compact", defaultApprovalMode: "autopilot" }, { author: "user" });
  const campaign = await storage.createCampaign({ worldId: world.id, ownerId: user.id, name: "C", approvalMode: "autopilot" }, { author: "user" });
  const engine = new RulesEngine(storage);
  const opened = await engine.openCampaign(campaign.id);
  if (!opened.ok) throw new Error(opened.refusal.message);
  const sessionId = opened.value.session.id;
  await engine.createEntity({ worldId: world.id, campaignId: campaign.id, type: "character", name: "Marro", source: "ruling", summary: "The PC." });
  await engine.createEntity({ worldId: world.id, type: "character", name: "Ana", source: "invention", summary: "A guard.", sections: [{ key: "voice", heading: "Voice", body: "Says 'aye'. Never swears.\nHumor: none." }, { key: "background", heading: "Background", body: "A long background. ".repeat(20) }] });
  await engine.createEntity({ worldId: world.id, type: "character", name: "Bo", source: "invention", summary: "A smith.", sections: [{ key: "voice", heading: "Voice", body: "Talks in prices.\nHumor: haggling jokes." }] });
  await engine.updateCampaign({ sessionId, pcSheet: { name: "Marro" } });
  await engine.setVoiceAnchor({ campaignId: campaign.id, sample: "Rain on the wall.", profile: "Clipped.", interiorLevel: "deep", avoidList: [] });
  return { engine, sessionId };
}

describe("short pages", () => {
  it("renders a page the chat already had in full as a short page, with a note on how to get it all", async () => {
    const { engine, sessionId } = await setup();
    const first = await engine.getContext({ sessionId, present: ["Marro", "Ana"] });
    if (!first.ok) throw new Error(first.refusal.message);
    expect(renderContext(first.value)).toContain("A long background.");
    await engine.logScene({ sessionId, summary: "S.", present: ["Marro", "Ana"], updates: [] });
    const second = await engine.getContext({ sessionId, present: ["Marro", "Ana"] });
    if (!second.ok) throw new Error(second.refusal.message);
    const text = renderContext(second.value);
    expect(text).not.toContain("A long background.");
    expect(text).toContain("_Short page: you had it in full earlier in this chat");
    // the voice card still comes in the Before you write block
    expect(text).toContain("- **Ana:** Says 'aye'.");
  });
});

describe("voice_check on log_scene", () => {
  it("echoes what was checked and flags a carded character left out", async () => {
    const { engine, sessionId } = await setup();
    const r = await engine.logScene({ sessionId, summary: "S.", present: ["Marro", "Ana", "Bo"], updates: [], voiceCheck: [{ speaker: "Ana", fixed: "cut a quip" }, { speaker: "Nobody", fixed: "nothing" }] });
    if (!r.ok) throw new Error(r.refusal.message);
    const text = renderLogged(r.value);
    expect(text).toContain("## Voice check");
    expect(text).toContain("- Ana: checked against the card; fixed: cut a quip");
    expect(text).toContain("No voice check for Bo");
    expect(text).toContain("match no page: Nobody");
    expect(r.value.voiceStats?.checked).toHaveLength(1);
  });
});

describe("voice cards", () => {
  it("flags a card over the length cap or with no Humor line", async () => {
    const { voiceCardIssues, VOICE_CARD_CHARS } = await import("@continuity/core");
    expect(voiceCardIssues("Speaks: short.\nHumor: none.\nSample: \"Aye.\"")).toEqual([]);
    expect(voiceCardIssues("Speaks: short.")).toHaveLength(1);
    expect(voiceCardIssues(`Humor: dry. ${"word ".repeat(VOICE_CARD_CHARS / 4)}`)[0]).toContain("over");
  });

  it("open_campaign lists recurring characters whose card needs tightening", async () => {
    const { engine, sessionId } = await setup();
    await engine.createEntity({ worldId: (await engine.listWorlds())[0]!.world.id, type: "character", name: "Cy", source: "invention", summary: "A clerk.", sections: [{ key: "voice", heading: "Voice", body: "Talks a lot." }] });
    for (let i = 0; i < 3; i++) await engine.logScene({ sessionId, summary: `S${i}.`, present: ["Marro", "Cy", "Ana"], updates: [] });
    const camp = (await engine.listWorlds())[0]!.campaigns[0]!;
    const o = await engine.openCampaign(camp.id);
    if (!o.ok) throw new Error(o.refusal.message);
    expect(o.value.looseVoice.map((x) => x.entity.slug)).toEqual(["cy"]);
  });
});
