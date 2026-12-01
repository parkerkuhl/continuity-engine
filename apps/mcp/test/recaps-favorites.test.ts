// Drift reduction round 2: what Claude reads about chapter recaps and favorite passages (SPEC "Chapter recaps",
// "Favorite passages").
import { describe, expect, it } from "vitest";
import { RulesEngine, SqliteStorage } from "@continuity/core";
import { BEFORE_YOU_WRITE, GM_ONLY, renderChapterClosed, renderContext, renderOpened, renderPassageSaved } from "../src/render";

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
  await engine.createEntity({ worldId: world.id, type: "character", name: "Ana", source: "invention", summary: "A guard.", sections: [{ key: "voice", heading: "Voice", body: "Says 'aye'." }] });
  await engine.updateCampaign({ sessionId, pcSheet: { name: "Marro" } });
  await engine.setVoiceAnchor({ campaignId: campaign.id, sample: "Rain on the wall.", profile: "Clipped.", interiorLevel: "deep" });
  await engine.logScene({ sessionId, summary: "The first scene.", present: ["Marro", "Ana"], updates: [] });
  return { engine, campaign, sessionId };
}

describe("close_chapter", () => {
  it("tells the GM to send the user to a new chat, before the GM ONLY block", async () => {
    const { engine, sessionId } = await setup();
    const r = await engine.closeChapter({ sessionId, title: "Gate", summary: "Through.", recap: "Marro is through the gate." });
    if (!r.ok) throw new Error(r.refusal.message);
    const text = renderChapterClosed(r.value);
    expect(text).toContain("Stored as proposed.");
    expect(text).toContain('"Chapter 1 is closed. Start a new chat for chapter 2');
    const gm = text.indexOf(GM_ONLY);
    if (gm >= 0) expect(text.indexOf("Start a new chat")).toBeLessThan(gm);
  });

  it("flags a missing recap", async () => {
    const { engine, sessionId } = await setup();
    const r = await engine.closeChapter({ sessionId, title: "Gate", summary: "Through." });
    if (!r.ok) throw new Error(r.refusal.message);
    expect(renderChapterClosed(r.value)).toContain("None given.");
  });
});

describe("open_campaign in the next chat", () => {
  it("ends with the recap, then the voice anchor and the favorite passages", async () => {
    const { engine, campaign, sessionId } = await setup();
    await engine.savePassage({ sessionId, passage: "The bell. Then nothing." });
    const closed = await engine.closeChapter({ sessionId, title: "Gate", summary: "Through.", recap: "### Where people stand\nAna is at the inn." });
    if (!closed.ok) throw new Error(closed.refusal.message);
    let o = await engine.openCampaign(campaign.id);
    if (!o.ok) throw new Error(o.refusal.message);
    let text = renderOpened(o.value, "# Load guide\nThe guide.");
    const recap = text.indexOf("## Where the story stands: recap of ch-01 (written by the GM, not yet approved by the user)");
    expect(recap).toBeGreaterThan(text.indexOf("## Chapters"));
    expect(text.indexOf("## Voice anchor")).toBeGreaterThan(recap);
    expect(text.indexOf("> The bell. Then nothing.")).toBeGreaterThan(text.indexOf("## Voice anchor"));
    expect(text.trimEnd().endsWith("> The bell. Then nothing.")).toBe(true);
    await engine.userEditRecap({ chapterId: closed.value.chapter.id, approve: true });
    o = await engine.openCampaign(campaign.id);
    if (!o.ok) throw new Error(o.refusal.message);
    text = renderOpened(o.value, "# Load guide");
    expect(text).toContain("recap of ch-01 (approved by the user: it wins over anything you remember)");
  });
});

describe("favorites in the Before you write block", () => {
  it("quotes them under the voice, ahead of the voice cards", async () => {
    const { engine, sessionId } = await setup();
    const saved = await engine.savePassage({ sessionId, passage: "The bell.\nThen nothing." });
    if (!saved.ok) throw new Error(saved.refusal.message);
    expect(renderPassageSaved(saved.value)).toContain("Saved as a favorite (1 saved)");
    const r = await engine.getContext({ sessionId, present: ["Marro", "Ana"] });
    if (!r.ok) throw new Error(r.refusal.message);
    const closing = renderContext(r.value).split(GM_ONLY)[0]!.slice(renderContext(r.value).indexOf(BEFORE_YOU_WRITE));
    const fav = closing.indexOf("Favorite passages (the user picked these; match their manner, never reuse their phrases):\n> The bell.\n> Then nothing.");
    expect(fav).toBeGreaterThan(closing.indexOf("> Rain on the wall."));
    expect(closing.indexOf("- **Ana:** Says 'aye'.")).toBeGreaterThan(fav);
  });
});
