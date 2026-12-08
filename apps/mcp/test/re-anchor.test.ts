// Drift reduction round 1: where the Before you write block sits in what Claude reads, and the voice lines on
// log_scene and open_campaign (SPEC "Re-anchoring").
import { describe, expect, it } from "vitest";
import { RulesEngine, SqliteStorage } from "@continuity/core";
import { BEFORE_YOU_WRITE, DRAFT_CHECK_AGAIN, GM_ONLY, renderContext, renderLogged, renderOpened, renderRefresh } from "../src/render";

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
  await engine.createEntity({ worldId: world.id, type: "character", name: "Ana", source: "invention", summary: "A guard.", sections: [{ key: "voice", heading: "Voice", body: "Says 'aye'. Never swears." }, { key: "background", heading: "Background", body: "A long background. ".repeat(20) }] });
  await engine.createEntity({ worldId: world.id, type: "character", name: "Bo", source: "invention", summary: "A smith.", sections: [{ key: "voice", heading: "Voice", body: "Talks in prices." }] });
  await engine.updateCampaign({ sessionId, pcSheet: { name: "Marro" } });
  await engine.setVoiceAnchor({ campaignId: campaign.id, sample: "Rain on the wall.", profile: "Clipped.", interiorLevel: "deep", avoidList: ["triplets"] });
  return { engine, campaign, sessionId };
}

describe("Before you write in get_context", () => {
  it("comes first, before every page, with the cards of those present, the facts and a draft check; the reply ends pointing back to it", async () => {
    const { engine, sessionId } = await setup();
    await engine.logScene({
      sessionId,
      summary: "Ana is hurt.",
      present: ["Marro", "Ana"],
      updates: [
        { entities: ["ana"], tags: ["ch-01"], type: "status-change", severity: "minor", body: "Ana's leg is broken.", knows: ["Marro", "Ana"] },
        { entities: ["ana"], tags: ["ch-01"], type: "new-fact", severity: "major", body: "Ana sold the gate code.", knows: ["Ana"] },
      ],
    });
    const r = await engine.getContext({ sessionId, present: ["Marro", "Ana"] });
    if (!r.ok) throw new Error(r.refusal.message);
    const text = renderContext(r.value);
    const at = text.indexOf(BEFORE_YOU_WRITE);
    expect(at).toBeGreaterThan(0);
    expect(at).toBeLessThan(text.indexOf("A long background."));
    expect(at).toBeLessThan(text.indexOf("## Ana ("));
    expect(at).toBeLessThan(text.indexOf("## Where we left off") === -1 ? Infinity : text.indexOf("## Where we left off"));
    const [open, secret] = text.split(GM_ONLY);
    expect(open!.trimEnd().replace(/\n---$/, "").trimEnd().endsWith(DRAFT_CHECK_AGAIN)).toBe(true);
    const closing = open!.slice(at, text.indexOf("## Pacing"));
    expect(closing).toContain("### Draft check");
    expect(closing).toContain("No two characters share a joke");
    expect(closing).toContain("> Rain on the wall.");
    expect(closing).toContain("Avoid these phrases: triplets; a testament to");
    expect(closing).toContain("- **Ana:** Says 'aye'. Never swears.");
    expect(closing).not.toContain("Talks in prices.");
    expect(closing).toContain("### Facts to honor\n- Ana: Ana's leg is broken.");
    expect(closing).not.toContain("gate code");
    expect(secret).toContain("### Facts to honor that the PC doesn't know\n- Ana: Ana sold the gate code.");
    // the card is said once, in the closing block, and the old mid-reply voice section is gone
    expect(text.match(/Says 'aye'/g)).toHaveLength(1);
    expect(text).not.toContain("## Voice (check");
  });
});

describe("voice on log_scene and open_campaign", () => {
  it("log_scene re-anchors when no next scene is loaded", async () => {
    const { engine, sessionId } = await setup();
    const r = await engine.logScene({ sessionId, summary: "S.", present: ["Marro"], updates: [] });
    if (!r.ok) throw new Error(r.refusal.message);
    const text = renderLogged(r.value, { reanchor: true });
    expect(text).toContain("## Before the next scene");
    expect(text).toContain("a dash in every paragraph");
    expect(text).toContain("### Draft check");
    expect(renderLogged(r.value)).not.toContain("## Before the next scene");
  });

  it("log_scene's re-anchor carries the voice cards of the characters in the scene, not the PC", async () => {
    const { engine, sessionId } = await setup();
    const r = await engine.logScene({ sessionId, summary: "S.", present: ["Marro", "Ana"], updates: [] });
    if (!r.ok) throw new Error(r.refusal.message);
    const text = renderLogged(r.value, { reanchor: true });
    expect(text).toContain("### Voices from this scene");
    expect(text).toContain("- **Ana:** Says 'aye'. Never swears.");
    expect(text).toContain("No two characters share a joke");
  });

  it("open_campaign ends with the voice anchor, after the load guide and the story so far", async () => {
    const { engine, campaign, sessionId } = await setup();
    await engine.logScene({ sessionId, summary: "The first scene.", present: ["Marro"], updates: [] });
    const o = await engine.openCampaign(campaign.id);
    if (!o.ok) throw new Error(o.refusal.message);
    const text = renderOpened(o.value, "# Load guide\nThe guide.");
    const voice = text.indexOf("## Voice anchor");
    expect(voice).toBeGreaterThan(text.indexOf("## Pinned: load guide"));
    expect(voice).toBeGreaterThan(text.indexOf("Scene 1: The first scene."));
    expect(text.slice(voice)).toContain("Clipped.");
    expect(text.slice(voice)).toContain("Avoid these phrases: triplets; a testament to");
  });
});

describe("refresh_voice", () => {
  it("renders the block for the scene in progress, secret facts in GM ONLY", async () => {
    const { engine, sessionId } = await setup();
    await engine.logScene({
      sessionId,
      summary: "Off-screen.",
      present: ["Ana", "Bo"],
      updates: [{ entities: ["ana"], tags: ["ch-01"], type: "new-fact", severity: "major", body: "Ana sold the gate code.", knows: ["Ana"] }],
    });
    await engine.getContext({ sessionId, present: ["Marro", "Ana"] });
    const r = await engine.refreshVoice({ sessionId });
    if (!r.ok) throw new Error(r.refusal.message);
    const text = renderRefresh(r.value);
    expect(text.startsWith("# Mid-scene refresh (ch-01-s2, refresh 1 this scene)")).toBe(true);
    const [open, secret] = text.split(GM_ONLY);
    expect(open).toContain(BEFORE_YOU_WRITE);
    expect(open).toContain("- **Ana:** Says 'aye'. Never swears.");
    expect(open).not.toContain("Talks in prices.");
    expect(open).not.toContain("gate code");
    expect(secret).toContain("Ana sold the gate code.");
  });
});
