// Coherence phase 1 (Parker asked for all seven coherence ideas, 2026-11-29): get_context says where the story left
// off, which threads are in play and when each character was last with the PC; continuity checks against quick
// facts; and who_knows.
import { describe, expect, it } from "vitest";
import { RulesEngine } from "../src";
import { USER, seed, setup } from "./helpers";

async function game() {
  const base = await setup();
  const pages = await seed(base.storage, base.world.id);
  const campaign = await base.storage.createCampaign({ worldId: base.world.id, ownerId: base.user.id, name: "Run 1", approvalMode: "autopilot" }, USER);
  const engine = new RulesEngine(base.storage);
  const opened = await engine.openCampaign(campaign.id);
  if (!opened.ok) throw new Error(opened.refusal.message);
  const sessionId = opened.value.session.id;
  await engine.createEntity({ worldId: base.world.id, campaignId: campaign.id, type: "character", name: "Marro", source: "ruling", summary: "The PC." });
  await engine.createEntity({ worldId: base.world.id, type: "character", name: "Hesse", source: "invention", summary: "Marro's sister." });
  await engine.createEntity({ worldId: base.world.id, type: "item", name: "Iron Signet", source: "invention", summary: "A ring." });
  await engine.updateCampaign({ sessionId, pcSheet: { name: "Marro" }, asOf: "Third day after the siege" });
  const ctx = async (present: string[], place?: string, threads?: string[]) => {
    const r = await engine.getContext({ sessionId, present, ...(place && { place }), ...(threads && { threads }) });
    if (!r.ok) throw new Error(r.refusal.message);
    return r.value;
  };
  const log = async (summary: string, present: string[], place: string | undefined, rest: Partial<Parameters<RulesEngine["logScene"]>[0]> = {}) => {
    const r = await engine.logScene({ sessionId, summary, present, ...(place && { place }), updates: [], ...rest });
    if (!r.ok) throw new Error(r.refusal.message);
    return r.value;
  };
  return { ...base, ...pages, campaign, engine, sessionId, ctx, log };
}

describe("get_context: where we left off", () => {
  it("returns the story moment and the last two logged scenes, newest first, without the scene being opened", async () => {
    const g = await game();
    await g.ctx(["Marro"], "Volantis");
    await g.log("Marro reaches the city.", ["Marro"], "Volantis");
    await g.ctx(["Marro", "Hesse"]);
    await g.log("Hesse tells Marro about the debt.", ["Marro", "Hesse"], undefined);
    await g.ctx(["Marro"]);
    await g.log("Marro sleeps.", ["Marro"], "Volantis");

    const c = await g.ctx(["Marro", "Hesse", "Rickard Snow"], "Volantis");
    expect(c.recap.asOf).toBe("Third day after the siege");
    expect(c.recap.recent.map((r) => [r.scene.number, r.scene.summaryMd, r.place?.name ?? null])).toEqual([
      [3, "Marro sleeps.", "Volantis"],
      [2, "Hesse tells Marro about the debt.", null],
    ]);
    expect(c.recap.recent.some((r) => r.scene.id === c.scene.id)).toBe(false);
  });

  it("says when each character was last in a scene with the PC, and the place's last scene", async () => {
    const g = await game();
    await g.ctx(["Marro", "Hesse"], "Volantis");
    await g.log("They meet at the gate.", ["Marro", "Hesse"], "Volantis");
    await g.ctx(["Hesse"]);
    await g.log("Hesse alone, without the PC.", ["Hesse"], undefined);

    const c = await g.ctx(["Marro", "Hesse", "Rickard Snow"], "Volantis");
    const by = (slug: string) => {
      const e = c.entities.find((x) => x.entity.slug === slug)!;
      return c.lastWithPc[e.entity.id];
    };
    expect(by("hesse")?.scene.number).toBe(1); // scene 2 had no PC
    expect(by("rickard-snow")).toBeNull();
    expect(by("volantis")?.scene.summaryMd).toBe("They meet at the gate.");
    const marro = c.entities.find((x) => x.entity.slug === "marro")!;
    expect(marro.entity.id in c.lastWithPc).toBe(false);
  });
});

describe("get_context: threads in play", () => {
  it("returns threads asked for by title or a few words of it, plus open threads tagged with anyone in the scene", async () => {
    const g = await game();
    await g.ctx(["Marro"]);
    await g.log("Threads open.", ["Marro"], undefined, {
      threadChanges: [
        { title: "Rickard's debt to the Iron Bank", tags: ["rickard-snow"] },
        { title: "Who burned the granary", tags: ["volantis"] },
        { title: "The letter from home" },
        { title: "Closed thread", tags: ["hesse"] },
      ],
    });
    await g.ctx(["Marro"]);
    await g.log("One closes.", ["Marro"], undefined, { threadChanges: [{ thread: "Closed thread", state: "resolved" }] });
    const c = await g.ctx(["Marro", "Hesse", "Rickard Snow"], undefined, ["letter from home", "no such thread"]);
    expect(c.threads.map((t) => [t.thread.title, t.why])).toEqual([
      ["The letter from home", "asked for"],
      ["Rickard's debt to the Iron Bank", "tagged Rickard Snow"],
    ]);
    expect(c.warnings.join(" ")).toMatch(/No open thread "no such thread". Open threads: .*"Who burned the granary"/);
  });

  it("a few words that fit two threads find neither", async () => {
    const g = await game();
    await g.ctx(["Marro"]);
    await g.log("x", ["Marro"], undefined, { threadChanges: [{ title: "The debt in Volantis" }, { title: "The debt in Braavos" }] });
    const c = await g.ctx(["Marro"], undefined, ["the debt"]);
    expect(c.threads).toEqual([]);
    expect(c.warnings.some((w) => w.includes('No open thread "the debt"'))).toBe(true);
  });
});

describe("Continuity checks", () => {
  it("get_context warns when a dead or missing character is present, and when an item's holder isn't there", async () => {
    const g = await game();
    await g.engine.editEntity({ worldId: g.world.id, entity: "hesse", facts: { status: "dead" } });
    await g.engine.editEntity({ worldId: g.world.id, entity: "iron-signet", facts: { holder: "Rickard Snow" } });
    const c = await g.ctx(["Marro", "Hesse", "Iron Signet"]);
    expect(c.checks.map((x) => [x.kind, x.entity.slug, x.secret])).toEqual([
      ["absent_status", "hesse", false],
      ["item_holder", "iron-signet", false],
    ]);
    expect(c.checks[0]!.text).toMatch(/Hesse is marked dead/);
    expect(c.checks[1]!.text).toMatch(/held by Rickard Snow/);
    // The holder in the scene: no warning.
    const c2 = await g.ctx(["Marro", "Rickard Snow", "Iron Signet"]);
    expect(c2.checks).toEqual([]);
  });

  it("a check built from a secret fact the PC doesn't know is marked secret", async () => {
    const g = await game();
    await g.ctx(["Marro", "Hesse"]);
    await g.engine.editEntity({ sessionId: g.sessionId, entity: "hesse", facts: { status: "missing" }, knows: ["Rickard Snow"] });
    const c = await g.ctx(["Marro", "Hesse"]);
    expect(c.checks.map((x) => [x.kind, x.secret])).toEqual([["absent_status", true]]);
  });

  it("log_scene warns on a death whose status fact isn't dead, a second death, an item hand-over and a faction shift left out of the facts", async () => {
    const g = await game();
    await g.engine.editEntity({ worldId: g.world.id, entity: "iron-signet", facts: { holder: "Rickard Snow" } });
    await g.engine.editEntity({ worldId: g.world.id, entity: "hesse", facts: { faction: "Golden Company" } });
    await g.engine.createEntity({ worldId: g.world.id, type: "faction", name: "Iron Bank", source: "invention", summary: "Bankers." });
    await g.ctx(["Marro", "Hesse", "Rickard Snow", "Iron Signet", "Iron Bank"]);
    const r = await g.log("Rickard dies; the ring passes to Marro; Hesse joins the bank.", ["Marro", "Hesse", "Rickard Snow"], undefined, {
      updates: [
        { entities: ["rickard-snow"], type: "death", severity: "major", body: "Rickard dies at the ford.", knows: ["Marro"] },
        { entities: ["iron-signet", "marro"], type: "item", severity: "minor", body: "Marro takes the signet.", knows: ["Marro"] },
        { entities: ["hesse", "iron-bank"], type: "faction-shift", severity: "major", body: "Hesse joins the Iron Bank.", knows: ["Marro", "Hesse"] },
      ],
    });
    expect(r.checks.map((x) => [x.kind, x.entity.slug])).toEqual([
      ["fact_not_updated", "rickard-snow"],
      ["fact_not_updated", "iron-signet"],
      ["fact_not_updated", "hesse"],
    ]);
    expect(r.checks[0]!.text).toMatch(/status quick fact isn't dead/);
    expect(r.checks[1]!.text).toMatch(/holder quick fact is still Rickard Snow/);
    expect(r.checks[2]!.text).toMatch(/faction quick fact is still Golden Company/);

    // With the facts set, a later scene logging Rickard's death again is flagged, and so is his presence.
    await g.engine.editEntity({ sessionId: g.sessionId, entity: "rickard-snow", facts: { status: "dead" } });
    await g.ctx(["Marro", "Rickard Snow"]);
    const again = await g.log("Rickard dies again.", ["Marro", "Rickard Snow"], undefined, {
      updates: [{ entities: ["rickard-snow"], type: "death", severity: "major", body: "Rickard dies.", knows: ["Marro"] }],
    });
    expect(again.checks.map((x) => x.kind)).toEqual(["absent_status", "already_dead"]);
    expect(again.checks[1]!.text).toMatch(/already logged in #1/);
  });

  it("a death that also tags the killer never says the killer should be marked dead", async () => {
    const g = await game();
    const kill = (victim: string) => ({
      updates: [{ entities: [victim, "marro"], type: "death" as const, severity: "major" as const, body: `Marro kills ${victim}.`, knows: ["Marro"] }],
    });
    await g.ctx(["Marro", "Hesse", "Rickard Snow"]);
    const first = await g.log("Marro kills Rickard.", ["Marro", "Rickard Snow"], undefined, kill("rickard-snow"));
    // Nobody is marked dead yet: one check, on the other character, that asks for the one who died.
    expect(first.checks.map((x) => [x.kind, x.entity.slug])).toEqual([["fact_not_updated", "rickard-snow"]]);
    expect(first.checks[0]!.text).toMatch(/on the one who died only/);

    // Once Rickard is marked dead, nothing is left to say about Marro.
    await g.engine.editEntity({ sessionId: g.sessionId, entity: "rickard-snow", facts: { status: "dead" } });
    expect((await g.engine.health(g.campaign)).checks.filter((x) => x.text.includes("logs a death"))).toEqual([]);

    // A second killing isn't a second death for Marro.
    await g.ctx(["Marro", "Hesse"]);
    const second = await g.log("Marro kills Hesse.", ["Marro", "Hesse"], undefined, kill("hesse"));
    expect(second.checks.map((x) => [x.kind, x.entity.slug])).toEqual([["fact_not_updated", "hesse"]]);

    // Logging Rickard's death again is still flagged, for Rickard only.
    await g.ctx(["Marro"]);
    const again = await g.log("Marro kills Rickard again.", ["Marro"], undefined, kill("rickard-snow"));
    expect(again.checks.map((x) => [x.kind, x.entity.slug])).toEqual([["already_dead", "rickard-snow"]]);

    // Marro's own death is his first.
    await g.ctx(["Marro"]);
    const own = await g.log("Marro dies.", ["Marro"], undefined, { updates: [{ entities: ["marro"], type: "death", severity: "major", body: "Marro dies.", knows: [] }] });
    expect(own.checks.map((x) => [x.kind, x.entity.slug])).toEqual([["fact_not_updated", "marro"]]);
  });

  it("checks never refuse: the updates are stored", async () => {
    const g = await game();
    await g.ctx(["Marro", "Rickard Snow"]);
    const r = await g.log("x", ["Marro"], undefined, { updates: [{ entities: ["rickard-snow"], type: "death", severity: "major", body: "Dead.", knows: [] }] });
    expect(r.results.every((x) => x.ok)).toBe(true);
    expect(r.checks).toHaveLength(1);
  });
});

describe("who_knows", () => {
  it("lists secret sections, secret facts and updates about a page with their knowers, and what one character knows", async () => {
    const g = await game();
    await g.ctx(["Marro", "Hesse", "Rickard Snow"]);
    await g.engine.editEntity({ sessionId: g.sessionId, entity: "rickard-snow", facts: { home: "Volantis" }, knows: ["Hesse"] });
    await g.log("Hesse learns Rickard's secret; Marro hears of his wound.", ["Marro", "Hesse", "Rickard Snow"], undefined, {
      updates: [
        { entities: ["rickard-snow"], type: "status-change", severity: "minor", body: "Rickard's wound has gone bad.", knows: ["Marro", "Hesse"] },
        { entities: ["rickard-snow"], type: "knowledge", severity: "major", body: "Rickard owes the Iron Bank.", knows: ["Hesse"] },
      ],
      secretsLearned: [{ entity: "rickard-snow", section: "hiding", by: ["Hesse"] }],
    });

    const r = await g.engine.whoKnows({ sessionId: g.sessionId, subject: "Snow", character: "Marro" });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.items.map((i) => [i.kind, i.known, i.pcKnows, i.knowers.map((k) => k.name)])).toEqual([
      ["section", false, false, ["Hesse"]],
      ["fact", false, false, ["Hesse"]],
      ["update", true, true, ["Hesse", "Marro"]],
      ["update", false, false, ["Hesse"]],
    ]);

    const narrow = await g.engine.whoKnows({ sessionId: g.sessionId, subject: "rickard-snow", about: "iron bank" });
    expect(narrow.ok && narrow.value.items.map((i) => [i.text, i.known])).toEqual([["Rickard owes the Iron Bank.", null]]);
  });

  it("marks the subject as read, so an update about it can be logged next", async () => {
    const g = await game();
    await g.ctx(["Marro"]);
    await g.engine.whoKnows({ sessionId: g.sessionId, subject: "Iron Signet" });
    const r = await g.log("x", ["Marro"], undefined, { updates: [{ entities: ["iron-signet"], type: "new-fact", severity: "minor", body: "It's cracked.", knows: ["Marro"] }] });
    expect(r.results[0]!.ok).toBe(true);
  });

  it("refuses an unknown page with the closest matches", async () => {
    const g = await game();
    const r = await g.engine.whoKnows({ sessionId: g.sessionId, subject: "Rikard Snw" });
    expect(!r.ok && r.refusal.rule).toBe("unknown_reference");
  });
});
