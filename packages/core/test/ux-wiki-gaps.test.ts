// The main wiki gaps from the second UX review: GM view per device (F-02), undo and edit of a confirmed
// update (F-03), rename and type change (F-04), at the level the web app's server actions call.
import { describe, expect, it } from "vitest";
import { RulesEngine, WebViews, exportWorld, importWorld, type UpdateInput } from "../src";
import { USER, seed, setup } from "./helpers";

async function game() {
  const base = await setup();
  const ents = await seed(base.storage, base.world.id);
  const campaign = await base.storage.createCampaign({ worldId: base.world.id, ownerId: base.user.id, name: "Run 1", approvalMode: "autopilot" }, USER);
  const engine = new RulesEngine(base.storage);
  const views = new WebViews(engine);
  const opened = await engine.openCampaign(campaign.id);
  if (!opened.ok) throw new Error(opened.refusal.message);
  const sessionId = opened.value.session.id;
  const gm = async () => (await views.scope({ worldId: base.world.id, campaignId: campaign.id, spoilers: true }))!;
  const log = async (...updates: Partial<UpdateInput>[]) => {
    const r = await engine.logScene({
      sessionId,
      summary: "A scene.",
      present: ["rickard-snow"],
      updates: updates.map((u) => ({ entities: ["rickard-snow"], tags: ["ch-01"], type: "status-change", severity: "minor", body: "Rickard limps.", ...u }) as UpdateInput),
    });
    if (!r.ok) throw new Error(r.refusal.message);
    return base.storage.listUpdates(campaign.id);
  };
  const versions = async () => (await base.storage.listVersions({})).length;
  return { ...base, ...ents, campaign, engine, views, sessionId, gm, log, versions };
}

describe("GM view is per device", () => {
  it("the caller's choice wins over the campaign's flag, both ways", async () => {
    const g = await game();
    const at = { worldId: g.world.id, campaignId: g.campaign.id };
    await g.engine.setSpoilers(g.campaign.id, true);
    expect((await g.views.scope({ ...at, spoilers: false }))!.spoilers).toBe(false);
    await g.engine.setSpoilers(g.campaign.id, false);
    expect((await g.views.scope({ ...at, spoilers: true }))!.spoilers).toBe(true);
  });
});

describe("A confirmed update can be undone, brought back and edited", () => {
  it("undo retcons it with one versions row, drops it from the GM's context, and bring back confirms it", async () => {
    const g = await game();
    const [u] = await g.log({});
    expect(u!.status).toBe("confirmed");
    const n = await g.versions();
    const undone = await g.engine.userUndoUpdate(u!.id);
    expect(undone.ok && undone.value.update.status).toBe("retconned");
    expect(await g.versions()).toBe(n + 1);
    const read = async () => {
      const r = await g.engine.readEntity({ sessionId: g.sessionId, ref: "rickard-snow" });
      return r.ok ? JSON.stringify(r.value.context) : "";
    };
    expect(await read()).not.toContain("Rickard limps.");
    const twice = await g.engine.userUndoUpdate(u!.id);
    expect(twice.ok).toBe(false);

    expect((await g.engine.userBringBackUpdate(u!.id)).ok).toBe(true);
    expect((await g.storage.getUpdate(u!.id))!.status).toBe("confirmed");
    expect(await read()).toContain("Rickard limps.");
    const hist = (await g.views.entity(await g.gm(), "rickard-snow"))!.history.filter((v) => v.label === "Update #1");
    expect(hist.map((v) => v.reason).sort()).toEqual(["brought back by the user", "undone by the user"]);
  });

  it("undo lets the update it replaced stand again, unless another one replaces it too", async () => {
    const g = await game();
    const [first] = await g.log({});
    const [, second] = await g.log({ body: "Rickard walks straight.", supersedes: first!.seq });
    expect((await g.storage.getUpdate(first!.id))!.status).toBe("superseded");
    const r = await g.engine.userUndoUpdate(second!.id);
    expect(r.ok && r.value.restored?.id).toBe(first!.id);
    expect((await g.storage.getUpdate(first!.id))!.status).toBe("confirmed");
    await g.engine.userBringBackUpdate(second!.id);
    expect((await g.storage.getUpdate(first!.id))!.status).toBe("superseded");

    const [, , third] = await g.log({ body: "Rickard rides.", supersedes: first!.seq });
    if (third?.status === "confirmed") {
      const again = await g.engine.userUndoUpdate(second!.id);
      expect(again.ok && again.value.restored).toBeNull();
      expect((await g.storage.getUpdate(first!.id))!.status).toBe("superseded");
    }
  });

  it("editing one needs an edit kind for new text and keeps it confirmed; undone ones can't be edited", async () => {
    const g = await game();
    const [u] = await g.log({});
    const no = await g.engine.userEditUpdate(u!.id, { body: "Rickard limps on the left." });
    expect(!no.ok && no.refusal.rule).toBe("edit_kind_required");
    const yes = await g.engine.userEditUpdate(u!.id, { body: "Rickard limps on the left.", editKind: "retcon" });
    expect(yes.ok && [yes.value.status, yes.value.bodyMd]).toEqual(["confirmed", "Rickard limps on the left."]);
    const next = await g.engine.openCampaign(g.campaign.id);
    expect(next.ok && next.value.changes.flatMap((c) => c.changes).some((v) => v.objectType === "update" && v.editKind === "retcon")).toBe(true);
    await g.engine.userUndoUpdate(u!.id);
    expect((await g.engine.userEditUpdate(u!.id, { body: "x", editKind: "retcon" })).ok).toBe(false);
  });

  it("history in player view leaves out updates the PC doesn't know", async () => {
    const g = await game();
    const [u] = await g.log({ body: "Rickard sold the plans." });
    await g.engine.userUndoUpdate(u!.id);
    const player = (await g.views.scope({ worldId: g.world.id, campaignId: g.campaign.id, spoilers: false }))!;
    expect((await g.views.entity(player, "rickard-snow"))!.history.some((v) => v.objectType === "update")).toBe(false);
  });
});

describe("A page can be renamed and change type", () => {
  it("rename keeps the slug and the old name as an alias, and undo restores both", async () => {
    const g = await game();
    const r = await g.engine.userEditEntity({ entityId: g.rickard.id, patch: { name: "  Rickard   Stone " }, editKind: "retcon" });
    expect(r.ok && [r.value.name, r.value.slug, r.value.aliases.includes(g.rickard.name)]).toEqual(["Rickard Stone", "rickard-snow", true]);
    for (const ref of ["Rickard Stone", g.rickard.name, "rickard-snow"]) {
      const res = await g.storage.resolveEntity(g.world.id, ref, { campaignId: g.campaign.id });
      expect(res.status === "resolved" && res.entity.id).toBe(g.rickard.id);
    }
    // Back to the old name: it stops being its own alias.
    const back = await g.engine.userEditEntity({ entityId: g.rickard.id, patch: { name: g.rickard.name }, editKind: "retcon" });
    expect(back.ok && back.value.aliases).not.toContain(g.rickard.name);
    expect(back.ok && back.value.aliases).toContain("Rickard Stone");
    const v = (await g.storage.listVersions({ objectType: "entity", objectId: g.rickard.id })).find((x) => (x.after as { name: string }).name === "Rickard Stone")!;
    await g.engine.restoreVersion(v.id, "retcon", "before");
    const now = (await g.storage.getEntity(g.rickard.id))!;
    expect([now.name, now.aliases]).toEqual([g.rickard.name, g.rickard.aliases]);
  });

  it("refuses an empty name, a missing edit kind, and a name another page answers to, in any campaign of the world", async () => {
    const g = await game();
    const rename = (name: string, editKind?: "retcon") => g.engine.userEditEntity({ entityId: g.rickard.id, patch: { name }, ...(editKind && { editKind }) });
    const rule = async (p: ReturnType<typeof rename>) => {
      const r = await p;
      return r.ok ? "ok" : r.refusal.rule;
    };
    expect(await rule(rename("  ", "retcon"))).toBe("invalid");
    expect(await rule(rename("Rickard Stone"))).toBe("edit_kind_required");
    expect(await rule(rename("volantis", "retcon"))).toBe("duplicate");
    await g.engine.userCreateEntity({ worldId: g.world.id, campaignId: g.campaign.id, type: "character", name: "Marro", source: "invention", summary: "" });
    expect(await rule(rename("Marro", "retcon"))).toBe("duplicate");
  });

  it("a type change drops the quick facts that don't fit, survives an export, and undo brings them back", async () => {
    const g = await game();
    await g.engine.userSetFacts({ entityId: g.rickard.id, facts: { age: "41", status: "alive" } });
    const r = await g.engine.userEditEntity({ entityId: g.rickard.id, patch: { type: "faction" }, editKind: "retcon" });
    expect(r.ok && [r.value.type, r.value.facts]).toEqual(["faction", []]);
    const files = await exportWorld(g.storage, g.world.id);
    const again = await importWorld(g.storage, files, { ownerId: g.user.id, meta: USER });
    expect((await g.storage.getEntityBySlug(again.id, "rickard-snow"))!.type).toBe("faction");
    const v = (await g.storage.listVersions({ objectType: "entity", objectId: g.rickard.id })).find((x) => (x.after as { type: string }).type === "faction")!;
    await g.engine.restoreVersion(v.id, "retcon", "before");
    expect((await g.storage.getEntity(g.rickard.id))!.facts.map((f) => f.field).sort()).toEqual(["age", "status"]);
  });

  it("the player character's page stays a character", async () => {
    const g = await game();
    await g.engine.updateCampaign({ sessionId: g.sessionId, pcSheet: { name: g.rickard.name } });
    const r = await g.engine.userEditEntity({ entityId: g.rickard.id, patch: { type: "place" }, editKind: "retcon" });
    expect(!r.ok && r.refusal.message).toContain("player character");
  });
});
