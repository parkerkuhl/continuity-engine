// Deleting a world from the web app: it moves to Deleted worlds, Claude and the app stop seeing it and its
// campaigns, nothing is erased, and restore brings it all back. Another account can't delete or restore it.
import { describe, expect, it } from "vitest";
import { RulesEngine, scopeStorage } from "../src";
import { USER, openStore } from "./helpers";

async function setup() {
  const storage = await openStore();
  const engine = new RulesEngine(storage);
  const w = await engine.createWorld({ name: "The Free Cities", depth: "compact", approvalMode: "autopilot", author: "user" });
  if (!w.ok) throw new Error(w.refusal.message);
  const keep = await engine.createWorld({ name: "Ashfall Reach", depth: "compact", approvalMode: "autopilot", author: "user" });
  if (!keep.ok) throw new Error(keep.refusal.message);
  const e = await engine.createEntity({ worldId: w.value.id, type: "character", name: "Rickard Snow", source: "invention", summary: "Sellsword captain." });
  if (!e.ok) throw new Error(e.refusal.message);
  const c = await engine.createCampaign({ worldId: w.value.id, name: "Run" });
  if (!c.ok) throw new Error(c.refusal.message);
  const open = await engine.openCampaign(c.value.id);
  if (!open.ok) throw new Error(open.refusal.message);
  return { storage, engine, world: w.value, other: keep.value, entity: e.value, campaign: c.value, sessionId: open.value.session.id };
}

describe("Deleting a world", () => {
  it("needs the world's exact name", async () => {
    const g = await setup();
    const r = await g.engine.deleteWorld({ worldId: g.world.id, confirmName: "the free" });
    expect(r.ok).toBe(false);
    expect((await g.engine.listWorlds()).length).toBe(2);
  });

  it("hides the world, its campaigns, pages and sessions, and writes one versions row", async () => {
    const g = await setup();
    const before = (await g.storage.listVersions({ objectType: "world", objectId: g.world.id })).length;
    const r = await g.engine.deleteWorld({ worldId: g.world.id, confirmName: " The Free Cities " });
    expect(r.ok).toBe(true);
    expect((await g.storage.listVersions({ objectType: "world", objectId: g.world.id })).length).toBe(before + 1);

    expect((await g.engine.listWorlds()).map((x) => x.world.name)).toEqual(["Ashfall Reach"]);
    expect(await g.engine.storage.getWorld(g.world.id)).toBeNull();
    expect(await g.engine.storage.getCampaign(g.campaign.id)).toBeNull();
    expect(await g.engine.storage.getEntity(g.entity.id)).toBeNull();
    expect(await g.engine.storage.search(g.world.id, "Rickard")).toEqual([]);
    expect(await g.engine.storage.getOpenSession(g.campaign.id)).toBeNull();
    expect((await g.engine.openCampaign(g.campaign.id)).ok).toBe(false);
    expect((await g.engine.getContext({ sessionId: g.sessionId, present: ["Rickard Snow"] })).ok).toBe(false);
    expect((await g.engine.createCampaign({ worldId: g.world.id, name: "Again" })).ok).toBe(false);

    // Nothing is erased: the rows are still in storage.
    expect((await g.storage.getWorld(g.world.id))?.deletedAt).toBeTruthy();
    expect(await g.storage.getEntity(g.entity.id)).not.toBeNull();
    expect((await g.engine.deletedWorlds()).map((d) => [d.world.name, d.campaigns.length])).toEqual([["The Free Cities", 1]]);
  });

  it("restore brings everything back", async () => {
    const g = await setup();
    await g.engine.deleteWorld({ worldId: g.world.id, confirmName: "The Free Cities" });
    const r = await g.engine.restoreWorld({ worldId: g.world.id });
    expect(r.ok).toBe(true);
    expect(await g.engine.deletedWorlds()).toEqual([]);
    expect((await g.engine.listWorlds()).map((x) => x.world.name).sort()).toEqual(["Ashfall Reach", "The Free Cities"]);
    expect((await g.engine.storage.getEntity(g.entity.id))?.name).toBe("Rickard Snow");
    expect((await g.engine.openCampaign(g.campaign.id)).ok).toBe(true);
    expect((await g.engine.restoreWorld({ worldId: g.world.id })).ok).toBe(false); // not deleted any more
  });

  it("another account can't delete, see or restore it", async () => {
    const storage = await openStore();
    const parker = await storage.createUser({ id: "user-parker", name: "Parker" }, USER);
    const other = await storage.createUser({ id: "user-other", name: "Other" }, USER);
    const a = new RulesEngine(scopeStorage(storage, parker.id), { ownerId: parker.id });
    const b = new RulesEngine(scopeStorage(storage, other.id), { ownerId: other.id });
    const w = await a.createWorld({ name: "Mine", depth: "compact", approvalMode: "autopilot" });
    if (!w.ok) throw new Error(w.refusal.message);
    expect((await b.deleteWorld({ worldId: w.value.id, confirmName: "Mine" })).ok).toBe(false);
    expect((await a.deleteWorld({ worldId: w.value.id, confirmName: "Mine" })).ok).toBe(true);
    expect(await b.deletedWorlds()).toEqual([]);
    expect((await b.restoreWorld({ worldId: w.value.id })).ok).toBe(false);
    expect((await a.deletedWorlds()).map((d) => d.world.name)).toEqual(["Mine"]);
    expect((await a.restoreWorld({ worldId: w.value.id })).ok).toBe(true);
  });

  it("a second engine on the same database (the local MCP server) stops seeing it", async () => {
    const g = await setup();
    const mcp = new RulesEngine(g.storage);
    expect(await mcp.storage.getCampaign(g.campaign.id)).not.toBeNull();
    await g.engine.deleteWorld({ worldId: g.world.id, confirmName: "The Free Cities" });
    expect((await mcp.listWorlds()).map((x) => x.world.name)).toEqual(["Ashfall Reach"]);
    mcp.storage.forget(); // the cache lasts a few seconds
    expect(await mcp.storage.getCampaign(g.campaign.id)).toBeNull();
  });
});
