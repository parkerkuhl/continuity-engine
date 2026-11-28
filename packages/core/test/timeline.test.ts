// Timelines: the world timeline reads the Timeline page as eras of dated lines; the campaign timeline is world
// history, then chapter > scene > what was saved, with the player view applied.
import { describe, expect, it } from "vitest";
import { RulesEngine, WebViews, exportCampaign, importCampaign, timelineLines } from "../src";
import { AI, USER, seed, setup } from "./helpers";

describe("timelineLines", () => {
  it("reads bold-led list items as dated lines and keeps other text as intro", () => {
    const r = timelineLines(
      ["Counted in years of the Compact.", "", "- **Year 1**: the Compact is sworn.", "- **Year 201** - the Night of No Lights.", "* **Year 212.** Now.", "- **Before the Compact**", "  The long dark.", "- not dated"].join("\n"),
    );
    expect(r.entries).toEqual([
      { when: "Year 1", text: "the Compact is sworn." },
      { when: "Year 201", text: "the Night of No Lights." },
      { when: "Year 212", text: "Now." },
      { when: "Before the Compact", text: "The long dark." },
    ]);
    expect(r.intro).toBe("Counted in years of the Compact.\n\n- not dated");
  });

  it("ignores list items inside a code fence", () => {
    expect(timelineLines("```\n- **Year 1**: x\n```").entries).toEqual([]);
  });
});

describe("Timelines", () => {
  it("orders world and campaign entries by position, places entries with after, and removes without deleting", async () => {
    const { storage, world, user } = await setup();
    const { rickard } = await seed(storage, world.id);
    const engine = new RulesEngine(storage);
    const add = async (x: Parameters<RulesEngine["userWriteTimeline"]>[0]) => {
      const r = await engine.userWriteTimeline(x);
      if (!r.ok) throw new Error(r.refusal.message);
      return r.value;
    };
    const one = await add({ worldId: world.id, when: "Year 1", title: "The Compact is sworn" });
    const three = await add({ worldId: world.id, when: "Year 201", title: "The Night of No Lights", entities: ["the bastard sellsword"] });
    const two = await add({ worldId: world.id, when: "Year 181", title: "Corwen becomes keeper", after: one.id });
    const zero = await add({ worldId: world.id, when: "Before", title: "The long dark", after: "start" });
    expect(three.entityIds).toEqual([rickard.id]);
    expect(three.source).toBe("canon");
    const order = async (campaignId?: string) => (await storage.listTimelineEntries(world.id, { campaignId: campaignId ?? null })).map((t) => t.title);
    expect(await order()).toEqual(["The long dark", "The Compact is sworn", "Corwen becomes keeper", "The Night of No Lights"]);

    // During play, a new entry joins the campaign's own history; other campaigns and the world don't see it.
    const c = await storage.createCampaign({ worldId: world.id, ownerId: user.id, name: "Run", approvalMode: "review" }, USER);
    const other = await storage.createCampaign({ worldId: world.id, ownerId: user.id, name: "Other", approvalMode: "review" }, USER);
    const opened = await engine.openCampaign(c.id);
    if (!opened.ok) throw new Error(opened.refusal.message);
    const sessionId = opened.value.session.id;
    const mine = await engine.writeTimeline({ sessionId, when: "Year 205", title: "Asha's ship goes down", after: three.id, visibility: "secret" });
    expect(mine.ok && mine.value).toMatchObject({ campaignId: c.id, source: "invention", visibility: "secret" });
    expect(await order(c.id)).toEqual(["The long dark", "The Compact is sworn", "Corwen becomes keeper", "The Night of No Lights", "Asha's ship goes down"]);
    expect(await order(other.id)).not.toContain("Asha's ship goes down");
    expect(await order()).not.toContain("Asha's ship goes down");

    // Refusals: unknown page, ruling source, no title, an entry from another campaign.
    expect(await engine.writeTimeline({ sessionId, title: "x", entities: ["nobody at all"] })).toMatchObject({ ok: false, refusal: { rule: "unknown_reference" } });
    expect(await engine.writeTimeline({ sessionId, title: "x", source: "ruling" })).toMatchObject({ ok: false, refusal: { rule: "invalid" } });
    expect(await engine.writeTimeline({ worldId: world.id, when: "Year 3" })).toMatchObject({ ok: false, refusal: { rule: "invalid" } });
    expect(await engine.userWriteTimeline({ worldId: world.id, campaignId: other.id, entry_id: (mine.ok && mine.value.id) || "", title: "y" })).toMatchObject({ ok: false });

    // Remove keeps the row and writes one version; restoring the version before brings it back.
    const before = (await storage.listVersions({ objectType: "timeline_entry", objectId: two.id })).length;
    const gone = await engine.userWriteTimeline({ worldId: world.id, entry_id: two.id, remove: true });
    expect(gone.ok && gone.value.removed).toBe(true);
    expect(await order()).not.toContain("Corwen becomes keeper");
    expect((await storage.listTimelineEntries(world.id, { includeRemoved: true })).map((t) => t.id)).toContain(two.id);
    const vs = await storage.listVersions({ objectType: "timeline_entry", objectId: two.id });
    expect(vs.length).toBe(before + 1);
    const removal = vs.find((v) => (v.after as { removed: boolean }).removed)!;
    expect((await engine.restoreVersion(removal.id, "retcon", "before")).ok).toBe(true);
    expect(await order()).toContain("Corwen becomes keeper");
    await engine.userWriteTimeline({ worldId: world.id, entry_id: two.id, remove: true });
    expect(await engine.userWriteTimeline({ worldId: world.id, entry_id: two.id, title: "x" })).toMatchObject({ ok: false });
    expect((await engine.userWriteTimeline({ worldId: world.id, entry_id: two.id, remove: false })).ok).toBe(true);
    expect(await order()).toContain("Corwen becomes keeper");

    // The GM reads every entry, secrets too.
    const read = await engine.readTimeline({ sessionId });
    expect(read.ok && read.value.entries.length).toBe(5);
    void zero;
  });

  it("turns an older Timeline page's dated lines into entries, once", async () => {
    const { storage, world } = await setup();
    const tl = await storage.createEntity({ worldId: world.id, type: "concept", name: "Timeline", source: "invention", summary: "Key dates." }, USER);
    await storage.addSection(tl.id, { heading: "Years", bodyMd: "- **Year 1**: the Compact.\n- **Year 201**: the Night of No Lights." }, USER);
    await storage.addSection(tl.id, { heading: "Truth", bodyMd: "- **Year 200**: the Guild sold the lights.", visibility: "secret" }, USER);
    const engine = new RulesEngine(storage);
    const views = new WebViews(engine);
    const player = (await views.scope({ worldId: world.id, spoilers: false }))!;
    expect((await views.worldTimeline(player)).pageLines).toBe(2);
    const r = await engine.entriesFromTimelinePage(world.id);
    expect(r.ok && r.value.map((t) => [t.when, t.title, t.visibility, t.source])).toEqual([
      ["Year 1", "The Compact", "public", "invention"],
      ["Year 201", "The Night of No Lights", "public", "invention"],
      ["Year 200", "The Guild sold the lights", "secret", "invention"],
    ]);
    expect((await engine.entriesFromTimelinePage(world.id)).ok).toBe(false);
    const w = await views.worldTimeline(player);
    expect(w.pageLines).toBe(0);
    expect(w.entries.map((e) => e.entry.when)).toEqual(["Year 1", "Year 201"]);
    expect(w.hidden).toBe(1);
  });

  it("lays a campaign out as world history, then chapter > scene > saved updates, with the player view applied", async () => {
    const { storage, world, user } = await setup();
    const { rickard, volantis } = await seed(storage, world.id);
    const engine = new RulesEngine(storage);
    const views = new WebViews(engine);
    await engine.userWriteTimeline({ worldId: world.id, when: "Year 1", title: "The Compact" });
    await engine.userWriteTimeline({ worldId: world.id, when: "Year 200", title: "The Guild sells the lights", visibility: "secret" });
    const night = await storage.createEntity({ worldId: world.id, type: "event", name: "Night of No Lights", source: "canon", summary: "Every lamp went dark." }, USER);
    await storage.createEntity({ worldId: world.id, type: "event", name: "The Drowning", source: "canon", summary: "" }, USER);
    await engine.userWriteTimeline({ worldId: world.id, when: "Year 201", title: "Night of No Lights", entities: [night.slug] });

    const c = await storage.createCampaign({ worldId: world.id, ownerId: user.id, name: "Run", approvalMode: "autopilot", asOfStoryTime: "Year 212" }, USER);
    const pc = await storage.createEntity({ worldId: world.id, campaignId: c.id, type: "character", name: "Asha", source: "invention" }, AI);
    await storage.setPcSheet({ campaignId: c.id, data: { name: "Asha" } }, USER);
    await engine.userWriteTimeline({ worldId: world.id, campaignId: c.id, when: "Year 211", title: "Asha's ship goes down" });
    await storage.createChapter({ campaignId: c.id, number: 1, title: "Landfall", summaryMd: "Asha reaches Volantis.", closedAt: new Date().toISOString() }, AI);
    const s1 = await storage.createScene({ campaignId: c.id, chapter: 1, placeEntityId: volantis.id, presentEntityIds: [pc.id, rickard.id] }, AI);
    await storage.updateScene(s1.id, { summaryMd: "At the gate.", loggedAt: new Date().toISOString() }, AI);
    await storage.createScene({ campaignId: c.id, chapter: 2 }, AI);
    const base = { campaignId: c.id, entityIds: [rickard.id], tags: [], type: "new-fact" as const, severity: "minor" as const, status: "confirmed" as const };
    await storage.createUpdate({ ...base, chapter: 1, sceneId: s1.id, bodyMd: "Known", knows: [pc.id] }, AI);
    await storage.createUpdate({ ...base, chapter: 1, sceneId: s1.id, bodyMd: "Secret" }, AI);
    await storage.createUpdate({ ...base, chapter: 1, sceneId: s1.id, bodyMd: "Rejected", status: "rejected", knows: [pc.id] }, AI);
    await storage.createUpdate({ ...base, chapter: 2, bodyMd: "Between scenes", knows: [pc.id] }, AI);

    const player = (await views.scope({ worldId: world.id, campaignId: c.id }))!;
    const t = (await views.campaignTimeline(player))!;
    expect(t.world.asOf).toBe("Year 212");
    expect(t.world.entries.map((e) => [e.entry.title, e.campaignLayer])).toEqual([
      ["The Compact", false],
      ["Night of No Lights", false],
      ["Asha's ship goes down", true],
    ]);
    expect(t.world.entries[1]!.entities.map((e) => e.name)).toEqual(["Night of No Lights"]);
    expect(t.world.hidden).toBe(1);
    expect(t.world.unplacedEvents.map((e) => e.name)).toEqual(["The Drowning"]);
    expect(t.chapters.map((ch) => [ch.number, ch.title, ch.closed])).toEqual([
      [1, "Landfall", true],
      [2, null, false],
    ]);
    const sc = t.chapters[0]!.scenes[0]!;
    expect(sc).toMatchObject({ number: 1, place: { name: "Volantis" }, summary: "At the gate.", logged: true });
    expect(sc.present.map((p) => p.name)).toEqual(["Asha", "Rickard Snow"]);
    expect(sc.updates.map((u) => u.update.bodyMd)).toEqual(["Known"]);
    expect(t.chapters[1]!.scenes[0]!.logged).toBe(false);
    expect(t.chapters[1]!.loose.map((u) => u.update.bodyMd)).toEqual(["Between scenes"]);
    expect(t.hiddenUpdates).toBe(1);
    expect(t.latest).toMatchObject({ chapter: 1, number: 1 });

    await engine.setSpoilers(c.id, true);
    const gm = (await views.campaignTimeline((await views.scope({ worldId: world.id, campaignId: c.id }))!))!;
    expect(gm.chapters[0]!.scenes[0]!.updates.map((u) => u.update.bodyMd)).toEqual(["Known", "Secret"]);
    expect(gm.world.entries.map((e) => e.entry.title)).toContain("The Guild sells the lights");
    expect(gm.hiddenUpdates).toBe(0);
  });

  it("reveals a secret entry to the PC through play: write_timeline knows, then log_scene secrets_learned", async () => {
    const { storage, world, user } = await setup();
    const { rickard } = await seed(storage, world.id);
    const engine = new RulesEngine(storage);
    const views = new WebViews(engine);
    const pub = await engine.userWriteTimeline({ worldId: world.id, when: "Year 1", title: "The Compact" });
    const guild = await engine.userWriteTimeline({ worldId: world.id, when: "Year 200", title: "The Guild sells the lights", visibility: "secret" });
    if (!pub.ok || !guild.ok) throw new Error("setup");
    const c = await storage.createCampaign({ worldId: world.id, ownerId: user.id, name: "Run", approvalMode: "autopilot" }, USER);
    const pc = await storage.createEntity({ worldId: world.id, campaignId: c.id, type: "character", name: "Asha", source: "invention" }, AI);
    await storage.setPcSheet({ campaignId: c.id, data: { name: "Asha" } }, USER);
    const opened = await engine.openCampaign(c.id);
    if (!opened.ok) throw new Error(opened.refusal.message);
    const sessionId = opened.value.session.id;

    // knows only goes with a secret entry; an NPC who knows doesn't show it to the player.
    expect(await engine.writeTimeline({ sessionId, title: "x", knows: [rickard.slug] })).toMatchObject({ ok: false, refusal: { rule: "invalid" } });
    const ship = await engine.writeTimeline({ sessionId, when: "Year 205", title: "Rickard sank the ship", visibility: "secret", knows: [rickard.slug] });
    if (!ship.ok) throw new Error(ship.refusal.message);
    const player = async () => (await views.worldTimeline((await views.scope({ worldId: world.id, campaignId: c.id }))!)).entries.map((e) => [e.entry.title, e.knownByPc]);
    expect(await player()).toEqual([["The Compact", false]]);

    // Refusals: a public entry, an unknown id. Nothing is written.
    const scene = (x: object[]) => engine.logScene({ sessionId, summary: "Rickard confesses.", present: [], updates: [], secretsLearned: x as never });
    expect(await scene([{ timeline_entry: pub.value.id, by: ["Asha"] }])).toMatchObject({ ok: false, refusal: { rule: "invalid" } });
    expect(await scene([{ timeline_entry: "nope", by: ["Asha"] }])).toMatchObject({ ok: false, refusal: { rule: "not_found" } });
    expect(await scene([{ timeline_entry: ship.value.id, entity: "rickard-snow", by: ["Asha"] }])).toMatchObject({ ok: false, refusal: { rule: "invalid" } });

    const logged = await scene([{ timeline_entry: ship.value.id, by: ["Asha"] }, { timeline_entry: guild.value.id, by: ["Asha"] }]);
    if (!logged.ok) throw new Error(logged.refusal.message);
    expect(logged.value.historyLearned.map((h) => [h.entry.title, h.knowers.map((k) => k.name).sort()])).toEqual([
      ["Rickard sank the ship", ["Asha", "Rickard Snow"]],
      ["The Guild sells the lights", ["Asha"]],
    ]);
    expect(await player()).toEqual([
      ["The Compact", false],
      ["The Guild sells the lights", true],
      ["Rickard sank the ship", true],
    ]);
    // Knowers are GM view only; the change is in the changelog.
    expect((await views.worldTimeline((await views.scope({ worldId: world.id, campaignId: c.id }))!)).entries.every((e) => e.knows.length === 0)).toBe(true);
    await engine.setSpoilers(c.id, true);
    const gm = await views.worldTimeline((await views.scope({ worldId: world.id, campaignId: c.id }))!);
    expect(gm.entries.find((e) => e.entry.id === ship.value.id)!.knows.map((k) => k.name).sort()).toEqual(["Asha", "Rickard Snow"]);
    expect((await storage.listVersions({ objectType: "timeline_entry", objectId: guild.value.id })).length).toBe(2);
    // Another campaign's PC doesn't learn it.
    const other = await storage.createCampaign({ worldId: world.id, ownerId: user.id, name: "Other", approvalMode: "autopilot" }, USER);
    await storage.createEntity({ worldId: world.id, campaignId: other.id, type: "character", name: "Bran", source: "invention" }, AI);
    await storage.setPcSheet({ campaignId: other.id, data: { name: "Bran" } }, USER);
    const otherView = await views.worldTimeline((await views.scope({ worldId: world.id, campaignId: other.id }))!);
    expect(otherView.entries.map((e) => e.entry.title)).toEqual(["The Compact"]);
    void pc;
  });
});

describe("Timelines in the Markdown export", () => {
  it("round-trips world and campaign entries, with positions and pages, and checks page references before writing", async () => {
    const { storage, world, user } = await setup();
    const { rickard } = await seed(storage, world.id);
    const engine = new RulesEngine(storage);
    const a = await engine.userWriteTimeline({ worldId: world.id, when: "Year 1", title: "The Compact", body: "Sworn at the Spire.\n\n## not a heading" });
    await engine.userWriteTimeline({ worldId: world.id, when: "Year 201", title: "The Night of No Lights", entities: [rickard.slug], visibility: "secret", source: "invention" });
    const removed = await engine.userWriteTimeline({ worldId: world.id, title: "Gone" });
    await engine.userWriteTimeline({ worldId: world.id, entry_id: removed.ok ? removed.value.id : "", remove: true });
    const c = await storage.createCampaign({ worldId: world.id, ownerId: user.id, name: "Run", approvalMode: "review" }, USER);
    await engine.userWriteTimeline({ worldId: world.id, campaignId: c.id, when: "Year 100", title: "Asha's grandmother sails", after: a.ok ? a.value.id : "" });

    const pc = await storage.createEntity({ worldId: world.id, campaignId: c.id, type: "character", name: "Asha", source: "invention" }, AI);
    const secretWorld = (await storage.listTimelineEntries(world.id)).find((t) => t.visibility === "secret")!;
    await storage.addTimelineEntryKnowers(secretWorld.id, [pc.id, rickard.id], USER);
    const own = await engine.userWriteTimeline({ worldId: world.id, campaignId: c.id, title: "Asha's secret", visibility: "secret" });
    await storage.addTimelineEntryKnowers(own.ok ? own.value.id : "", [pc.id], USER);

    const files = await exportCampaign(storage, c.id);
    const worldFile = [...files.keys()].find((p) => p.endsWith("/timeline-entries.md") && p.startsWith("worlds/"))!;
    expect(files.get(worldFile)).toContain("## The Compact  <!-- {when: Year 1, position: 1} -->");
    expect(files.get(worldFile)).toContain("\\## not a heading");
    expect(files.get(worldFile)).not.toContain("Gone");
    expect(files.get("campaigns/run/timeline-entries.md")).toContain("Asha's grandmother sails");
    expect(files.get("campaigns/run/timeline-entries.md")).toMatch(/^---\nworld_knows:/);
    expect(files.get("campaigns/run/timeline-entries.md")).toContain("knows: [asha]");
    expect(files.get(worldFile)).not.toContain("knows");

    const imported = await importCampaign(storage, files, { ownerId: user.id, meta: USER });
    const titles = async (worldId: string, campaignId: string) =>
      (await storage.listTimelineEntries(worldId, { campaignId })).map((t) => [t.when, t.title, t.visibility, t.source, t.entityIds.length, t.bodyMd]);
    expect(await titles(imported.world.id, imported.campaign.id)).toEqual(await titles(world.id, c.id));
    expect(await exportCampaign(storage, imported.campaign.id)).toEqual(files);
    const newSecret = (await storage.listTimelineEntries(imported.world.id)).find((t) => t.visibility === "secret")!;
    expect((await storage.listKnowers("timeline_entry", newSecret.id)).length).toBe(2);

    const badKnower = new Map(files);
    badKnower.set("campaigns/run/timeline-entries.md", files.get("campaigns/run/timeline-entries.md")!.replace("knows: [asha]", "knows: [nobody]"));
    await expect(importCampaign(storage, badKnower, { ownerId: user.id, meta: USER })).rejects.toThrow(/knower "nobody"/);

    const broken = new Map(files);
    broken.set(worldFile, files.get(worldFile)!.replace("pages: [rickard-snow]", "pages: [nobody]"));
    const before = (await storage.listWorlds()).length;
    await expect(importCampaign(storage, broken, { ownerId: user.id, meta: USER })).rejects.toThrow(/names page "nobody"/);
    expect((await storage.listWorlds()).length).toBe(before);
  });
});
