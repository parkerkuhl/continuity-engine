// Voice load (Parker asked for all four, 2026-12-12): get_context sends a page short once this chat had it in full,
// so the reply stays small enough to be read.
import { describe, expect, it } from "vitest";
import { RulesEngine } from "../src";
import { USER, seed, setup } from "./helpers";

async function game() {
  const base = await setup();
  const pages = await seed(base.storage, base.world.id);
  const campaign = await base.storage.createCampaign({ worldId: base.world.id, ownerId: base.user.id, name: "Run 1", approvalMode: "autopilot" }, USER);
  const engine = new RulesEngine(base.storage);
  const open = async () => {
    const o = await engine.openCampaign(campaign.id);
    if (!o.ok) throw new Error(o.refusal.message);
    return o.value.session.id;
  };
  const sessionId = await open();
  await engine.createEntity({ worldId: base.world.id, campaignId: campaign.id, type: "character", name: "Marro", source: "ruling", summary: "The PC." });
  await engine.updateCampaign({ sessionId, pcSheet: { name: "Marro" } });
  return { ...base, ...pages, campaign, engine, sessionId, open };
}

describe("Short pages in get_context", () => {
  it("sends a page in full the first time in a chat, then short: summary and this chat's updates, sections counted", async () => {
    const g = await game();
    const first = await g.engine.getContext({ sessionId: g.sessionId, present: ["Marro", "Rickard Snow"] });
    if (!first.ok) throw new Error(first.refusal.message);
    const r1 = first.value.entities.find((e) => e.entity.slug === "rickard-snow")!;
    expect(r1.short).toBeUndefined();
    expect(r1.items.some((i) => i.kind === "section")).toBe(true);
    const logged = await g.engine.logScene({
      sessionId: g.sessionId, summary: "Travel.", present: ["Marro", "Rickard Snow"],
      updates: [{ entities: ["rickard-snow"], tags: ["ch-01"], type: "location", severity: "minor", body: "Rickard rides to Volantis.", knows: ["Marro"] }],
    });
    if (!logged.ok) throw new Error(logged.refusal.message);

    const second = await g.engine.getContext({ sessionId: g.sessionId, present: ["Marro", "Rickard Snow"] });
    if (!second.ok) throw new Error(second.refusal.message);
    const r2 = second.value.entities.find((e) => e.entity.slug === "rickard-snow")!;
    expect(r2.short).toBeDefined();
    expect(r2.short!.sections).toBeGreaterThan(0);
    expect(r2.items.some((i) => i.kind === "section")).toBe(false);
    expect(r2.items.some((i) => i.kind === "summary")).toBe(true);
    expect(r2.items.flatMap((i) => (i.kind === "update" ? [i.update.bodyMd] : []))).toEqual(["Rickard rides to Volantis."]);

    const full = await g.engine.getContext({ sessionId: g.sessionId, present: ["Rickard Snow"], full: true });
    if (!full.ok) throw new Error(full.refusal.message);
    expect(full.value.entities[0]!.short).toBeUndefined();
  });

  it("a new chat gets every page in full again", async () => {
    const g = await game();
    await g.engine.getContext({ sessionId: g.sessionId, present: ["Rickard Snow"] });
    await g.engine.logScene({ sessionId: g.sessionId, summary: "S.", present: ["Rickard Snow"], updates: [] });
    const next = await g.open();
    const r = await g.engine.getContext({ sessionId: next, present: ["Rickard Snow"] });
    if (!r.ok) throw new Error(r.refusal.message);
    expect(r.value.entities[0]!.short).toBeUndefined();
  });
});
