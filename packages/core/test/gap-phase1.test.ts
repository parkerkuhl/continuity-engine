// Gap list Phase 1 (approved by Parker 2026-11-29, SPEC "Web app screens"): read views built from data we
// already store. The Cast page, "Mentioned in" on entity pages, and the world home at the top of the wiki.
// Every one follows the player view.
import { describe, expect, it } from "vitest";
import { RulesEngine, TO_PC_KEY, WebViews, mentions } from "../src";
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
  await engine.createEntity({ worldId: base.world.id, campaignId: campaign.id, type: "character", name: "Yezzan", source: "invention", summary: "A surgeon." });
  await engine.updateCampaign({ sessionId, pcSheet: { name: "Marro" } });
  const scope = async () => (await views.scope({ worldId: base.world.id, campaignId: campaign.id }))!;
  return { ...base, ...pages, campaign, engine, views, scope, sessionId };
}

describe("Cast page", () => {
  it("lists characters seen with the PC, most recent first, with scene counts and labels", async () => {
    const g = await game();
    for (const ref of ["rickard-snow", "yezzan"]) await g.engine.readEntity({ sessionId: g.sessionId, ref });
    const log = async (present: string[], updates: object[] = []) => {
      const r = await g.engine.logScene({ sessionId: g.sessionId, summary: "A scene.", present, updates: updates as never });
      if (!r.ok) throw new Error(r.refusal.message);
    };
    await log(["Marro", "Rickard Snow"]);
    await log(["Marro", "Yezzan"]);
    await log(["Marro", "Rickard Snow"], [{ entities: ["rickard-snow"], type: "status-change", severity: "major", body: "Rickard is wounded.", knows: ["Marro"] }]);
    // A scene without the PC doesn't count as meeting anyone.
    await log(["Yezzan", "Rickard Snow"]);

    const cast = (await g.views.cast(await g.scope()))!;
    expect(cast.met.map((r) => [r.entity.slug, r.scenes, r.lastSeen?.number])).toEqual([
      ["rickard-snow", 2, 3],
      ["yezzan", 1, 2],
    ]);
    expect(cast.met[0]!.firstSeen).toEqual({ chapter: 1, number: 1 });
    expect(cast.met[0]!.latestStatus?.bodyMd).toBe("Rickard is wounded.");
    expect(cast.met.some((r) => r.entity.slug === "marro")).toBe(false);
    expect(cast.notSeen).toEqual([]);
  });

  it("puts labelled characters not seen yet in their own list, and the player view hides what the PC doesn't know", async () => {
    const g = await game();
    await g.engine.readEntity({ sessionId: g.sessionId, ref: "rickard-snow" });
    await g.engine.editEntity({ sessionId: g.sessionId, entity: "rickard-snow", sections: [{ key: TO_PC_KEY, body: "Half-brother", visibility: "secret" }] });
    await g.engine.readEntity({ sessionId: g.sessionId, ref: "yezzan" });
    await g.engine.editEntity({ sessionId: g.sessionId, entity: "yezzan", sections: [{ key: TO_PC_KEY, body: "Old friend" }] });
    // A status update the PC doesn't know.
    await g.engine.logScene({
      sessionId: g.sessionId,
      summary: "Off screen.",
      present: ["Yezzan"],
      updates: [{ entities: ["yezzan"], type: "status-change", severity: "minor", body: "Yezzan is in debt.", knows: ["Yezzan"] }],
    });

    const player = (await g.views.cast(await g.scope()))!;
    expect(player.met).toEqual([]);
    expect(player.notSeen.map((r) => [r.entity.slug, r.toPc, r.latestStatus])).toEqual([["yezzan", "Old friend", null]]);

    await g.engine.setSpoilers(g.campaign.id, true);
    const gm = (await g.views.cast(await g.scope()))!;
    expect(gm.notSeen.map((r) => [r.entity.slug, r.toPc])).toEqual([
      ["rickard-snow", "Half-brother"],
      ["yezzan", "Old friend"],
    ]);
    expect(gm.notSeen[1]!.latestStatus?.bodyMd).toBe("Yezzan is in debt.");
  });

  it("is only for campaigns", async () => {
    const g = await game();
    expect(await g.views.cast((await g.views.scope({ worldId: g.world.id }))!)).toBeNull();
  });
});

describe("Mentioned in", () => {
  it("lists pages that name this one in their summary or a visible section, by name, alias or [[link]]", async () => {
    const g = await game();
    const scope = await g.scope();
    // Rickard's summary names the Golden Company and Volantis; his secret Hiding section names Volantis too.
    expect((await g.views.mentionedIn(scope, g.company)).map((m) => [m.entity.slug, m.where])).toEqual([["rickard-snow", "Current state"]]);
    await g.storage.addSection(g.volantis.id, { heading: "Notable people", bodyMd: "The [[Commander]] keeps rooms here." }, USER);
    expect((await g.views.mentionedIn(scope, g.rickard)).map((m) => [m.entity.slug, m.where])).toEqual([["volantis", "Notable people"]]);
    // Nobody names the glossary.
    expect(await g.views.mentionedIn(scope, g.glossary)).toEqual([]);
  });

  it("leaves out secret sections in the player view", async () => {
    const g = await game();
    const camp = await g.storage.createEntity({ worldId: g.world.id, type: "place", name: "Red Quay", source: "canon", summary: "Old docks." }, USER);
    await g.storage.addSection(g.rickard.id, { heading: "Secret plan", bodyMd: "Meet at the Red Quay.", visibility: "secret" }, USER);
    expect(await g.views.mentionedIn(await g.scope(), camp)).toEqual([]);
    await g.engine.setSpoilers(g.campaign.id, true);
    expect((await g.views.mentionedIn(await g.scope(), camp)).map((m) => m.where)).toEqual(["Secret plan"]);
  });

  it("matches whole words outside code only", () => {
    expect(mentions("Snowfall in the north", ["Snow"])).toBe(false);
    expect(mentions("Ask snow about it", ["Snow"])).toBe(true);
    expect(mentions("`Volantis` in code", ["Volantis"])).toBe(false);
    expect(mentions("```\nVolantis\n```", ["Volantis"])).toBe(false);
    expect(mentions("See [[Old Volantis|the city]].", ["Volantis", "Old Volantis"])).toBe(true);
    expect(mentions("Al was here", ["Al"])).toBe(false);
  });
});

describe("World home", () => {
  it("counts world pages by type and shows campaigns, the as-of moment and the latest history", async () => {
    const g = await game();
    await g.engine.updateWorld({ worldId: g.world.id, asOf: "Spring, year 301" });
    for (const title of ["The Doom", "The Long Night", "The Siege", "Rickard's exile"]) {
      const r = await g.engine.writeTimeline({ worldId: g.world.id, title, when: "Long ago" });
      if (!r.ok) throw new Error(r.refusal.message);
    }
    const scope = (await g.views.scope({ worldId: g.world.id }))!;
    const home = await g.views.worldHome(scope);
    expect(home.asOf).toBe("Spring, year 301");
    // Campaign-only pages (Marro, Yezzan) aren't world pages.
    expect(home.counts).toEqual([
      { type: "character", n: 1 },
      { type: "place", n: 1 },
      { type: "faction", n: 1 },
      { type: "concept", n: 1 },
    ]);
    expect(home.campaigns.map((c) => c.name)).toEqual(["Run 1"]);
    expect(home.latestEntries.map((e) => e.title)).toEqual(["The Long Night", "The Siege", "Rickard's exile"]);
    expect(home.proposedPages).toBe(0);
  });
});
