// write_scene: GLM writes a scene from the GM's brief. No test calls a real model.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { RulesEngine, SqliteStorage } from "@continuity/core";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { openRouterWriter, renderBrief, reportedSpeech, applyEdits, choppySlips, copiedNotes, sceneLength, sceneSlips, tooLong, tooShort, turnLength, voiceSlips, type SceneBrief, type SceneWriter, type WrittenScene } from "../src/scene-writer";
import { createServer } from "../src/server";

const BRIEF: SceneBrief = {
  person: "second", tense: "present", viewpoint: "Marro", player: { character: "Marro", input: "I ask Ana for the key.", control: "strict" },
  place: "Gatehouse", time: "Dusk", present: ["Marro", "Ana"], beats: ["Ana refuses."], end_on: "Ana waits.",
  facts: [{ text: "Ana is a guard.", private: false }, { text: "Marro stole the seal.", private: true }],
  invention: "incidental", unexplained: [], already_happened: [], settled: ["key on Ana's belt"], used: ["boots scrape"], fixes: [], target_words: 100,
  voice: { description: "Clipped.", avoid: [] },
};
const PLAN = JSON.stringify({ beats: ["Ana turns the key over."], input: null });
/** What the cutting editor answers: lines that explain, lines that repeat. */
const cuts = (explains: string[], repeats: string[] = []) => JSON.stringify({ explains: explains.map((quote) => ({ quote, fix: "" })), repeats: repeats.map((quote) => ({ quote, fix: "" })) });
const look = (problems: string[] = [], settled: string[] = [], used: string[] = []) => JSON.stringify({ problems, settled, used });
const edits = (...e: [number, string, string][]) => JSON.stringify({ edits: e.map(([n, find, replace]) => ({ problems: [n], find, replace })) });
const scene = (first: string) => `${first} ${"word ".repeat(99).trim()}`;

/** A stand-in for OpenRouter that answers in order; the voice editor, asked at the same time as the other one, answers from `voice`. A number is an HTTP status; each answer takes `seconds`. */
function fake(answers: (string | number)[], seconds = 1, voice: (string | number)[] = [], hunt: (string | number)[] = [], hear: (string | number)[] = [], narrate: (string | number)[] = []) {
  const sent: { messages: { role: string; content: string }[] }[] = [];
  const voiced: typeof sent = [];
  const hunted: typeof sent = [];
  const heard: typeof sent = [];
  const narrated: typeof sent = [];
  let clock = 0;
  const fetch = (async (_url: string, init: RequestInit) => {
    const body = JSON.parse(init.body as string);
    let a: string | number | undefined;
    if (body.messages[0].content.startsWith("You are the line editor")) {
      voiced.push(body);
      a = voice[voiced.length - 1] ?? JSON.stringify({ problems: [] });
    } else if (body.messages[0].content.startsWith("You are the cutting editor")) {
      hunted.push(body);
      a = hunt[hunted.length - 1] ?? cuts([]);
    } else if (body.messages[0].content.startsWith("You are the dialogue editor")) {
      heard.push(body);
      a = hear[heard.length - 1] ?? JSON.stringify({ people: [] });
    } else if (body.messages[0].content.startsWith("You are the narration editor")) {
      narrated.push(body);
      a = narrate[narrated.length - 1] ?? JSON.stringify({});
    } else {
      sent.push(body);
      clock += seconds * 1000;
      a = answers[sent.length - 1];
    }
    if (a === undefined) throw new Error("no more answers");
    if (typeof a === "number") return new Response("{}", { status: a });
    return new Response(JSON.stringify({ choices: [{ finish_reason: "stop", message: { content: a } }], usage: { cost: 0.01 } }));
  }) as unknown as typeof globalThis.fetch;
  return { sent, voiced, hunted, heard, narrated, write: openRouterWriter("k", { fetch, now: () => clock }) };
}
const user = (m: { messages: { content: string }[] }) => m.messages[1]!.content;

describe("the writer", () => {
  it("plans, writes from the plan, and checks against the GM's own brief", async () => {
    const f = fake([PLAN, scene("One."), look([], ["key in her hand"], ["key turning"])]);
    const w = await f.write(BRIEF);
    expect(w).toMatchObject({ problems: [], settled: ["key in her hand"], used: ["key turning"], planned: true, corrected: false });
    expect(w.scene).toMatch(/^One\./);
    expect(w.cost).toBeCloseTo(0.07);
    expect(w.voiceChecked).toBe(true);
    expect(user(f.sent[1]!)).toContain("Ana turns the key over.");
    expect(user(f.sent[1]!)).not.toContain("Ana refuses.");
    expect(user(f.sent[2]!)).toContain("Ana refuses.");
    for (const m of f.sent) for (const t of ["key on Ana's belt", "boots scrape"]) expect(user(m)).toContain(t);
  });

  it("keeps a private fact marked private after planning", async () => {
    const f = fake([PLAN, scene("One."), look()]);
    await f.write(BRIEF);
    expect(user(f.sent[1]!)).toContain("Marro stole the seal. [PRIVATE");
  });

  it("fixes problems with small edits, and reports the ones no edit reached", async () => {
    const f = fake([PLAN, scene("The wrong one waits."), look(["wrong name", "too vague"], [], ["old"]), edits([1, "The wrong one", "Ana"], [2, "not in the scene", "x"])]);
    const w = await f.write(BRIEF);
    expect(user(f.sent[3]!)).toContain("1. wrong name\n2. too vague");
    expect(w).toMatchObject({ problems: ["too vague"], used: ["old"], corrected: true });
    expect(w.scene).toMatch(/^Ana waits\./);
    // Two voice readers at once, then one more after the edits.
    expect(f.voiced).toHaveLength(3);
  });

  it("keeps the scene when the edits fail or cut most of it", async () => {
    const first = scene("First.");
    for (const bad of [500, "no", edits([1, first.slice(0, -5), ""])]) {
      const w = await fake([PLAN, first, look(["x"]), bad]).write(BRIEF);
      expect(w.scene).toMatch(/^First\./);
      expect(w).toMatchObject({ problems: ["x"], corrected: false });
    }
  });

  it("still writes when planning fails twice, and says when the check failed", async () => {
    const w = await fake(["no", "{}", scene("One."), "no", "no"]).write(BRIEF);
    expect(w).toMatchObject({ planned: false, problems: null });
  });

  it("starts no correction when it would pass Claude's time limit", async () => {
    const f = fake([PLAN, scene("Slow."), look(["x"])], 63);
    const w = await f.write(BRIEF);
    expect(f.sent).toHaveLength(3);
    expect(w).toMatchObject({ problems: ["x"], corrected: false });
  });

  it("sends slips found by code back for correction, even when the editor sees nothing", async () => {
    const f = fake([PLAN, scene("She came down from Oldbrook today."), look(), edits([1, " from Oldbrook", ""])]);
    const w = await f.write(BRIEF);
    expect(user(f.sent[3]!)).toContain('"Oldbrook" is a made-up name');
    expect(w).toMatchObject({ problems: [], corrected: true });
  });

  it("has a short scene written again, but doesn't trouble the GM with one that stays short", async () => {
    const f = fake([PLAN, "word ".repeat(60), look(), "word ".repeat(70), look()]);
    const w = await f.write(BRIEF);
    expect(f.sent[3]!.messages.at(-1)!.content).toContain("60 words");
    expect(w).toMatchObject({ problems: [], corrected: true });
  });

  it("keeps the first scene when a rewrite breaks more than it fixes", async () => {
    const w = await fake([PLAN, `First. ${"word ".repeat(60)}`, look(["x"]), scene("Second."), look(["y", "z"]), 500]).write(BRIEF);
    expect(w.scene).toMatch(/^First\./);
    expect(w).toMatchObject({ problems: ["x"], corrected: false });
  });

  it("sends broken voice rules back too, and says when they couldn't be checked", async () => {
    const f = fake([PLAN, scene("She chews."), look(), edits([1, "She chews. ", ""])], 1, [JSON.stringify({ problems: ["chews twice"] })]);
    expect(await f.write({ ...BRIEF, voice: { ...BRIEF.voice, rules: ["No gesture twice."] } })).toMatchObject({ problems: [], corrected: true });
    expect(user(f.sent[3]!)).toContain("chews twice");
    expect(user(f.voiced[0]!)).toContain("1. No gesture twice.");
    expect(await fake([PLAN, scene("One."), look()], 1, ["no", "no", "no", "no"]).write(BRIEF)).toMatchObject({ problems: [], voiceChecked: false });
  });

  it("has the line editor answer for every rule, and reads the scene again after the edits", async () => {
    const first = JSON.stringify({ rules: [{ rule: 1, breaks: [{ quote: "She sits.", fix: "She drops like a sack." }] }, { rule: 2, breaks: [] }] });
    const second = JSON.stringify({ rules: [{ rule: 1, breaks: [] }, { rule: 2, breaks: [{ quote: "She drops.", fix: "She drops, swearing." }] }] });
    const f = fake([PLAN, scene("She sits."), look([], ["standing"], ["a sit"]), edits([1, "She sits.", "She drops."]), look([], ["sitting"], ["a drop"]), edits([1, "She drops.", "She drops, swearing."])], 1, [first, first, second]);
    const w = await f.write({ ...BRIEF, voice: { ...BRIEF.voice, rules: ["Plain.", "Her temper shows."], avoid: ["Neat closing stings"] } });
    expect(user(f.voiced[0]!)).toContain("# Checklist\n\n1. Plain.\n2. Her temper shows.\n3. Neat closing stings");
    expect(user(f.sent[3]!)).toContain('"She sits." should read "She drops like a sack.". Rule: Plain.');
    expect(user(f.sent[5]!)).toContain("Rule: Her temper shows.");
    // What the first reading listed may be gone from the scene.
    expect(w).toMatchObject({ settled: ["sitting"], used: ["a drop"] });
    expect(w.scene).toMatch(/^She drops, swearing\./);
    // It never answered for number 3.
    expect(w).toMatchObject({ problems: [], voiceChecked: false });
  });

  it("shows GLM the lines the user had corrected, without excusing them", async () => {
    const b: SceneBrief = { ...BRIEF, fixes: [{ before: "I'd got ready to yank.", after: "I was braced to yank." }, { before: "He keeps going.", after: "" }], voice: { ...BRIEF.voice, rules: ["Red slang, never British idiom."] } };
    expect(renderBrief(b)).toContain('"I\'d got ready to yank." became "I was braced to yank."');
    expect(renderBrief(b)).toContain('"He keeps going." became nothing: it was cut');
    expect(voiceSlips(b, "I'd got ready to yank. He looks round the yard.")).toEqual([expect.stringContaining('"I\'d got", "round the"')]);
    expect(voiceSlips({ ...b, voice: BRIEF.voice }, "I'd got ready to yank.")).toEqual([]);
  });

  it("lets the inner voice react under strict control when the voice sets one", () => {
    expect(renderBrief(BRIEF)).toContain("Add no action, thought or feeling");
    const deep = renderBrief({ ...BRIEF, voice: { ...BRIEF.voice, interior: "Deep" } });
    expect(deep).toContain("Inner voice: Deep.");
    expect(deep).toContain("Add no action, speech or decision");
    expect(deep).not.toContain("thought or feeling beyond");
  });

  it("asks for more words than the brief wants, and checks against what it wants", async () => {
    const f = fake([PLAN, scene("One."), look()]);
    await f.write(BRIEF);
    for (const i of [0, 1]) expect(user(f.sent[i]!)).toContain("About 130 words.");
    expect(user(f.sent[2]!)).toContain("About 100 words.");
  });

  it("writes with thinking off, and plans and checks with it on", async () => {
    const f = fake([PLAN, scene("One."), look()]);
    await f.write(BRIEF);
    expect(f.sent.map((m) => (m as unknown as { reasoning: unknown }).reasoning)).toEqual([{ effort: "low" }, { enabled: false }, { effort: "medium" }]);
  });

  it("says plainly that the balance is empty, without trying again", async () => {
    const f = fake([402]);
    await expect(f.write(BRIEF)).rejects.toThrow("out of credit");
    expect(f.sent).toHaveLength(1);
  });
});

describe("length", () => {
  it("reads a campaign's turn length", () => {
    const at = (s?: string) => { const t = turnLength(s); return t && [t.min, t.max, t.target]; };
    expect(at("long (300 to 600 words, aim near 600)")).toEqual([300, 600, 600]);
    expect(at("long (300–600 words; set pieces and chapter openings longer)")).toEqual([300, 600, 450]);
    expect(at("about 300 to 600 words")).toEqual([300, 600, 450]);
    expect(at("around 400 words")).toEqual([300, 500, 400]);
    expect(at("1,000-1,200 words")).toEqual([1000, 1200, 1100]);
    expect(at("standard")).toEqual([150, 300, 225]);
    expect(at("long")).toEqual([300, 600, 450]);
    expect(at("whatever fits")).toBeNull();
    expect(at(undefined)).toBeNull();
  });
  it("follows the campaign unless the call asks for another length", () => {
    expect(sceneLength(undefined, "300 to 600 words")).toEqual({ target_words: 450, words: { min: 300, max: 600 } });
    expect(sceneLength(500, "300 to 600 words")).toEqual({ target_words: 500, words: { min: 300, max: 600 } });
    expect(sceneLength(900, "300 to 600 words")).toEqual({ target_words: 900, words: { min: 675, max: 1125 } });
    expect(sceneLength(undefined, undefined).target_words).toBe(300);
  });
  it("adds to a scene the edits cut under its range, and says how long it came out", async () => {
    const f = fake([PLAN, `Bad words here. ${"word ".repeat(74).trim()}. Ana waits.`, look(["bad"]), edits([1, "Bad words here. ", ""]), edits([1, "Ana waits.", `Ana waits. ${"more ".repeat(12).trim()}.`])]);
    const w = await f.write({ ...BRIEF, words: { min: 78, max: 120 } });
    expect(user(f.sent[3]!)).toContain("The scene has 79 words and must keep at least 78.");
    expect(user(f.sent[4]!)).toContain("Add about 30 words.");
    expect(user(f.sent[1]!)).toContain("beats about 130 words");
    expect(user(f.sent[2]!)).not.toContain("numbered beats about");
    expect(w).toMatchObject({ words: { count: 88, min: 78, max: 120 }, problems: [], corrected: true });
  });
  it("keeps the shorter scene when the added words bring a new slip", async () => {
    const f = fake([PLAN, `Bad words here. ${"word ".repeat(74).trim()}. Ana waits.`, look(["bad"]), edits([1, "Bad words here. ", ""]), edits([1, "Ana waits.", "Ana waits in old Oldbrook now and more and more."])]);
    expect((await f.write({ ...BRIEF, words: { min: 78, max: 120 } })).words.count).toBe(76);
  });
  it("has a scene over the range cut back", async () => {
    expect(tooLong({ ...BRIEF, words: { min: 50, max: 100 } }, "word ".repeat(101))).toHaveLength(1);
    const f = fake([PLAN, `${"word ".repeat(99)}Extra words sit here.`, look(), edits([1, "Extra words sit here.", ""])]);
    expect(await f.write({ ...BRIEF, words: { min: 50, max: 100 } })).toMatchObject({ words: { count: 99 }, problems: [] });
  });
});

describe("edits", () => {
  it("applies only words that are there once, and tidies what a cut leaves", () => {
    const r = applyEdits('He chews.\n\nHe chews. "No," he says, flat.', [
      { problems: [1], find: "He chews.", replace: "" },
      { problems: [2], find: ", flat", replace: "" },
      { problems: [3], find: '\n\nHe chews. "No', replace: '\n\n$& "No' },
    ]);
    expect(r.scene).toBe('He chews.\n\n$& "No," he says.');
    expect([...r.applied]).toEqual([2, 3]);
    expect(applyEdits("He waits. Looking away.", [{ problems: [1], find: " away.", replace: "" }]).scene).toBe("He waits. Looking.");
  });
});

describe("slips found by code", () => {
  const long = "word ".repeat(100);
  const b: SceneBrief = { ...BRIEF, voice: { description: '- Ana: Sample: "Was three. Then I met a goat."', sample: "He waits until you have sat down to say so.", avoid: [] } };
  it("finds wording copied from a voice card or the sample, unless the brief gives it", () => {
    expect(sceneSlips(b, `"Was three. Then I met a goat." ${long}`)[0]).toContain("copied");
    expect(sceneSlips(b, `Ana waits until you have sat down. ${long}`)[0]).toContain("copied");
    expect(sceneSlips({ ...b, beats: ["Ana says: was three, then I met a goat."] }, `"Was three. Then I met a goat." ${long}`)).toEqual([]);
  });
  it("sends narration copied from the beats back to be told in the character's voice, and keeps it from the GM", async () => {
    const beats = ["Ana walks slowly to the iron gate and turns the rusty key.", "Rain falls on the yard, and two old horses stand under the far wall.", "Joss doesn't look up from the boot he is mending by the fire."];
    const two = `${beats[0]} ${beats[1]} `;
    expect(copiedNotes({ ...BRIEF, beats }, two.replace(" and turns", ", then turns").split("Rain")[0]!)).toEqual([]);
    const [found] = copiedNotes({ ...BRIEF, beats }, beats.join(" "));
    expect(found).toContain('"ana walks slowly to the iron"');
    expect(found).toContain('"joss doesn\'t look up from"');
    // Speech the GM asked for word for word is no copy.
    const said = beats.map((x) => `Ana says: "${x}"`);
    expect(copiedNotes({ ...BRIEF, beats: said }, said.join(" "))).toEqual([]);
    const f = fake([JSON.stringify({ beats, input: null }), scene(beats.join(" ")), look(), edits()]);
    const w = await f.write({ ...BRIEF, beats, target_words: 130 });
    expect(user(f.sent[3]!)).toContain("copied from the brief's notes");
    expect(w.problems).toEqual([]);
  });

  it("finds made-up names but not known ones, sentence openings or days", () => {
    expect(sceneSlips(b, `The boat from Oldbrook, Marsh's boat, is late. ${long}`)).toHaveLength(2);
    expect(sceneSlips(b, `She nods. "Ask Ana on Monday," she says. "No, Marro." Nobody moves; I wait. ${long}`)).toEqual([]);
    expect(sceneSlips({ ...b, invention: "open" }, `The boat from Oldbrook is late. ${long}`)).toEqual([]);
  });
  it("finds comparisons, watched words and avoid-list phrases against the voice rules", () => {
    const v = (voice: Partial<SceneBrief["voice"]>, text: string) => voiceSlips({ ...BRIEF, voice: { ...BRIEF.voice, ...voice } }, text);
    const text = "She reads the note like a bill. He nods, as if to a dog, the way he always nods.";
    const rules = ["Cut decorative metaphors."];
    expect(v({ rules }, text)).toEqual([expect.stringMatching(/"like a bill", "as if to a dog", "the way he always nods"/)]);
    expect(v({}, "She reads the note like a bill.")).toEqual([]);
    expect(v({ rules }, `I would like a drink. "He looks like a goat," Ana says.`)).toEqual([]);
    expect(v({ avoid: ["the weight of", "Lists of three"] }, "He feels the weight of it.")[0]).toContain("avoid list");
    expect(v({ watch: [{ phrase: "ears", rule: "No red ears." }] }, "Her ears burn. Years pass.")).toEqual(['"ears" goes against this rule: No red ears.']);
    expect(v({ watch: [{ phrase: "key", rule: "No keys." }] }, "The key is hers.")).toEqual([]); // the brief gives it
  });
  it("finds an oath said over and over", () => {
    expect(voiceSlips(BRIEF, "Salt-damned door. The salt-damned lock. I kick it.")).toEqual([]);
    expect(voiceSlips(BRIEF, "Salt-damned door. The salt-damned lock. Salt-damned day.")).toEqual([expect.stringContaining('"salt-damned" comes 3 times')]);
  });

  it("drops a problem when another edit took out the line it quotes", async () => {
    const said = JSON.stringify({ rules: [{ rule: 1, breaks: [{ quote: "She sits.", fix: "" }, { quote: "She sits. It hurts.", fix: "She falls." }] }], problems: [] });
    const f = fake([PLAN, scene("She sits. It hurts."), look(), edits([2, "She sits. It hurts.", "She falls."]), look()], 1, [said, said]);
    expect((await f.write({ ...BRIEF, voice: { ...BRIEF.voice, rules: ["Plain."] } })).problems).toEqual([]);
  });

  it("has lines that explain or repeat cut, and looks for them again after the edits", async () => {
    const f = fake([PLAN, scene("She digs. That's the job. She digs again."), look(), edits([1, "That's the job. ", ""], [2, " She digs again.", ""]), look()], 1, [], [cuts(["That's the job.", "Not in the scene."], ["She digs again."])]);
    const w = await f.write(BRIEF);
    expect(user(f.sent[3]!)).toContain('1. "That\'s the job." should go. It explains what the scene already showed\n2. "She digs again." should go. The scene already says this');
    expect(user(f.sent[3]!)).not.toContain("Not in the scene.");
    expect(w.scene).toMatch(/^She digs\. word/);
    expect(f.hunted).toHaveLength(2);
    expect(w).toMatchObject({ problems: [], voiceChecked: true });
    expect(await fake([PLAN, scene("One."), look()], 1, [], ["no", "no"]).write(BRIEF)).toMatchObject({ voiceChecked: false });
  });

  it("never cuts a line that carries a beat or a fact", async () => {
    const line = "I don't know if that's true. Ana was still breathing when I left the yard.";
    const b = { ...BRIEF, beats: ["Marro doesn't know if it's true."], facts: [{ text: "Ana was still breathing when Marro left the yard.", private: false }] };
    const f = fake([PLAN, scene(`${line} That's the job.`), look(), edits([1, " That's the job.", ""]), look()], 1, [], [cuts(["That's the job.", "Ana was still breathing when I left the yard."])]);
    await f.write(b);
    expect(user(f.sent[3]!)).toContain('1. "That\'s the job." should go');
    expect(user(f.sent[3]!)).not.toContain('left the yard." should go');
  });

  it("rewords speech that doesn't sound like its speaker, even in the brief's own words, and narration anyone could have written", async () => {
    const cards = [{ name: "Marro", card: "Cocky." }, { name: "Ana", card: "Bored contempt." }];
    const said = JSON.stringify({ people: [{ name: "Ana", lines: [{ quote: "Who has the lamp?", fix: "Which genius lost the lamp?" }, { quote: "Not there.", fix: "x" }] }, { name: "Marro", lines: [{ quote: "Me.", fix: "You." }] }] });
    const told = JSON.stringify({ stock: [], flat: [{ quote: "I am angry.", fix: "I could bite the table." }], ending: [] });
    const f = fake([PLAN, scene('"Who has the lamp?" Ana says. "Me." I am angry.'), look(), edits([1, "Who has the lamp?", "Which genius lost the lamp?"], [2, "I am angry.", "I could bite the table."]), look()], 1, [], [], [said], [told]);
    const w = await f.write({ ...BRIEF, beats: ["Ana asks who has the lamp."], voice: { ...BRIEF.voice, cards } });
    expect(user(f.sent[1]!)).toContain("## How Marro thinks and talks (the narration is in this voice)\nCocky.");
    expect(user(f.sent[1]!)).toContain("- Ana: Bored contempt.");
    expect(user(f.sent[3]!)).toContain('"Who has the lamp?" should read "Which genius lost the lamp?". It doesn\'t sound like Ana');
    expect(user(f.sent[3]!)).toContain("It doesn't sound like Marro");
    for (const t of ["Not there.", '"Me." should']) expect(user(f.sent[3]!)).not.toContain(t);
    expect(w.scene).toContain("I could bite the table.");
    expect([f.heard.length, f.narrated.length]).toEqual([1, 1]);
    expect(w).toMatchObject({ problems: [], voiceChecked: true });
    expect(await fake([PLAN, scene("One."), look()], 1, [], [], ["no", "no"]).write({ ...BRIEF, voice: { ...BRIEF.voice, cards } })).toMatchObject({ voiceChecked: false });
    const none = fake([PLAN, scene("One."), look()]);
    await none.write(BRIEF);
    expect(none.heard).toHaveLength(0);
  });

  it("finds stock lines, unless the brief has them", () => {
    const stock = "She lets go of the breath she didn't know she held. Every muscle aches. Her face goes still. Her face is still wet.";
    expect(voiceSlips(BRIEF, stock).filter((x) => x.includes("stock line"))).toHaveLength(3);
    expect(voiceSlips({ ...BRIEF, beats: ["Every muscle aches."] }, stock).filter((x) => x.includes("stock line"))).toHaveLength(2);
    expect(voiceSlips({ ...BRIEF, voice: { ...BRIEF.voice, rules: ["No comparisons."], patterns: ["simile_rider"] } }, "A lamp, the kind of thing a man could drop.").join()).toContain("the kind of thing a man");
  });

  it("asks for the plan again when it stops partway through the beats", async () => {
    const beats = ["Ana refuses.", "Marro asks why.", "Ana points at the gate."];
    const whole = JSON.stringify({ beats: ["Ana turns the key over.", "Marro asks.", "Ana points."], input: null });
    const f = fake([PLAN, whole, scene("One."), look()]);
    expect((await f.write({ ...BRIEF, beats })).planned).toBe(true);
    expect(user(f.sent[2]!)).toContain("3. Ana points.");
    // Twice cut short, the scene is written from the brief itself.
    const g = fake([PLAN, PLAN, scene("One."), look()]);
    expect((await g.write({ ...BRIEF, beats })).planned).toBe(false);
    expect(user(g.sent[2]!)).toContain("3. Ana points at the gate.");
  });

  it("finds speech that is told instead of spoken", () => {
    expect(reportedSpeech("Sera says the trials end tonight. The pit's been sold.\n\nAna asks whether I want the key back.")).toHaveLength(2);
    expect(reportedSpeech('Sera says, "The trials end tonight."\n\n"Go," Ana says and turns to the far door.\n\nShe says nothing. She says it again, slow.')).toEqual([]);
  });

  it("leaves a sentence an edit doubled only once", () => {
    expect(applyEdits("He went down. He was alive an hour ago. X.", [{ problems: [1], find: "X.", replace: "He was alive an hour ago." }]).scene).toBe("He went down. He was alive an hour ago.");
  });

  it("tidies punctuation an edit leaves behind", () => {
    expect(applyEdits("The sack bounces, tied with twine. He falls, both arms out. Wait... what?", [{ problems: [1], find: " tied with twine", replace: "" }, { problems: [2], find: ", both arms out", replace: "." }]).scene).toBe("The sack bounces. He falls. Wait... what?");
  });

  it("sends back details the brief doesn't give, unless invention is open", async () => {
    const details = JSON.stringify({ problems: [], settled: [], used: [], details: [{ quote: "She has his knife.", from: null }, { quote: "Ana is a guard.", from: "fact 1" }, { quote: "She lost an eye.", from: "null" }, { quote: "Gone already.", from: null }] });
    const text = scene("Ana is a guard. She has his knife. She lost an eye.");
    const f = fake([PLAN, text, details, edits([1, "She has his knife. ", ""]), details]);
    const w = await f.write(BRIEF);
    expect(user(f.sent[3]!)).toContain("# Problems\n\n1. \"She has his knife.\" isn't in the brief. Cut it, or say only what the brief gives\n2. \"She lost an eye.\" isn't");
    expect(user(f.sent[3]!)).not.toMatch(/"(Ana is a guard|Gone already)\." isn't/);
    expect(w.problems).toEqual([expect.stringContaining("She lost an eye.")]);
    expect((await fake([PLAN, text, details]).write({ ...BRIEF, invention: "open" })).problems).toEqual([]);
  });

  it("finds runs of fragments and a scene full of them, but leaves a clipped voice alone", () => {
    const b = { ...BRIEF, voice: { description: "Rough and cocky.", avoid: [] } };
    const whole = "I put the tally on the desk and wait for her to look up. ";
    expect(choppySlips(b, whole.repeat(5) + "Can't shake it. Salt and mud.")).toEqual([]);
    expect(choppySlips(b, whole + "Just him. Nobody behind. Can't see his face.")).toEqual([expect.stringContaining('"Just him. Nobody behind. Can\'t see his face." is a run')]);
    const many = `${whole}Can't shake it. `.repeat(9);
    expect(choppySlips(b, many)).toEqual([expect.stringMatching(/^9 of 18 sentences .* Join about 7 /)]);
    expect(choppySlips({ ...b, voice: { ...b.voice, sample: many } }, many)).toEqual([]);
    expect(choppySlips(BRIEF, many)).toEqual([]);
    // Whole sentences that only start like one, and speech.
    expect(choppySlips(b, 'No, I said it. Just then he turned. Never did he look. I run. The door opens. Eleven walked out. "Get out. Now. Go."')).toEqual([]);
  });

  it("finds sentences that keep opening the same way", () => {
    expect(voiceSlips(BRIEF, "He sits. He waits. He looks up. He nods. He stands. He goes. He stops. Rain falls.")[0]).toContain('open with "he"');
  });
  it("finds a scene cut short", () => {
    expect(tooShort(b, "word ".repeat(74))[0]).toContain("74 words");
    expect(tooShort(b, "word ".repeat(76))).toEqual([]);
  });
});

const written: WrittenScene = { scene: "Ana shakes her head.", words: { count: 4, min: 3, max: 5 }, problems: [], settled: ["key on belt"], used: [], voiceChecked: true, planned: true, corrected: false, cost: 0.02 };

async function connect(writer?: SceneWriter) {
  const storage = SqliteStorage.open(":memory:");
  const engine = new RulesEngine(storage);
  const server = createServer(engine, writer ? { writer } : {});
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new Client({ name: "test", version: "0" });
  await client.connect(b);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = (await client.callTool({ name, arguments: args })) as { content: { text: string }[]; isError?: boolean };
    return { text: r.content[0]!.text, status: r.content[1] ? JSON.parse(r.content[1].text) : {}, isError: !!r.isError };
  };
  return { client, engine, call };
}
const { voice: _v, ...FIELDS } = BRIEF;

async function campaign(call: Awaited<ReturnType<typeof connect>>["call"]) {
  const w = (await call("create_world", { name: "W", depth: "compact", approval_mode: "autopilot" })).status.world_id;
  const page = (name: string, more = {}) => call("create_entity", { world_id: w, type: "character", name, source: "canon", summary: `${name}.`, ...more });
  await page("Marro", { sections: [{ heading: "Voice", body: "Counts everything twice. Humor: dry." }] });
  await page("Ana", { sections: [{ heading: "Voice", body: "Says aye. Humor: none." }, { heading: "Motive", body: "She sold the north gate to the Vane.", visibility: "secret" }] });
  const c = (await call("create_campaign", { world_id: w, name: "C", approval_mode: "autopilot" })).status.campaign_id;
  await call("open_campaign", { campaign_id: c });
  await call("update_campaign", { campaign_id: c, pc_sheet: { name: "Marro" } });
  await call("set_voice_anchor", { campaign_id: c, sample: "Rain on the wall.", profile: "Dry and close.", interior_level: "deep", avoid_list: ["a testament to"] });
  await call("get_context", { campaign_id: c, present: ["Marro", "Ana"] });
  return c;
}

describe("write_scene", () => {
  it("isn't offered without a writer", async () => {
    const { client } = await connect();
    expect((await client.listTools()).tools.map((t) => t.name)).not.toContain("write_scene");
  });

  it("works for a game with no campaign, given a voice", async () => {
    const seen: SceneBrief[] = [];
    const { call } = await connect(async (b) => (seen.push(b), written));
    expect((await call("write_scene", FIELDS)).isError).toBe(true);
    const r = await call("write_scene", { ...FIELDS, voice: { description: "Plain." } });
    expect(r.isError).toBe(false);
    expect(r.text).toContain("Ana shakes her head.");
    expect(r.text).toContain("key on belt");
    expect(r.status).toMatchObject({ problems: 0, cost_usd: 0.02 });
    expect(seen).toHaveLength(1);
  });

  it("adds the campaign's voice, avoid list and voice cards", async () => {
    const seen: SceneBrief[] = [];
    const { call } = await connect(async (b) => (seen.push(b), written));
    const c = await campaign(call);
    const r = await call("write_scene", { ...FIELDS, campaign_id: c });
    expect(r.text).toContain("Ana shakes her head.");
    const text = renderBrief(seen[0]!);
    for (const t of ["Dry and close.", "Rain on the wall.", "a testament to", "never reuse it", "Ana: Says aye.", "How Marro thinks and talks (the narration is in this voice)\nCounts everything twice."]) expect(text).toContain(t);
    expect(text).not.toContain("north gate");
  });

  it("follows the campaign's turn length unless the call gives one", async () => {
    const seen: SceneBrief[] = [];
    const { call } = await connect(async (b) => (seen.push(b), written));
    const c = await campaign(call);
    await call("update_campaign", { campaign_id: c, settings: { turn_length: "long (300 to 600 words, aim near 550)" } });
    const { target_words: _t, ...rest } = FIELDS;
    const r = await call("write_scene", { ...rest, campaign_id: c });
    await call("write_scene", { ...rest, campaign_id: c, target_words: 900 });
    expect(seen.map((b) => [b.target_words, b.words!.min, b.words!.max])).toEqual([[550, 300, 600], [900, 675, 1125]]);
    expect(renderBrief(seen[0]!)).toContain("About 550 words, between 300 and 600.");
    expect(r.text).toContain("4 words; asked for 3 to 5.");
  });

  it("takes voice cards from the people in the brief, not from the scene that is open", async () => {
    const seen: SceneBrief[] = [];
    const { call } = await connect(async (b) => (seen.push(b), written));
    const c = await campaign(call);
    await call("record_ruling", { campaign_id: c, text: "No bread talk.", rule: "Bread comes up rarely.", kind: "voice", watch: ["bread"] });
    await call("get_context", { campaign_id: c, present: ["Marro"] });
    await call("write_scene", { ...FIELDS, campaign_id: c });
    expect(renderBrief(seen[0]!)).toContain("Ana: Says aye.");
    await call("get_context", { campaign_id: c, present: ["Marro", "Ana"] });
    await call("write_scene", { ...FIELDS, campaign_id: c, present: ["Marro"] });
    expect(renderBrief(seen[1]!)).not.toContain("Ana: Says aye.");
    expect(seen[1]!.voice).toMatchObject({ interior: "deep", rules: ["Bread comes up rarely."], watch: [{ phrase: "bread", rule: "Bread comes up rarely." }] });
  });

  it("refuses a brief that repeats a secret the player's character doesn't know, before anything is sent", async () => {
    let sent = 0;
    const { call } = await connect(async () => (sent++, written));
    const c = await campaign(call);
    const r = await call("write_scene", { ...FIELDS, campaign_id: c, beats: ["Ana lies, because she sold the north gate."] });
    expect(r.isError).toBe(true);
    expect(r.text).toContain("sold the north");
    expect(sent).toBe(0);
    // Text the player has already read can't leak anything.
    expect((await call("write_scene", { ...FIELDS, campaign_id: c, previous_text: "She sold the north gate, they say." })).isError).toBe(false);
  });

  it("refuses a brief whose viewpoint isn't in the scene", async () => {
    const { call } = await connect(async () => written);
    const r = await call("write_scene", { ...FIELDS, viewpoint: "Bo", voice: { description: "Plain." } });
    expect(r.isError).toBe(true);
    expect(r.text).toContain("Bo");
  });

  it("the prompt module names only real tools and arguments", async () => {
    const { client } = await connect(async () => written);
    const known = new Set<string>();
    for (const t of (await client.listTools()).tools) {
      known.add(t.name);
      for (const k of Object.keys(t.inputSchema.properties ?? {})) known.add(k);
    }
    const text = readFileSync(fileURLToPath(new URL("../../../prompts/40-glm-writer.md", import.meta.url)), "utf8");
    expect([...text.matchAll(/`([a-z]+(?:_[a-z]+)+)`/g)].map((m) => m[1]!).filter((n) => !known.has(n))).toEqual([]);
  });
});
