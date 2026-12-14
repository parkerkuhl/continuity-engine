/**
 * Deleted worlds (the user's trash). `hideDeletedWorlds(storage)` returns a `Storage` in which a world with
 * `deletedAt` set, and every campaign in it, reads as missing, the same way `scopeStorage` hides another
 * account's worlds: lookups come back empty, so engine and web paths refuse with `not_found`, and writes
 * that name a deleted world or campaign directly are refused too. Nothing is erased; restoring the world
 * (clearing `deletedAt` on the storage underneath) brings everything back.
 *
 * `RulesEngine` wraps its storage with this. A world's deleted state is cached for a few seconds so a
 * busy scene doesn't look the world up on every call; another process (the local MCP server next to the
 * web app) sees a delete or restore within that time. `forget()` drops the cache after a change here.
 */
import type { Storage } from "./types";
import { StorageError } from "./types";

const WORLD_TTL_MS = 3000;

export type TrashAwareStorage = Storage & { forget(worldId?: string): void };

export function hideDeletedWorlds(inner: Storage): TrashAwareStorage {
  const worldState = new Map<string, { live: boolean; at: number }>();
  /** A campaign never moves to another world, so this is cached for good. */
  const campaignWorld = new Map<string, string | null>();

  const worldLive = async (id: string | null | undefined): Promise<boolean> => {
    if (!id) return false;
    const hit = worldState.get(id);
    if (hit && Date.now() - hit.at < WORLD_TTL_MS) return hit.live;
    const w = await inner.getWorld(id);
    const live = !!w && !w.deletedAt;
    worldState.set(id, { live, at: Date.now() });
    return live;
  };
  const campaignLive = async (id: string | null | undefined): Promise<boolean> => {
    if (!id) return false;
    if (!campaignWorld.has(id)) {
      const c = await inner.getCampaign(id);
      if (!c) return false; // not cached: it may be created later
      campaignWorld.set(id, c.worldId);
    }
    return worldLive(campaignWorld.get(id));
  };
  /** A world id plus an optional campaign id, as most lookups take them. */
  const scopeLive = async (worldId: string, campaignId?: string | null) => (await worldLive(worldId)) && (!campaignId || (await campaignLive(campaignId)));
  const denied = (what: string): never => {
    throw new StorageError("not_found", `${what} not found`);
  };

  const overrides: Partial<TrashAwareStorage> = {
    forget: (worldId?: string) => {
      if (worldId) worldState.delete(worldId);
      else worldState.clear();
    },

    // worlds
    getWorld: async (id) => ((await worldLive(id)) ? inner.getWorld(id) : null),
    listWorlds: async (ownerId) => (await inner.listWorlds(ownerId)).filter((w) => !w.deletedAt),
    updateWorld: async (id, patch, meta) => ((await worldLive(id)) ? inner.updateWorld(id, patch, meta) : denied(`world ${id}`)),

    // campaigns
    createCampaign: async (input, meta) => ((await worldLive(input.worldId)) ? inner.createCampaign(input, meta) : denied(`world ${input.worldId}`)),
    getCampaign: async (id) => ((await campaignLive(id)) ? inner.getCampaign(id) : null),
    listCampaigns: async (worldId) => ((await worldLive(worldId)) ? inner.listCampaigns(worldId) : []),
    updateCampaign: async (id, patch, meta) => ((await campaignLive(id)) ? inner.updateCampaign(id, patch, meta) : denied(`campaign ${id}`)),

    // pages
    createEntity: async (input, meta) => ((await scopeLive(input.worldId, input.campaignId)) ? inner.createEntity(input, meta) : denied(`world ${input.worldId}`)),
    getEntity: async (id) => {
      const e = await inner.getEntity(id);
      return e && (await scopeLive(e.worldId, e.campaignId)) ? e : null;
    },
    getEntityBySlug: async (worldId, slug) => ((await worldLive(worldId)) ? inner.getEntityBySlug(worldId, slug) : null),
    getPage: async (entityId, opts) => ((await overrides.getEntity!(entityId)) && (!opts?.campaignId || (await campaignLive(opts.campaignId))) ? inner.getPage(entityId, opts) : null),
    listEntities: async (worldId, opts) => ((await scopeLive(worldId, opts?.campaignId)) ? inner.listEntities(worldId, opts) : []),
    resolveEntity: async (worldId, ref, opts) => ((await scopeLive(worldId, opts?.campaignId)) ? inner.resolveEntity(worldId, ref, opts) : { status: "unknown", ref, suggestions: [] }),
    search: async (worldId, query, opts) => ((await scopeLive(worldId, opts?.campaignId)) ? inner.search(worldId, query, opts) : []),

    // world-keyed rows
    createRuling: async (input, meta) => ((await scopeLive(input.worldId, input.campaignId)) ? inner.createRuling(input, meta) : denied(`world ${input.worldId}`)),
    listRulings: async (worldId, campaignId) => ((await scopeLive(worldId, campaignId)) ? inner.listRulings(worldId, campaignId) : []),
    createTimelineEntry: async (input, meta) => ((await scopeLive(input.worldId, input.campaignId)) ? inner.createTimelineEntry(input, meta) : denied(`world ${input.worldId}`)),
    listTimelineEntries: async (worldId, opts) => ((await scopeLive(worldId, opts?.campaignId)) ? inner.listTimelineEntries(worldId, opts) : []),

    // play: the engine and the stateless MCP endpoint find a campaign's session by these
    openSession: async (campaignId) => ((await campaignLive(campaignId)) ? inner.openSession(campaignId) : denied(`campaign ${campaignId}`)),
    getSession: async (id) => {
      const s = await inner.getSession(id);
      return s && (await campaignLive(s.campaignId)) ? s : null;
    },
    getOpenSession: async (campaignId) => ((await campaignLive(campaignId)) ? inner.getOpenSession(campaignId) : null),
  };

  return new Proxy(inner as TrashAwareStorage, {
    get(target, prop, receiver) {
      if (prop in overrides) return overrides[prop as keyof TrashAwareStorage];
      const v = Reflect.get(target, prop, receiver);
      return typeof v === "function" ? v.bind(target) : v;
    },
  });
}
