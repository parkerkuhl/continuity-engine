// Rulings and repeat slips (Parker asked for all five fixes, 2026-12-10; SPEC "Rulings", "Prose check", "Repeat
// slips"): rulings carry a short rule and can be replaced or retired, canon rulings attach to pages, the prose check
// counts patterns and hits per rule, and rules that keep slipping come back first in Before you write.
import { describe, expect, it } from "vitest";
import { RulesEngine, exportCampaign, findPatterns, importCampaign, isAvoidPhrase, measureProse, rulingText, shortId } from "../src";
import { USER, setup } from "./helpers";

const SAMPLE = "Ash settled on the sill and nobody swept it away before dawn.";
/** A scene of about 120 words that ends on a short tidy line and uses a "the way you'd" rider. */
const TIDY = [
  "Varro nods slowly, the way you'd nod at a quota sheet. He wipes his hands on his apron and steps back from the counter, eyes on the door.",
  "Outside the drills keep on, a long grinding note under the floor. Somebody shouts for the lift. Nobody answers him and the shouting stops after a while.",
  "Marro counts the coins twice, then a third time, because the second count came out wrong and his hands are shaking from the shift and the cold in the tunnels.",
  "\"You'll need more than that,\" Varro says, and turns back to his ovens without another word to anyone in the shop.",
  "The door shuts behind him.",
].join("\n\n");

async function game() {
  const base = await setup();
  const campaign = await base.storage.createCampaign({ worldId: base.world.id, ownerId: base.user.id, name: "Run 1", approvalMode: "autopilot" }, USER);
  const engine = new RulesEngine(base.storage);
  const opened = await engine.openCampaign(campaign.id);
  if (!opened.ok) throw new Error(opened.refusal.message);
  const sessionId = opened.value.session.id;
  await engine.createEntity({ worldId: base.world.id, type: "character", name: "Marro", source: "ruling", summary: "The PC." });
  await engine.createEntity({ worldId: base.world.id, type: "character", name: "Roque", source: "canon", summary: "A poet." });
  await engine.createEntity({ worldId: base.world.id, type: "character", name: "Varro", source: "invention", summary: "A baker." });
  await engine.updateCampaign({ sessionId, pcSheet: { name: "Marro" } });
  await engine.setVoiceAnchor({ campaignId: campaign.id, sample: SAMPLE, profile: "Clipped.", interiorLevel: "deep", avoidList: ["Neat closing stings or one-line flourishes", "iron will"] });
  const rule = async (text: string, rest: Partial<Parameters<RulesEngine["recordRuling"]>[0]> = {}) => {
    const r = await engine.recordRuling({ sessionId, text, ...rest });
    if (!r.ok) throw new Error(r.refusal.message);
    return r.value;
  };
  const log = async (prose?: string, slips?: string[]) => {
    const r = await engine.logScene({ sessionId, summary: "A scene.", present: ["Marro"], updates: [], ...(prose !== undefined && { prose }), ...(slips && { slips }) });
    if (!r.ok) throw new Error(r.refusal.message);
    return r.value;
  };
  const context = async (present: string[]) => {
    const r = await engine.getContext({ sessionId, present });
    if (!r.ok) throw new Error(r.refusal.message);
    return r.value;
  };
  return { ...base, campaign, engine, sessionId, rule, log, context };
}

describe("rule text", () => {
  it("shows rule, else the applied part of the user's words, else the words", () => {
    expect(rulingText({ rule: "End on an action.", text: "fewer endings like that" })).toBe("End on an action.");
    expect(rulingText({ rule: null, text: 'This sentence reads as too AI [Applied as: cut "the way you\'d" similes; state the action and stop.]' })).toBe('cut "the way you\'d" similes; state the action and stop.');
    expect(rulingText({ rule: null, text: "good [Approved voice-check correction: cut decorative metaphors, keep world-born ones]" })).toBe("cut decorative metaphors, keep world-born ones");
    expect(rulingText({ rule: null, text: "1. Yes [Cover: House Corvinus] 2. a lock of hair" })).toBe("1. Yes [Cover: House Corvinus] 2. a lock of hair");
  });

  it("tells avoid-list phrases from habit descriptions", () => {
    expect(isAvoidPhrase("the weight of")).toBe(true);
    expect(isAvoidPhrase("Iron will")).toBe(true);
    expect(isAvoidPhrase("'a beat of silence'")).toBe(true);
    expect(isAvoidPhrase("Triplet lists")).toBe(false);
    expect(isAvoidPhrase("'Not X but Y' constructions")).toBe(false);
    expect(isAvoidPhrase("Explanatory trailing clauses / staccato explanation")).toBe(false);
  });
});

describe("replacing and retiring rulings", () => {
  it("replaces retires the old rule; voice rules show only active ones, with short ids", async () => {
    const g = await game();
    const a = await g.rule("No tidy endings please", { kind: "voice", rule: "Scenes end on an action, not a tidy image." });
    const b = await g.rule("Again, the endings", { kind: "voice", rule: "End scenes on an action or an interruption, never a short tidy line.", replaces: [shortId(a.ruling.id)] });
    expect(b.retired.map((r) => r.id)).toEqual([a.ruling.id]);
    expect((await g.storage.getRuling(a.ruling.id))).toMatchObject({ status: "retired", replacedById: b.ruling.id });
    const voice = (await g.context(["Marro"])).beforeYouWrite.voice!;
    expect(voice.voiceRulings).toEqual([{ ref: shortId(b.ruling.id), text: "End scenes on an action or an interruption, never a short tidy line." }]);
    // The anchor still keeps every voice ruling's words, as before.
    expect((await g.storage.getVoiceAnchor(g.campaign.id))!.voiceRulings).toEqual(["No tidy endings please", "Again, the endings"]);
  });

  it("lists active rules that look alike, and edit_ruling merges, retires and brings back", async () => {
    const g = await game();
    const a = await g.rule("x", { kind: "voice", rule: "NPCs speak plainly: no epigrams, no quip lines that restate what they just said." });
    const b = await g.rule("y", { kind: "voice", rule: "No quip lines from NPCs that restate what they said; no epigrams." });
    expect(b.similar.map((r) => r.id)).toEqual([a.ruling.id]);
    const merged = await g.engine.editRuling({ sessionId: g.sessionId, ruling: shortId(b.ruling.id), rule: "NPCs say the plain thing and stop: no epigrams, no tag-on quips.", replaces: [shortId(a.ruling.id)] });
    expect(merged.ok && merged.value.retired.map((r) => r.id)).toEqual([a.ruling.id]);
    const retired = await g.engine.editRuling({ sessionId: g.sessionId, ruling: shortId(b.ruling.id), retire: true });
    expect(retired.ok && retired.value.ruling.status).toBe("retired");
    expect((await g.context(["Marro"])).beforeYouWrite.voice!.voiceRulings).toEqual([]);
    const back = await g.engine.editRuling({ sessionId: g.sessionId, ruling: shortId(b.ruling.id), retire: false });
    expect(back.ok && back.value.ruling.status).toBe("active");
    expect(await g.engine.editRuling({ sessionId: g.sessionId, ruling: "zz", retire: true })).toMatchObject({ ok: false, refusal: { rule: "not_found" } });
  });

  it("the user can reword, retire and restore a ruling from the web app; each change writes one versions row", async () => {
    const g = await game();
    const { ruling } = await g.rule("I rolled a 9 [Standing dice rule: Parker reports the raw 2d6 result; the GM adds modifiers.]", { kind: "play" });
    const before = (await g.storage.listVersions({ objectId: ruling.id })).length;
    const edited = await g.engine.userEditRuling({ campaignId: g.campaign.id, rulingId: ruling.id, rule: "Parker reports raw 2d6; you add the modifiers." });
    expect(edited.ok && rulingText(edited.value)).toBe("Parker reports raw 2d6; you add the modifiers.");
    const gone = await g.engine.userEditRuling({ campaignId: g.campaign.id, rulingId: ruling.id, retire: true });
    expect(gone.ok && gone.value.status).toBe("retired");
    const versions = await g.storage.listVersions({ objectId: ruling.id });
    expect(versions.length).toBe(before + 2);
    const undo = await g.engine.restoreVersion(versions.find((v) => v.reason === "ruling retired")!.id, "retcon", "before");
    expect(undo.ok).toBe(true);
    expect((await g.storage.getRuling(ruling.id))!.status).toBe("active");
  });
});

describe("canon rulings on pages", () => {
  it("a ruling about a page shows with it (in facts to honor) and only when that page is in the scene; voice rules leave the general list", async () => {
    const g = await game();
    await g.rule("Change the pickup [Applied as: retcon. Roque is not on Marro's ship.]", { about: ["Roque"] });
    await g.rule("Nothing carries over, but the books are canon");
    await g.rule("I rolled a 9", { kind: "play", rule: "Parker reports raw 2d6." });
    await g.rule("less weather", { kind: "voice", rule: "Less weather." });
    const without = await g.context(["Marro"]);
    expect(without.beforeYouWrite.canon).toEqual([]);
    expect(without.rulings.map((r) => r.kind)).toEqual(["play", "canon"]);
    const withRoque = await g.context(["Marro", "Roque"]);
    expect(withRoque.beforeYouWrite.canon).toMatchObject([{ entity: [{ name: "Roque" }], rule: { text: "retcon. Roque is not on Marro's ship." } }]);
    expect(withRoque.rulings.map((r) => rulingText(r))).toEqual(["Parker reports raw 2d6.", "Nothing carries over, but the books are canon"]);
  });
});

describe("prose patterns", () => {
  it("finds tacked-on riders, not-X-but-Y, lists of three, opening runs and the ending", () => {
    const p = findPatterns(TIDY);
    expect(p.simile_rider).toBe(1);
    expect(p.tidy_ending).toBe(1);
    expect(findPatterns("It wasn't fear. It was hunger.").not_x_but_y).toBe(1);
    expect(findPatterns("He wanted bread, salt, and water.").list_of_three).toBe(1);
    expect(findPatterns("the riders or the machines or his mother").list_of_three).toBe(1);
    expect(findPatterns("He could go or stay.").list_of_three).toBeUndefined();
    expect(findPatterns("She ran.\n\nShe fell.\n\nShe rose.").same_openings).toBe(1);
    const question = TIDY.replace("The door shuts behind him.", '"You coming back tomorrow?"');
    expect(findPatterns(question)).toMatchObject({ question_ending: 1 });
    expect(findPatterns(question).tidy_ending).toBeUndefined();
  });

  it("counts hits per rule from its watch phrases and the patterns its wording implies", () => {
    const v = measureProse(TIDY + "\n\nBread on the counter. More bread.", {
      tells: [],
      avoid: [],
      examples: [SAMPLE],
      targets: [
        { key: "r1", text: "Cut 'the way you'd' similes.", watch: [], patterns: ["simile_rider"] },
        { key: "r2", text: "Use bread rarely.", watch: ["bread"], patterns: [] },
      ],
    });
    expect(v.rules).toEqual({ r1: 1, r2: 2 });
  });
});

describe("log_scene: rule hits, slips and Keep slipping", () => {
  it("reports what the prose check flagged against each rule and avoid-list habit, and warns on short prose", async () => {
    const g = await game();
    const { ruling } = await g.rule("This sentence reads as too AI [Applied as: cut \"the way you'd\" similes and other tacked-on comparisons.]", { kind: "voice" });
    const r = await g.log(TIDY);
    expect(r.ruleHits).toEqual(
      expect.arrayContaining([
        { ref: shortId(ruling.id), text: expect.stringContaining("the way you'd"), hits: 1 },
        { ref: null, text: "Neat closing stings or one-line flourishes", hits: 1 },
      ]),
    );
    expect(r.voiceRules.map((x) => x.ref)).toEqual([shortId(ruling.id)]);
    expect(r.proseNote).toBeNull();
    expect((await g.log("He waits.")).proseNote).toContain("only 2 words");
    expect((await g.log()).proseNote).toContain("No prose was passed");
  });

  it("a rule slipping in two recent scenes comes back first; three clean scenes drop it; unknown slips are reported", async () => {
    const g = await game();
    const { ruling } = await g.rule("one joke at a time", { kind: "voice", rule: "One joke at a time, usually the PC's." });
    const ref = shortId(ruling.id);
    const clean = "Marro walks the long tunnel home. The lamps hum. He counts his steps and thinks about the lift, the guards and his mother at the table, waiting up for him again.";
    const first = await g.log(clean, [ref, "nope1234"]);
    expect(first.unknownSlips).toEqual(["nope1234"]);
    expect(first.slipping).toEqual([]);
    const second = await g.log(clean, [ref]);
    expect(second.slipping).toMatchObject([{ ref, text: "One joke at a time, usually the PC's.", scenes: ["ch-01-s1", "ch-01-s2"] }]);
    expect((await g.context(["Marro"])).beforeYouWrite.slipping.map((x) => x.ref)).toEqual([ref]);
    await g.log(clean);
    await g.log(clean);
    expect((await g.log(clean)).slipping).toEqual([]);
  });

  it("slips without prose still count", async () => {
    const g = await game();
    const { ruling } = await g.rule("x", { kind: "voice", rule: "No British idiom." });
    await g.log(undefined, [shortId(ruling.id)]);
    const r = await g.log(undefined, [shortId(ruling.id)]);
    expect(r.slipping.map((x) => x.ref)).toEqual([shortId(ruling.id)]);
    expect(r.voiceStats!.words).toBe(0);
  });
});

describe("export", () => {
  it("rulings keep kind, rule, status, pages, watch, patterns and replaced_by through export and import", async () => {
    const g = await game();
    const a = await g.rule("old", { kind: "voice", rule: "Old rule." });
    await g.rule("new", { kind: "voice", rule: "New rule.", replaces: [shortId(a.ruling.id)], watch: ["bread"], patterns: ["tidy_ending"] });
    await g.rule("Roque isn't aboard", { about: ["Roque"] });
    const files = await exportCampaign(g.storage, g.campaign.id);
    const md = files.get([...files.keys()].find((k) => k.endsWith("rulings.md"))!)!;
    expect(md).toContain("status: retired");
    expect(md).toContain("replaced_by: 2");
    expect(md).toContain("about: [roque]");
    const imported = await importCampaign(g.storage, files, { ownerId: g.user.id, meta: USER });
    const rulings = (await g.storage.listRulings(imported.world.id, imported.campaign.id)).filter((r) => r.campaignId === imported.campaign.id);
    expect(rulings.map((r) => [r.kind, r.status, r.rule])).toEqual([
      ["voice", "retired", "Old rule."],
      ["voice", "active", "New rule."],
      ["canon", "active", null],
    ]);
    expect(rulings[0]!.replacedById).toBe(rulings[1]!.id);
    expect(rulings[1]).toMatchObject({ watch: ["bread"], patterns: ["tidy_ending"] });
    expect(await exportCampaign(g.storage, imported.campaign.id)).toEqual(files);
  });
});
