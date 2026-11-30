// Coherence round A (Parker asked for all eight "help Claude" ideas, 2026-11-30): log_scene keeps an update about a
// page that wasn't read and says what that page holds now; NPC voice cards; amend_log for the GM's own mistakes.
import { describe, expect, it } from "vitest";
import { RulesEngine, findVoiceSection } from "../src";
import { USER, seed, setup } from "./helpers";

async function game() {
  const base = await setup();
  const pages = await seed(base.storage, base.world.id);
  const campaign = await base.storage.createCampaign({ worldId: base.world.id, ownerId: base.user.id, name: "Run 1", approvalMode: "autopilot" }, USER);
  const engine = new RulesEngine(base.storage);
  const opened = await engine.openCampaign(campaign.id);
  if (!opened.ok) throw new Error(opened.refusal.message);
  const sessionId = opened.value.session.id;
  await engine.createEntity({ worldId: base.world.id, campaignId: campaign.id, type: "character", name: "Marro", source: "ruling", summary: "The PC." });
  await engine.updateCampaign({ sessionId, pcSheet: { name: "Marro" } });
  const log = async (sid: string, summary: string, present: string[], rest: Partial<Parameters<RulesEngine["logScene"]>[0]> = {}) => {
    const r = await engine.logScene({ sessionId: sid, summary, present, updates: [], ...rest });
    if (!r.ok) throw new Error(r.refusal.message);
    return r.value;
  };
  return { ...base, ...pages, campaign, engine, sessionId, log };
}

const upd = (entities: string[], body: string, over: Record<string, unknown> = {}) => ({ entities, tags: ["ch-01"], type: "status-change" as const, severity: "minor" as const, body, ...over });

describe("log_scene: pages not read this session", () => {
  it("stores the update, records the read and returns the page's summary as an unread_page check", async () => {
    const g = await game();
    const r = await g.log(g.sessionId, "Marro hears news of the Company.", ["Marro"], { updates: [upd(["golden-company"], "The Company marches north.")] });
    expect(r.results.every((x) => x.ok)).toBe(true);
    const check = r.checks.find((c) => c.kind === "unread_page")!;
    expect(check.entity.slug).toBe("golden-company");
    expect(check.text).toContain(g.company.summary.trim());
    expect(check.text).toContain("supersede or retract");
    // the page counts as read now
    expect((await g.engine.editEntity({ sessionId: g.sessionId, entity: "golden-company", sections: [{ key: "aims", body: "North." }] })).ok).toBe(true);
  });

  it("gives no unread_page check for pages present, the place, or pages read before", async () => {
    const g = await game();
    await g.engine.readEntity({ sessionId: g.sessionId, ref: "golden-company" });
    const r = await g.log(g.sessionId, "Rickard talks.", ["Marro", "Rickard Snow"], { place: "Volantis", updates: [upd(["rickard-snow", "golden-company", "volantis"], "Rickard says the Company is in Volantis.")] });
    expect(r.checks.filter((c) => c.kind === "unread_page")).toEqual([]);
  });

  it("accepts a secret learned about a page that wasn't read", async () => {
    const g = await game();
    const r = await g.log(g.sessionId, "A letter about Rickard.", ["Marro"], { secretsLearned: [{ entity: "rickard-snow", section: "hiding", by: ["Marro"] }] });
    expect(r.secretsLearned).toHaveLength(1);
    expect(r.checks.some((c) => c.kind === "unread_page" && c.entity.slug === "rickard-snow")).toBe(true);
  });
});

describe("NPC voice cards", () => {
  it("open_campaign lists characters in three or more scenes without a voice card, and a card clears it", async () => {
    const g = await game();
    for (let i = 0; i < 3; i++) await g.log(g.sessionId, `Scene ${i}.`, ["Marro", "Rickard Snow"]);
    const again = await g.engine.openCampaign(g.campaign.id);
    if (!again.ok) throw new Error();
    expect(again.value.missingVoice.map((m) => [m.entity.slug, m.scenes])).toEqual([["rickard-snow", 3]]);

    const sid = again.value.session.id;
    await g.engine.readEntity({ sessionId: sid, ref: "rickard-snow" });
    const e = await g.engine.editEntity({ sessionId: sid, entity: "rickard-snow", sections: [{ key: "voice", heading: "Voice", body: "Clipped, dry, never says please." }] });
    if (!e.ok) throw new Error(e.refusal.message);
    expect((await g.engine.missingVoice(g.campaign)).map((m) => m.entity.slug)).toEqual([]);
  });

  it("findVoiceSection takes the voice key or a common variant, never a secret section", () => {
    expect(findVoiceSection([{ key: "speaks-like" }])?.key).toBe("speaks-like");
    expect(findVoiceSection([{ key: "voice", visibility: "secret" }])).toBeUndefined();
    expect(findVoiceSection([{ key: "how-they-speak" }, { key: "voice" }])?.key).toBe("voice");
  });
});

describe("amend_log", () => {
  it("retracts an update from this session and lets the update it superseded stand again", async () => {
    const g = await game();
    const a = await g.log(g.sessionId, "Rickard is wounded.", ["Marro", "Rickard Snow"], { updates: [upd(["rickard-snow"], "Left shoulder wound.")] });
    const first = a.results[0]!;
    if (!first.ok) throw new Error();
    const b = await g.log(g.sessionId, "Healer.", ["Marro", "Rickard Snow"], { updates: [upd(["rickard-snow"], "Wound healed.", { supersedes: first.update.seq })] });
    const second = b.results[0]!;
    if (!second.ok) throw new Error();
    expect((await g.storage.getUpdate(first.update.id))!.status).toBe("superseded");

    const r = await g.engine.amendLog({ sessionId: g.sessionId, retract: [{ seq: second.update.seq, reason: "Healed too soon." }] });
    if (!r.ok) throw new Error(r.refusal.message);
    expect(r.value.retracted.map((u) => u.status)).toEqual(["retconned"]);
    expect(r.value.restored.map((u) => u.seq)).toEqual([first.update.seq]);
    expect((await g.storage.getUpdate(first.update.id))!.status).toBe("confirmed");
    const again = await g.engine.amendLog({ sessionId: g.sessionId, retract: [{ seq: second.update.seq, reason: "x" }] });
    expect(!again.ok && again.refusal.message).toContain("already retconned");
  });

  it("corrects the last scene's summary, cast, place and story time", async () => {
    const g = await game();
    await g.log(g.sessionId, "Wrong summary.", ["Marro", "Rickard Snow"], { place: "Volantis" });
    const r = await g.engine.amendLog({ sessionId: g.sessionId, scene: { summary: "Marro meets Rickard alone.", present: ["Marro"], place: null, storyTime: "Dusk" } });
    if (!r.ok) throw new Error(r.refusal.message);
    expect(r.value.scene).toMatchObject({ summaryMd: "Marro meets Rickard alone.", placeEntityId: null, storyTime: "Dusk" });
    expect(r.value.scene!.presentEntityIds).toHaveLength(1);
    expect((await g.engine.amendLog({ sessionId: g.sessionId })).ok).toBe(false);
  });

  it("refuses updates and scenes from an earlier session, and user-written updates", async () => {
    const g = await game();
    const a = await g.log(g.sessionId, "Earlier.", ["Marro", "Rickard Snow"], { updates: [upd(["rickard-snow"], "Old fact.")] });
    const u = a.results[0]!;
    if (!u.ok) throw new Error();
    const next = await g.engine.openCampaign(g.campaign.id);
    if (!next.ok) throw new Error();
    const sid = next.value.session.id;
    const r = await g.engine.amendLog({ sessionId: sid, retract: [{ seq: u.update.seq, reason: "oops" }] });
    expect(!r.ok && r.refusal.message).toContain("earlier session");
    const s = await g.engine.amendLog({ sessionId: sid, scene: { summary: "New." } });
    expect(!s.ok && s.refusal.message).toContain("earlier session");

    const b = await g.log(sid, "Now.", ["Marro"]);
    const mine = await g.storage.createUpdate({ campaignId: g.campaign.id, entityIds: [g.rickard.id], tags: ["ch-01"], type: "status-change", severity: "minor", status: "confirmed", sceneId: b.scene.id, bodyMd: "User fact." }, USER);
    const m = await g.engine.amendLog({ sessionId: sid, retract: [{ seq: mine.seq, reason: "oops" }] });
    expect(!m.ok && m.refusal.message).toContain("written by the user");
  });
});
