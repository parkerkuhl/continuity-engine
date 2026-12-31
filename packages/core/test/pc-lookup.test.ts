// The PC sheet's name often carries more than the name. Secrets, the leak check and the player view all hang on finding the page.
import { describe, expect, it } from "vitest";
import { RulesEngine } from "../src";
import { USER, seed, setup } from "./helpers";

async function game(sheetName: string) {
  const base = await setup();
  const { rickard } = await seed(base.storage, base.world.id);
  const campaign = await base.storage.createCampaign({ worldId: base.world.id, ownerId: base.user.id, name: "Run 1", approvalMode: "autopilot" }, USER);
  const engine = new RulesEngine(base.storage);
  const opened = await engine.openCampaign(campaign.id);
  if (!opened.ok) throw new Error(opened.refusal.message);
  const sessionId = opened.value.session.id;
  await engine.createEntity({ worldId: base.world.id, campaignId: campaign.id, type: "character", name: "Marro", aliases: ["Marro of Kyros"], source: "ruling", summary: "The PC." });
  await engine.updateCampaign({ sessionId, pcSheet: { name: sheetName } });
  return { campaign, engine, sessionId, hiding: rickard.sections.find((s) => s.key === "hiding")! };
}

describe("finding the PC's page from the sheet's name", () => {
  it.each(["Marro", "Marro of Kyros", "Marro (a Red)", "Marro of Kyros, Clan Lambda", "Marro of Kyros, Clan Lambda (cover after Carving: X, Y; callsign Rook later)"])("%s", async (name) => {
    const g = await game(name);
    expect((await g.engine.pcEntity(g.campaign))?.name).toBe("Marro");
    const again = await g.engine.openCampaign(g.campaign.id);
    expect(again.ok && again.value.warnings).toEqual([]);
  });

  it("keeps the leak check and the GM ONLY mark working with a long name", async () => {
    const g = await game("Marro of Kyros, Clan Lambda (callsign Rook later)");
    const present = ["Marro", "Rickard Snow"];
    await g.engine.getContext({ sessionId: g.sessionId, present });
    const logged = await g.engine.logScene({
      sessionId: g.sessionId,
      summary: `Rickard drinks. ${g.hiding.bodyMd}`,
      present,
      updates: [{ entities: ["Rickard Snow"], tags: ["ch-01"], type: "status-change", severity: "major", body: "Rickard sold the gate keys.", knows: ["Rickard Snow"] }],
    });
    if (!logged.ok) throw new Error(logged.refusal.message);
    expect(logged.value.checks.filter((c) => c.kind === "possible_leak")).toHaveLength(1);
    const ctx = await g.engine.getContext({ sessionId: g.sessionId, present });
    if (!ctx.ok) throw new Error(ctx.refusal.message);
    expect(ctx.value.entities.find((e) => e.entity.slug === "rickard-snow")!.secretUpdateIds.size).toBe(1);
    expect(ctx.value.beforeYouWrite.facts.find((f) => f.text.includes("gate keys"))).toMatchObject({ secret: true });
  });

  it("warns at open_campaign when no page matches", async () => {
    const g = await game("Somebody Else (a stranger)");
    expect(await g.engine.pcEntity(g.campaign)).toBeNull();
    const again = await g.engine.openCampaign(g.campaign.id);
    if (!again.ok) throw new Error(again.refusal.message);
    expect(again.value.warnings[0]).toContain("matches no character page");
  });
});
