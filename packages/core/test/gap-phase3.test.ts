// Gap list Phase 3 (SPEC "Quick facts", approved by Parker 2026-11-29): a few structured fields per page type,
// a campaign value over the world value, page facts stored by id, and secret facts with knowers.
import { describe, expect, it } from "vitest";
import { RulesEngine, WebViews, effectiveFacts, exportCampaign, exportWorld, importCampaign, importWorld } from "../src";
import { USER, seed, setup } from "./helpers";

async function game() {
  const base = await setup();
  const pages = await seed(base.storage, base.world.id);
  const campaign = await base.storage.createCampaign({ worldId: base.world.id, ownerId: base.user.id, name: "Run 1", approvalMode: "autopilot" }, USER);
  const engine = new RulesEngine(base.storage);
  const views = new WebViews(engine);
  const opened = await engine.openCampaign(campaign.id);
  if (!opened.ok) throw new Error(opened.refusal.message);
  const sessionId = opened.value.session.id;
  await engine.createEntity({ worldId: base.world.id, campaignId: campaign.id, type: "character", name: "Marro", source: "ruling", summary: "The PC." });
  await engine.updateCampaign({ sessionId, pcSheet: { name: "Marro" } });
  const scope = async () => (await views.scope({ worldId: base.world.id, campaignId: campaign.id }))!;
  const fresh = async (id: string) => (await base.storage.getEntity(id))!;
  return { ...base, ...pages, campaign, engine, views, scope, sessionId, fresh };
}

describe("Quick facts", () => {
  it("are checked against the type's fields while building the world; page facts store the page id", async () => {
    const g = await game();
    const r = await g.engine.editEntity({ worldId: g.world.id, entity: "rickard-snow", facts: { age: "41", home: "Old Volantis", faction: "the Company", status: "Alive" } });
    expect(r.ok).toBe(true);
    const facts = effectiveFacts(await g.fresh(g.rickard.id), null);
    expect(facts.map((f) => [f.field, f.value])).toEqual([
      ["age", "41"],
      ["home", g.volantis.id],
      ["faction", g.company.id],
      ["status", "alive"],
    ]);

    const bad = await g.engine.editEntity({ worldId: g.world.id, entity: "rickard-snow", facts: { population: "9" } });
    expect(!bad.ok && bad.refusal.message).toMatch(/its quick facts are age, home, faction, status, stance/);
    const choice = await g.engine.editEntity({ worldId: g.world.id, entity: "rickard-snow", facts: { stance: "friendly" } });
    expect(!choice.ok && choice.refusal.message).toMatch(/ally, rival, neutral/);
    const page = await g.engine.editEntity({ worldId: g.world.id, entity: "rickard-snow", facts: { home: "Braavos" } });
    expect(!page.ok && page.refusal.rule).toBe("unknown_reference");
    // Clearing a fact removes it.
    await g.engine.editEntity({ worldId: g.world.id, entity: "rickard-snow", facts: { age: null } });
    expect(effectiveFacts(await g.fresh(g.rickard.id), null).some((f) => f.field === "age")).toBe(false);
  });

  it("set in play go to the campaign layer and win over the world value there", async () => {
    const g = await game();
    await g.engine.editEntity({ worldId: g.world.id, entity: "rickard-snow", facts: { status: "alive" } });
    await g.engine.readEntity({ sessionId: g.sessionId, ref: "rickard-snow" });
    const r = await g.engine.editEntity({ sessionId: g.sessionId, entity: "rickard-snow", facts: { status: "dead" } });
    expect(r.ok).toBe(true);
    const e = await g.fresh(g.rickard.id);
    expect(effectiveFacts(e, g.campaign.id).find((f) => f.field === "status")?.value).toBe("dead");
    expect(effectiveFacts(e, null).find((f) => f.field === "status")?.value).toBe("alive");
    const ctx = await g.engine.getContext({ sessionId: g.sessionId, present: ["Rickard Snow"] });
    expect(ctx.ok && ctx.value.entities[0]!.facts.map((f) => [f.label, f.text, f.secret])).toEqual([["Status", "dead", false]]);
  });

  it("the PC doesn't know stay secret until secrets_learned names the PC", async () => {
    const g = await game();
    await g.engine.readEntity({ sessionId: g.sessionId, ref: "rickard-snow" });
    const r = await g.engine.editEntity({ sessionId: g.sessionId, entity: "rickard-snow", facts: { faction: "Volantis" }, knows: ["Rickard Snow"] });
    expect(r.ok).toBe(true);

    const player = (await g.views.entity(await g.scope(), "rickard-snow"))!;
    expect(player.facts.shown).toEqual([]);
    expect(player.facts.hidden).toBe(1);
    const ctx = await g.engine.readEntity({ sessionId: g.sessionId, ref: "rickard-snow" });
    expect(ctx.ok && ctx.value.context.facts.map((f) => [f.text, f.secret, f.knowers])).toEqual([["Volantis", true, ["Rickard Snow"]]]);

    const logged = await g.engine.logScene({ sessionId: g.sessionId, summary: "A letter.", present: ["Marro", "Rickard Snow"], updates: [], secretsLearned: [{ entity: "rickard-snow", fact: "faction", by: ["Marro"] }] });
    expect(logged.ok && logged.value.factsLearned.map((x) => x.knowers.map((k) => k.name))).toEqual([["Rickard Snow", "Marro"]]);
    const after = (await g.views.entity(await g.scope(), "rickard-snow"))!;
    expect(after.facts.shown.map((f) => [f.label, f.text])).toEqual([["Faction", "Volantis"]]);
    // A public fact has nothing to learn.
    await g.engine.editEntity({ sessionId: g.sessionId, entity: "rickard-snow", facts: { age: "40" } });
    const nothing = await g.engine.logScene({ sessionId: g.sessionId, summary: "x", present: ["Marro"], updates: [], secretsLearned: [{ entity: "rickard-snow", fact: "age", by: ["Marro"] }] });
    expect(!nothing.ok && nothing.refusal.message).toMatch(/public/);
  });

  it("can be set on create, by the user, and come back with a restore", async () => {
    const g = await game();
    const made = await g.engine.createEntity({ worldId: g.world.id, type: "item", name: "Valyrian dagger", source: "invention", facts: { holder: "Rickard Snow" } });
    expect(made.ok && made.value.facts.map((f) => [f.field, f.value])).toEqual([["holder", g.rickard.id]]);

    const u = await g.engine.userSetFacts({ entityId: g.volantis.id, facts: { population: "About a million" } });
    expect(u.ok).toBe(true);
    await g.engine.userSetFacts({ entityId: g.volantis.id, facts: { population: "Half a million" } });
    const versions = await g.storage.listVersions({ objectType: "entity", objectId: g.volantis.id });
    const first = versions.find((v) => JSON.stringify(v.after).includes("About a million"))!;
    const back = await g.engine.restoreVersion(first.id, "retcon");
    expect(back.ok).toBe(true);
    expect(effectiveFacts(await g.fresh(g.volantis.id), null)[0]!.value).toBe("About a million");
  });

  it("show on the Cast page", async () => {
    const g = await game();
    await g.engine.readEntity({ sessionId: g.sessionId, ref: "rickard-snow" });
    await g.engine.editEntity({ sessionId: g.sessionId, entity: "rickard-snow", facts: { stance: "ally", faction: "Golden Company" } });
    await g.engine.logScene({ sessionId: g.sessionId, summary: "Met.", present: ["Marro", "Rickard Snow"], updates: [] });
    const cast = (await g.views.cast(await g.scope()))!;
    expect(cast.met[0]!.facts.map((f) => [f.fact.field, f.text])).toEqual([
      ["faction", "Golden Company"],
      ["stance", "ally"],
    ]);
  });
});

describe("Quick facts in Markdown", () => {
  it("round-trip through a world export and a campaign export, secret knowers included", async () => {
    const g = await game();
    await g.engine.editEntity({ worldId: g.world.id, entity: "rickard-snow", facts: { age: "41", home: "Old Volantis" } });
    await g.engine.readEntity({ sessionId: g.sessionId, ref: "rickard-snow" });
    await g.engine.editEntity({ sessionId: g.sessionId, entity: "rickard-snow", facts: { status: "dead" } });
    await g.engine.editEntity({ sessionId: g.sessionId, entity: "rickard-snow", facts: { faction: "Golden Company" }, knows: ["Rickard Snow"] });

    const world = await exportWorld(g.storage, g.world.id);
    const page = [...world].find(([p]) => p.endsWith("rickard-snow.md"))![1];
    expect(page).toMatch(/facts:\n  age: "41"\n  home: volantis\n/);
    const copy = await importWorld(g.storage, world, { ownerId: g.user.id, meta: USER });
    expect(await exportWorld(g.storage, copy.id)).toEqual(world);

    const files = await exportCampaign(g.storage, g.campaign.id);
    const overlay = [...files].find(([p]) => p.includes("overlays/") && p.endsWith("rickard-snow.md"))![1];
    expect(overlay).toMatch(/status: dead/);
    expect(overlay).toMatch(/secret: true/);
    const back = await importCampaign(g.storage, files, { ownerId: g.user.id, meta: USER });
    const again = await exportCampaign(g.storage, back.campaign.id);
    const strip = (f: Map<string, string>) => [...f].filter(([p]) => p.includes("rickard-snow")).map(([, t]) => t.replace(/^id: .*$/m, ""));
    expect(strip(again)).toEqual(strip(files));

    const bad = new Map(world);
    const path = [...bad.keys()].find((p) => p.endsWith("rickard-snow.md"))!;
    bad.set(path, bad.get(path)!.replace("home: volantis", "home: braavos"));
    await expect(importWorld(g.storage, bad, { ownerId: g.user.id, meta: USER })).rejects.toThrow(/braavos/);
  });
});
