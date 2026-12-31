// write_scene: GLM writes a scene from the GM's brief. No test calls a real model.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { RulesEngine, SqliteStorage } from "@continuity/core";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { openRouterWriter, renderBrief, sceneSlips, tooShort, type SceneBrief, type SceneWriter, type WrittenScene } from "../src/scene-writer";
import { createServer } from "../src/server";

const BRIEF: SceneBrief = {
  person: "second", tense: "present", viewpoint: "Marro", player: { character: "Marro", input: "I ask Ana for the key.", control: "strict" },
  place: "Gatehouse", time: "Dusk", present: ["Marro", "Ana"], beats: ["Ana refuses."], end_on: "Ana waits.",
  facts: [{ text: "Ana is a guard.", private: false }, { text: "Marro stole the seal.", private: true }],
  invention: "incidental", unexplained: [], already_happened: [], settled: ["key on Ana's belt"], used: ["boots scrape"], target_words: 100,
  voice: { description: "Clipped.", avoid: [] },
};
const PLAN = JSON.stringify({ beats: ["Ana turns the key over."], input: null });
const look = (problems: string[] = [], settled: string[] = [], used: string[] = []) => JSON.stringify({ problems, settled, used });
const scene = (first: string) => `${first} ${"word ".repeat(99).trim()}`;

/** A stand-in for OpenRouter that answers in order. A number is an HTTP status; each answer takes `seconds`. */
function fake(answers: (string | number)[], seconds = 1) {
  const sent: { messages: { role: string; content: string }[] }[] = [];
  let clock = 0;
  const fetch = (async (_url: string, init: RequestInit) => {
    sent.push(JSON.parse(init.body as string));
    clock += seconds * 1000;
    const a = answers[sent.length - 1];
    if (a === undefined) throw new Error("no more answers");
    if (typeof a === "number") return new Response("{}", { status: a });
    return new Response(JSON.stringify({ choices: [{ finish_reason: "stop", message: { content: a } }], usage: { cost: 0.01 } }));
  }) as unknown as typeof globalThis.fetch;
  return { sent, write: openRouterWriter("k", { fetch, now: () => clock }) };
}
const user = (m: { messages: { content: string }[] }) => m.messages[1]!.content;

describe("the writer", () => {
  it("plans, writes from the plan, and checks against the GM's own brief", async () => {
    const f = fake([PLAN, scene("One."), look([], ["key in her hand"], ["key turning"])]);
    const w = await f.write(BRIEF);
    expect(w).toMatchObject({ problems: [], settled: ["key in her hand"], used: ["key turning"], planned: true, corrected: false });
    expect(w.scene).toMatch(/^One\./);
    expect(w.cost).toBeCloseTo(0.03);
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

  it("corrects a scene with problems once, and reports what is left", async () => {
    const f = fake([PLAN, scene("Bad."), look(["wrong name"], [], ["old"]), scene("Good."), look(["still long"], [], ["new"])]);
    const w = await f.write(BRIEF);
    expect(f.sent[3]!.messages.at(-1)!.content).toContain("wrong name");
    expect(w).toMatchObject({ problems: ["still long"], used: ["new"], corrected: true });
    expect(w.scene).toMatch(/^Good\./);
  });

  it("keeps the first scene when the correction fails or loses most of it", async () => {
    for (const bad of [["Short."], [500, 500]]) {
      const w = await fake([PLAN, scene("First."), look(["x"]), ...bad]).write(BRIEF);
      expect(w.scene).toMatch(/^First\./);
      expect(w).toMatchObject({ problems: ["x"], corrected: false });
    }
  });

  it("still writes when planning fails twice, and says when the check failed", async () => {
    const w = await fake(["no", "{}", scene("One."), "no", "no"]).write(BRIEF);
    expect(w).toMatchObject({ planned: false, problems: null });
  });

  it("starts no correction when it would pass Claude's time limit", async () => {
    const f = fake([PLAN, scene("Slow."), look(["x"])], 50);
    const w = await f.write(BRIEF);
    expect(f.sent).toHaveLength(3);
    expect(w).toMatchObject({ problems: ["x"], corrected: false });
  });

  it("sends slips found by code back for correction, even when the editor sees nothing", async () => {
    const f = fake([PLAN, scene("She came down from Oldbrook today."), look(), scene("She came down today."), look()]);
    const w = await f.write(BRIEF);
    expect(f.sent[3]!.messages.at(-1)!.content).toContain('"Oldbrook" is a made-up name');
    expect(w).toMatchObject({ problems: [], corrected: true });
  });

  it("has a short scene written again, but doesn't trouble the GM with one that stays short", async () => {
    const f = fake([PLAN, "word ".repeat(60), look(), "word ".repeat(70), look()]);
    const w = await f.write(BRIEF);
    expect(f.sent[3]!.messages.at(-1)!.content).toContain("60 words");
    expect(w).toMatchObject({ problems: [], corrected: true });
  });

  it("keeps the first scene when the correction breaks more than it fixes", async () => {
    const w = await fake([PLAN, scene("First."), look(["x"]), scene("Second."), look(["y", "z"])]).write(BRIEF);
    expect(w.scene).toMatch(/^First\./);
    expect(w).toMatchObject({ problems: ["x"], corrected: false });
  });

  it("asks for more words than the brief wants, and checks against what it wants", async () => {
    const f = fake([PLAN, scene("One."), look()]);
    await f.write(BRIEF);
    for (const i of [0, 1]) expect(user(f.sent[i]!)).toContain("About 130 words.");
    expect(user(f.sent[2]!)).toContain("About 100 words.");
  });

  it("says plainly that the balance is empty, without trying again", async () => {
    const f = fake([402]);
    await expect(f.write(BRIEF)).rejects.toThrow("out of credit");
    expect(f.sent).toHaveLength(1);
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
  it("finds made-up names but not known ones, sentence openings or days", () => {
    expect(sceneSlips(b, `The boat from Oldbrook, Marsh's boat, is late. ${long}`)).toHaveLength(2);
    expect(sceneSlips(b, `She nods. "Ask Ana on Monday," she says. "No, Marro." Nobody moves; I wait. ${long}`)).toEqual([]);
    expect(sceneSlips({ ...b, invention: "open" }, `The boat from Oldbrook is late. ${long}`)).toEqual([]);
  });
  it("finds a scene cut short", () => {
    expect(tooShort(b, "word ".repeat(74))[0]).toContain("74 words");
    expect(tooShort(b, "word ".repeat(76))).toEqual([]);
  });
});

const written: WrittenScene = { scene: "Ana shakes her head.", problems: [], settled: ["key on belt"], used: [], planned: true, corrected: false, cost: 0.02 };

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
  await page("Marro");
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
    for (const t of ["Dry and close.", "Rain on the wall.", "a testament to", "never reuse it", "Ana: Says aye."]) expect(text).toContain(t);
    expect(text).not.toContain("north gate");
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
