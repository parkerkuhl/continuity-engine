// Gap list Phase 5 (SPEC "Nested pages", approved by Parker 2026-11-29): a page may sit inside another page of
// the same world (a tavern inside its city). Loops and world pages inside campaign-only pages are refused.
import { describe, expect, it } from "vitest";
import { RulesEngine, exportCampaign, exportWorld, importCampaign, importWorld } from "../src";
import { USER, seed, setup } from "./helpers";

async function game() {
  const base = await setup();
  const pages = await seed(base.storage, base.world.id);
  const campaign = await base.storage.createCampaign({ worldId: base.world.id, ownerId: base.user.id, name: "Run 1", approvalMode: "autopilot" }, USER);
  const engine = new RulesEngine(base.storage);
  const opened = await engine.openCampaign(campaign.id);
  if (!opened.ok) throw new Error(opened.refusal.message);
  const sessionId = opened.value.session.id;
  const fresh = async (id: string) => (await base.storage.getEntity(id))!;
  return { ...base, ...pages, campaign, engine, sessionId, fresh };
}

describe("Nested pages", () => {
  it("take a parent on create and edit, and the GM's context names the chain", async () => {
    const g = await game();
    const essos = await g.engine.createEntity({ worldId: g.world.id, type: "place", name: "Essos", source: "canon", summary: "The eastern continent." });
    expect(essos.ok).toBe(true);
    const moved = await g.engine.editEntity({ worldId: g.world.id, entity: "volantis", parent: "Essos" });
    expect(moved.ok).toBe(true);
    const inn = await g.engine.createEntity({ worldId: g.world.id, type: "place", name: "The Merchant's House", source: "invention", summary: "An inn by the Long Bridge.", parent: "Old Volantis" });
    expect(inn.ok).toBe(true);
    const innId = inn.ok ? inn.value.id : "";
    const page = await g.fresh(innId);
    expect(page.parentId).toBe(g.volantis.id);
    expect((await g.engine.parentChain(page)).map((p) => p.name)).toEqual(["Volantis", "Essos"]);

    const ctx = await g.engine.readEntity({ sessionId: g.sessionId, ref: "the-merchants-house" });
    expect(ctx.ok && ctx.value.context.parents.map((p) => p.name)).toEqual(["Volantis", "Essos"]);

    // Taking it out again.
    const out = await g.engine.editEntity({ worldId: g.world.id, entity: "the-merchants-house", parent: null });
    expect(out.ok).toBe(true);
    expect((await g.fresh(innId)).parentId).toBeNull();
  });

  it("refuse a page inside itself, a loop, an unknown page, and a world page inside a campaign-only page", async () => {
    const g = await game();
    await g.engine.createEntity({ worldId: g.world.id, type: "place", name: "Essos", source: "canon", summary: "The eastern continent." });
    await g.engine.editEntity({ worldId: g.world.id, entity: "volantis", parent: "Essos" });

    const self = await g.engine.editEntity({ worldId: g.world.id, entity: "volantis", parent: "Volantis" });
    expect(!self.ok && self.refusal.message).toMatch(/inside itself/);
    const loop = await g.engine.editEntity({ worldId: g.world.id, entity: "essos", parent: "Volantis" });
    expect(!loop.ok && loop.refusal.message).toMatch(/loop/);
    const unknown = await g.engine.editEntity({ worldId: g.world.id, entity: "volantis", parent: "Braavos" });
    expect(!unknown.ok && unknown.refusal.rule).toBe("unknown_reference");

    await g.engine.createEntity({ worldId: g.world.id, campaignId: g.campaign.id, type: "place", name: "The Hideout", source: "ruling", summary: "Only in this run." });
    const user = await g.engine.userSetParent({ entityId: g.volantis.id, parent: "The Hideout", campaignId: g.campaign.id });
    expect(!user.ok && user.refusal.message).toMatch(/world page can't sit inside it/);

    // Storage itself also refuses a loop.
    const essos = (await g.storage.listEntities(g.world.id)).find((e) => e.slug === "essos")!;
    await expect(g.storage.updateEntity(essos.id, { parentId: g.volantis.id }, USER)).rejects.toThrow();
  });

  it("can be set from the web app and restored from history", async () => {
    const g = await game();
    await g.engine.createEntity({ worldId: g.world.id, type: "place", name: "Essos", source: "canon", summary: "The eastern continent." });
    const set = await g.engine.userSetParent({ entityId: g.volantis.id, parent: "Essos" });
    expect(set.ok).toBe(true);
    const essosId = (await g.fresh(g.volantis.id)).parentId;
    expect(essosId).not.toBeNull();
    const same = await g.engine.userSetParent({ entityId: g.volantis.id, parent: "Essos" });
    expect(!same.ok && same.refusal.message).toMatch(/Nothing changed/);
    await g.engine.userSetParent({ entityId: g.volantis.id, parent: null });
    expect((await g.fresh(g.volantis.id)).parentId).toBeNull();

    const versions = await g.storage.listVersions({ objectType: "entity", objectId: g.volantis.id });
    const moved = versions.find((v) => v.reason?.includes("moved inside"))!;
    expect((await g.engine.restoreVersion(moved.id, "retcon")).ok).toBe(true);
    expect((await g.fresh(g.volantis.id)).parentId).toBe(essosId);
  });
});

describe("Nested pages in Markdown", () => {
  it("round-trip through world and campaign exports, and an unknown parent is refused", async () => {
    const g = await game();
    await g.engine.createEntity({ worldId: g.world.id, type: "place", name: "Essos", source: "canon", summary: "The eastern continent." });
    await g.engine.editEntity({ worldId: g.world.id, entity: "volantis", parent: "Essos" });
    await g.engine.createEntity({ worldId: g.world.id, campaignId: g.campaign.id, type: "place", name: "The Hideout", source: "ruling", summary: "Only in this run.", parent: "Volantis" });

    const world = await exportWorld(g.storage, g.world.id);
    const page = [...world].find(([p]) => p.endsWith("/volantis.md"))![1];
    expect(page).toMatch(/^parent: essos$/m);
    const copy = await importWorld(g.storage, world, { ownerId: g.user.id, meta: USER });
    expect(await exportWorld(g.storage, copy.id)).toEqual(world);
    const copied = (await g.storage.listEntities(copy.id)).find((e) => e.slug === "volantis")!;
    expect(copied.parentId).not.toBeNull();

    const files = await exportCampaign(g.storage, g.campaign.id);
    const hideout = [...files].find(([p]) => p.includes("overlays/") && p.endsWith("the-hideout.md"))![1];
    expect(hideout).toMatch(/^parent: volantis$/m);
    const back = await importCampaign(g.storage, files, { ownerId: g.user.id, meta: USER });
    const again = await exportCampaign(g.storage, back.campaign.id);
    const strip = (f: Map<string, string>) => [...f].filter(([p]) => p.endsWith("the-hideout.md") || p.endsWith("/volantis.md")).map(([, t]) => t.replace(/^id: .*$/m, ""));
    expect(strip(again)).toEqual(strip(files));

    const bad = new Map(world);
    const path = [...bad.keys()].find((p) => p.endsWith("/volantis.md"))!;
    bad.set(path, bad.get(path)!.replace("parent: essos", "parent: braavos"));
    await expect(importWorld(g.storage, bad, { ownerId: g.user.id, meta: USER })).rejects.toThrow(/braavos/);
  });
});
