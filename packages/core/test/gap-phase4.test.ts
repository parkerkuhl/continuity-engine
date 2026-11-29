// Gap list Phase 4 (SPEC "Images", approved by Parker 2026-11-29): a page's image and a world's cover, stored in a
// file store, set from the web app only, one versions row per change, carried through export and import.
import { describe, expect, it } from "vitest";
import { MemoryFileStore, RulesEngine, exportCampaign, exportWorld } from "../src";
import { USER, seed, setup } from "./helpers";

const png = (n = 64) => ({ bytes: new Uint8Array(n).fill(7), contentType: "image/png" });

async function game() {
  const base = await setup();
  const pages = await seed(base.storage, base.world.id);
  const files = new MemoryFileStore();
  const engine = new RulesEngine(base.storage, { files });
  return { ...base, ...pages, files, engine };
}

describe("Images", () => {
  it("add, replace, re-alt and remove a page image, each one versions row, files kept for restore", async () => {
    const g = await game();
    const before = (await g.storage.listVersions({ objectType: "entity", objectId: g.rickard.id })).length;
    const added = await g.engine.userSetImage({ entityId: g.rickard.id, file: png(), alt: "Rickard in his armour", uploadedBy: g.user.id });
    expect(added.ok).toBe(true);
    const first = added.ok ? added.value! : null;
    expect(first!.key).toMatch(new RegExp(`^${g.world.ownerId}/[0-9a-f-]+\\.png$`));
    expect((await g.engine.readImage(first!.key))!.bytes.length).toBe(64);
    expect((await g.storage.getEntity(g.rickard.id))!.image).toEqual(first);

    const alt = await g.engine.userSetImage({ entityId: g.rickard.id, alt: "Rickard, scarred" });
    expect(alt.ok && alt.value!.key).toBe(first!.key);
    const replaced = await g.engine.userSetImage({ entityId: g.rickard.id, file: { bytes: new Uint8Array(10), contentType: "image/webp" } });
    expect(replaced.ok && replaced.value!.key).toMatch(/\.webp$/);
    expect(replaced.ok && replaced.value!.alt).toBe("Rickard, scarred");
    const removed = await g.engine.userSetImage({ entityId: g.rickard.id, file: null });
    expect(removed.ok).toBe(true);
    expect((await g.storage.getEntity(g.rickard.id))!.image).toBeNull();
    const versions = await g.storage.listVersions({ objectType: "entity", objectId: g.rickard.id });
    expect(versions.length - before).toBe(4);

    // Restore brings the first image back; its file is still in the store.
    const v = versions.find((x) => (x.after as { image?: { key: string } } | null)?.image?.key === first!.key && x.reason?.includes("added"))!;
    expect((await g.engine.restoreVersion(v.id, "retcon")).ok).toBe(true);
    const back = (await g.storage.getEntity(g.rickard.id))!.image!;
    expect(back.key).toBe(first!.key);
    expect(await g.engine.readImage(back.key)).not.toBeNull();
  });

  it("refuse other file types, oversize files, empty removes and bad keys", async () => {
    const g = await game();
    const gif = await g.engine.userSetImage({ entityId: g.rickard.id, file: { bytes: new Uint8Array(5), contentType: "image/gif" } });
    expect(!gif.ok && gif.refusal.message).toMatch(/PNG, JPEG or WebP/);
    const big = await g.engine.userSetImage({ entityId: g.rickard.id, file: png(2 * 1024 * 1024 + 1) });
    expect(!big.ok && big.refusal.message).toMatch(/2 MB/);
    const none = await g.engine.userSetImage({ entityId: g.rickard.id, file: null });
    expect(!none.ok && none.refusal.message).toMatch(/no image/);
    expect(await g.engine.readImage("../../etc/passwd")).toBeNull();
  });

  it("a world cover; the GM only reads that a page has an image", async () => {
    const g = await game();
    const cover = await g.engine.userSetImage({ worldId: g.world.id, file: png(), alt: "Map of the Free Cities" });
    expect(cover.ok).toBe(true);
    expect((await g.storage.getWorld(g.world.id))!.cover?.alt).toBe("Map of the Free Cities");
    const campaign = await g.storage.createCampaign({ worldId: g.world.id, ownerId: g.user.id, name: "Run 1", approvalMode: "autopilot" }, USER);
    await g.engine.userSetImage({ entityId: g.rickard.id, file: png() });
    const opened = await g.engine.openCampaign(campaign.id);
    const ctx = await g.engine.getContext({ sessionId: opened.ok ? opened.value.session.id : "", present: ["Rickard Snow"] });
    expect(ctx.ok && ctx.value.entities[0]!.entity.image).not.toBeNull();
  });

  it("travel through a world export and a campaign export with their files", async () => {
    const g = await game();
    await g.engine.userSetImage({ worldId: g.world.id, file: png(30), alt: "Cover" });
    await g.engine.userSetImage({ entityId: g.rickard.id, file: png(40), alt: "Portrait" });
    const campaign = await g.storage.createCampaign({ worldId: g.world.id, ownerId: g.user.id, name: "Run 1", approvalMode: "autopilot" }, USER);
    const own = await g.engine.createEntity({ worldId: g.world.id, campaignId: campaign.id, type: "character", name: "Marro", source: "ruling" });
    await g.engine.userSetImage({ entityId: own.ok ? own.value.id : "", file: { bytes: new Uint8Array(12), contentType: "image/jpeg" }, alt: "The squire" });

    const world = await exportWorld(g.storage, g.world.id);
    const guide = [...world].find(([p]) => p.endsWith("00-load-guide.md"))![1];
    expect(guide).toMatch(/cover:\n  file: images\/_cover\.png\n  alt: Cover/);
    expect([...world].find(([p]) => p.endsWith("rickard-snow.md"))![1]).toMatch(/image:\n  file: images\/rickard-snow\.png\n  alt: Portrait/);
    const images = await g.engine.exportImages({ worldId: g.world.id });
    expect(images.ok && [...images.value.keys()].sort()).toEqual([`worlds/the-free-cities/images/_cover.png`, `worlds/the-free-cities/images/rickard-snow.png`]);

    const copy = await g.engine.importWorld(world, images.ok ? images.value : undefined);
    expect(copy.ok).toBe(true);
    const id = copy.ok ? copy.value.id : "";
    expect((await g.storage.getWorld(id))!.cover?.alt).toBe("Cover");
    const rick = (await g.storage.listEntities(id)).find((e) => e.slug === "rickard-snow")!;
    expect((await g.engine.readImage(rick.image!.key))!.bytes.length).toBe(40);
    // Without the files, the pages come in without images.
    const bare = await g.engine.importWorld(world);
    expect((await g.storage.listEntities(bare.ok ? bare.value.id : "")).find((e) => e.slug === "rickard-snow")!.image).toBeNull();

    const files = await exportCampaign(g.storage, campaign.id);
    const cImages = await g.engine.exportImages({ campaignId: campaign.id });
    expect(cImages.ok && cImages.value.has("campaigns/run-1/images/marro.jpg")).toBe(true);
    const back = await g.engine.importCampaign(files, { images: cImages.ok ? cImages.value : new Map() });
    expect(back.ok).toBe(true);
    const marro = (await g.storage.listEntities(back.ok ? back.value.world.id : "", { campaignId: back.ok ? back.value.campaign.id : "" })).find((e) => e.slug === "marro")!;
    expect(marro.image?.alt).toBe("The squire");
  });
});
