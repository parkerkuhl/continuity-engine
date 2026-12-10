// Rulings and repeat slips in what Claude reads (SPEC "Rulings", "Prose check", "Repeat slips"): short rules with ids,
// grouped by kind, Keep slipping first in Before you write, and log_scene naming the rules it flagged.
import { describe, expect, it } from "vitest";
import { RulesEngine, SqliteStorage, shortId } from "@continuity/core";
import { BEFORE_YOU_WRITE, renderContext, renderLogged, renderOpened, renderRuling } from "../src/render";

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
  await engine.createEntity({ worldId: world.id, type: "character", name: "Roque", source: "canon", summary: "A poet." });
  await engine.updateCampaign({ sessionId, pcSheet: { name: "Marro" } });
  await engine.setVoiceAnchor({ campaignId: campaign.id, sample: "Rain on the wall.", profile: "Clipped.", interiorLevel: "deep", avoidList: [] });
  const rule = async (text: string, rest: Partial<Parameters<RulesEngine["recordRuling"]>[0]> = {}) => {
    const r = await engine.recordRuling({ sessionId, text, ...rest });
    if (!r.ok) throw new Error(r.refusal.message);
    return r.value;
  };
  return { engine, campaign, sessionId, rule };
}

const PROSE = "Marro walks the long tunnel home. The lamps hum. He counts his steps and thinks about the lift, the guards and his mother at the table, waiting up for him again, the way you'd wait for a storm.";

describe("rulings in MCP results", () => {
  it("get_context: voice rules with ids in Before you write, Keep slipping first, rulings split by kind, canon about a page in facts to honor", async () => {
    const { engine, sessionId, rule } = await setup();
    const joke = await rule("one joke", { kind: "voice", rule: "One joke at a time." });
    await rule("I rolled a 9", { kind: "play", rule: "Parker reports raw 2d6." });
    await rule("books are canon");
    await rule("Roque isn't aboard", { about: ["Roque"], rule: "Roque is not on Marro's ship." });
    for (let i = 0; i < 2; i++) await engine.logScene({ sessionId, summary: "x", present: ["Marro"], updates: [], prose: PROSE, slips: [shortId(joke.ruling.id)] });
    const r = await engine.getContext({ sessionId, present: ["Marro", "Roque"] });
    if (!r.ok) throw new Error(r.refusal.message);
    const text = renderContext(r.value);
    const block = text.slice(text.indexOf(BEFORE_YOU_WRITE));
    const ref = `[${shortId(joke.ruling.id)}]`;
    expect(block.indexOf("### Keep slipping")).toBeLessThan(block.indexOf("### Voice"));
    expect(block).toContain(`- ${ref} One joke at a time. (slipped in ch-01-s1, ch-01-s2)`);
    expect(block).toContain("Voice rules (they outrank the sample):");
    expect(block).toMatch(/- Ruling about Roque: \[[0-9a-f]{8}\] Roque is not on Marro's ship\./);
    expect(block).toContain("1. Each rule under Keep slipping");
    expect(block).toContain("Each fact to honor and canon ruling");
    expect(text).toMatch(/## How we play \(top precedence\)\n- \[[0-9a-f]{8}\] Parker reports raw 2d6\./);
    expect(text).toMatch(/## Canon rulings \(top precedence\)\n- \[[0-9a-f]{8}\] books are canon/);
    expect(text).not.toMatch(/## Canon rulings[^#]*One joke/);
  });

  it("record_ruling's reply names look-alike rules and how to merge them; open_campaign groups active rulings and counts retired ones", async () => {
    const { engine, campaign, rule } = await setup();
    const a = await rule("x", { kind: "voice", rule: "NPCs speak plainly: no epigrams, no quip lines that restate what they said." });
    const b = await rule("y", { kind: "voice", rule: "No quip lines from NPCs that restate what they said; no epigrams." });
    const text = renderRuling(b);
    expect(text).toContain(`Ruling [${shortId(b.ruling.id)}] stored (voice rules`);
    expect(text).toContain("Active rules that look alike:");
    expect(text).toContain(`[${shortId(a.ruling.id)}]`);
    await rule("z", { kind: "voice", rule: "Plain NPC lines.", replaces: [shortId(a.ruling.id), shortId(b.ruling.id)] });
    const o = await engine.openCampaign(campaign.id);
    if (!o.ok) throw new Error(o.refusal.message);
    const opened = renderOpened(o.value, "guide");
    expect(opened).toMatch(/### Voice rules\n- \[[0-9a-f]{8}\] Plain NPC lines\./);
    expect(opened).toContain("_2 retired or replaced rulings not shown._");
  });

  it("log_scene names the rules the prose check flagged and warns when the prose is short", async () => {
    const { engine, sessionId, rule } = await setup();
    const sim = await rule("too AI [Applied as: cut \"the way you'd\" similes.]", { kind: "voice" });
    const r = await engine.logScene({ sessionId, summary: "x", present: ["Marro"], updates: [], prose: PROSE });
    if (!r.ok) throw new Error(r.refusal.message);
    const text = renderLogged(r.value, { reanchor: true });
    expect(text).toContain("## Rules the prose check flagged in this scene");
    expect(text).toContain(`- [${shortId(sim.ruling.id)}] cut "the way you'd" similes. (1 hit)`);
    expect(text).toContain("Patterns: \"the way you'd...\" comparisons");
    expect(text).toContain("The prose passed is only");
  });
});
