// Coherence phase 1 through MCP: get_context's new blocks, log_scene's continuity checks, and who_knows,
// with anything the PC doesn't know kept in the GM ONLY block.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { RulesEngine, SqliteStorage } from "@continuity/core";
import { describe, expect, it } from "vitest";
import { createServer } from "../src/server";
import { GM_ONLY } from "../src/render";

async function play() {
  const engine = new RulesEngine(SqliteStorage.open(":memory:"));
  const server = createServer(engine);
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new Client({ name: "test", version: "0" });
  await client.connect(b);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = (await client.callTool({ name, arguments: args })) as { content: { type: string; text: string }[]; isError?: boolean };
    return { text: r.content[0]!.text, isError: !!r.isError };
  };
  const world = await call("create_world", { name: "Free Cities", pitch: "Debts.", depth: "compact", approval_mode: "autopilot" });
  const worldId = /world_id: ([\w-]+)/.exec(world.text)?.[1] ?? (await engine.listWorlds())[0]!.world.id;
  for (const [type, name] of [["character", "Marro"], ["character", "Hesse"], ["character", "Rickard Snow"], ["place", "Volantis"]] as const) {
    await call("create_entity", { world_id: worldId, type, name, source: "invention", summary: `${name}.` });
  }
  await call("edit_entity", { world_id: worldId, entity: "Rickard Snow", sections: [{ key: "hiding", heading: "Hiding", body: "His mother was a Maegyr.", visibility: "secret" }] });
  const campaign = await call("create_campaign", { world_id: worldId, name: "Run", settings: {}, approval_mode: "autopilot" });
  const campaignId = (await engine.listWorlds())[0]!.campaigns[0]!.id;
  expect(campaign.isError).toBe(false);
  await call("open_campaign", { campaign_id: campaignId });
  await call("update_campaign", { campaign_id: campaignId, pc_sheet: { name: "Marro" }, as_of: "Spring, year 3" });
  return { call, campaignId };
}

describe("Coherence phase 1 over MCP", () => {
  it("get_context shows where we left off, threads in play, last-with-PC lines and checks", async () => {
    const { call, campaignId } = await play();
    await call("get_context", { campaign_id: campaignId, present: ["Marro", "Hesse"], place: "Volantis" });
    await call("log_scene", {
      campaign_id: campaignId,
      summary: "Hesse meets Marro at the gate.",
      present: ["Marro", "Hesse"],
      place: "Volantis",
      updates: [],
      thread_changes: [{ title: "Hesse's missing letter", tags: ["hesse"] }],
    });
    await call("edit_entity", { campaign_id: campaignId, entity: "Hesse", facts: { status: "dead" } });
    const c = await call("get_context", { campaign_id: campaignId, present: ["Marro", "Hesse", "Rickard Snow"], place: "Volantis" });
    expect(c.text).toContain("## Where we left off\nStory moment now: Spring, year 3\n- ch-01-s1 at Volantis: Hesse meets Marro at the gate.");
    expect(c.text).toContain("## Threads in play\n- **Hesse's missing letter** (tagged Hesse)");
    expect(c.text).toContain("## Continuity checks");
    expect(c.text).toMatch(/Hesse is marked dead/);
    expect(c.text).toContain("Last with the PC: ch-01-s1 at Volantis");
    expect(c.text).toContain("No logged scene with the PC yet");
    expect(c.text).toContain("Last scene here: ch-01-s1 at Volantis");
  });

  it("who_knows puts what the PC doesn't know under GM ONLY", async () => {
    const { call, campaignId } = await play();
    await call("get_context", { campaign_id: campaignId, present: ["Marro", "Hesse", "Rickard Snow"] });
    await call("log_scene", { campaign_id: campaignId, summary: "Hesse finds out.", present: ["Hesse", "Rickard Snow"], updates: [], secrets_learned: [{ entity: "Rickard Snow", section: "hiding", by: ["Hesse"] }] });
    const r = await call("who_knows", { campaign_id: campaignId, subject: "Rickard Snow", character: "Marro", about: "mother" });
    expect(r.isError).toBe(false);
    const [open, secret] = r.text.split(GM_ONLY);
    expect(open).not.toContain("Maegyr");
    expect(secret).toContain("**Marro doesn't know.** Secret section \"Hiding\": His mother was a Maegyr. (known to Hesse)");
  });
});

describe("Coherence phase 2 over MCP", () => {
  it("log_scene story_time moves the story's now, and open_campaign lists threads gone quiet", async () => {
    const { call, campaignId } = await play();
    await call("get_context", { campaign_id: campaignId, present: ["Marro"] });
    await call("log_scene", { campaign_id: campaignId, summary: "Open.", present: ["Marro"], updates: [], thread_changes: [{ title: "The debt" }], story_time: "Dusk, day 1" });
    for (let i = 0; i < 6; i++) {
      await call("get_context", { campaign_id: campaignId, present: ["Marro"] });
      await call("log_scene", { campaign_id: campaignId, summary: `Scene ${i}.`, present: ["Marro"], updates: [] });
    }
    const c = await call("get_context", { campaign_id: campaignId, present: ["Marro"] });
    expect(c.text).toContain("Story moment now: Dusk, day 1\nThe campaign began: Spring, year 3");
    const o = await call("open_campaign", { campaign_id: campaignId });
    expect(o.text).toContain("- story now: Dusk, day 1 (the latest logged scene)");
    expect(o.text).toMatch(/## Threads gone quiet[^\n]*\n- \[ \] \*\*The debt\*\* \(untouched for 6 scenes\)/);
  });
});

describe("Coherence round A over MCP", () => {
  it("log_scene with next returns the next scene's context, and an unread page comes back as a check", async () => {
    const { call, campaignId } = await play();
    await call("get_context", { campaign_id: campaignId, present: ["Marro"] });
    const r = await call("log_scene", {
      campaign_id: campaignId,
      summary: "Marro hears Rickard is in town.",
      present: ["Marro"],
      updates: [{ entities: ["Rickard Snow"], tags: ["ch-01"], type: "location", severity: "minor", body: "Rickard is in Volantis." }],
      next: { present: ["Marro", "Rickard Snow"], place: "Volantis" },
    });
    expect(r.isError).toBe(false);
    expect(r.text).toContain("Rickard Snow wasn't read this session");
    const [, next] = r.text.split("\n---\n");
    expect(next).toContain("Rickard Snow");
    expect(next).toContain("Volantis");
    // the next scene's pages count as read: an edit needs no read_entity
    const e = await call("edit_entity", { campaign_id: campaignId, entity: "Volantis", sections: [{ key: "streets", heading: "Streets", body: "Narrow." }] });
    expect(e.isError).toBe(false);
  });

  it("get_context closes with the voice cards of those present, and open_campaign asks for missing ones", async () => {
    const { call, campaignId } = await play();
    for (let i = 0; i < 3; i++) await call("log_scene", { campaign_id: campaignId, summary: `Scene ${i}.`, present: ["Marro", "Hesse"], updates: [] });
    const opened = await call("open_campaign", { campaign_id: campaignId });
    expect(opened.text).toContain("## Recurring characters with no voice card");
    expect(opened.text).toContain("Hesse");
    await call("read_entity", { campaign_id: campaignId, entity: "Hesse" });
    const ed = await call("edit_entity", { campaign_id: campaignId, entity: "Hesse", sections: [{ key: "voice", heading: "Voice", body: "Short sentences. Calls him little brother." }] });
    expect(ed.isError).toBe(false);
    const c = await call("get_context", { campaign_id: campaignId, present: ["Hesse"] });
    expect(c.text).toContain("- **Hesse:** Short sentences. Calls him little brother.");
    expect(c.text.match(/Short sentences/g)).toHaveLength(1);
  });

  it("amend_log retracts this session's update and corrects the scene", async () => {
    const { call, campaignId } = await play();
    const r = await call("log_scene", {
      campaign_id: campaignId,
      summary: "Wrong.",
      present: ["Marro", "Hesse"],
      updates: [{ entities: ["Hesse"], tags: ["ch-01"], type: "status-change", severity: "minor", body: "Hesse breaks her arm." }],
    });
    const seq = Number(/#(\d+)/.exec(r.text)![1]);
    const a = await call("amend_log", { campaign_id: campaignId, retract: [{ seq, reason: "Mixed her up with Marro." }], scene: { summary: "Marro breaks his arm; Hesse sets it." } });
    expect(a.isError).toBe(false);
    expect(a.text).toContain(`#${seq} retracted`);
    expect(a.text).toContain("Scene ch-01-s1 corrected.");
  });
});

describe("Coherence round B over MCP", () => {
  it("get_context has a pacing line and, in GM ONLY, the agenda of those present", async () => {
    const { call, campaignId } = await play();
    await call("gm_write", { campaign_id: campaignId, kind: "agenda", key: "hesse", body: "Means to sell the letter to the Maegyrs." });
    const c = await call("get_context", { campaign_id: campaignId, present: ["Marro", "Hesse"], place: "Volantis" });
    expect(c.text).toContain("## Pacing\nChapter 1, scene 1. No major turn logged yet.");
    const [open, secret] = c.text.split(GM_ONLY);
    expect(open).not.toContain("sell the letter");
    expect(secret).toContain("- **Hesse**: Means to sell the letter to the Maegyrs.");
  });

  it("log_scene's leak check and close_chapter's agendas go in GM ONLY", async () => {
    const { call, campaignId } = await play();
    await call("get_context", { campaign_id: campaignId, present: ["Marro", "Rickard Snow"] });
    const r = await call("log_scene", { campaign_id: campaignId, summary: "Marro learns his mother was a Maegyr.", present: ["Marro", "Rickard Snow"], updates: [] });
    const [open, secret] = r.text.split(GM_ONLY);
    expect(open).not.toContain("repeats");
    expect(secret).toContain('The scene summary repeats "mother was a maegyr"');
    await call("gm_write", { campaign_id: campaignId, kind: "agenda", key: "rickard-snow", body: "Hunting whoever knows." });
    const closed = await call("close_chapter", { campaign_id: campaignId, title: "One", summary: "Done." });
    const [, gm] = closed.text.split(GM_ONLY);
    expect(gm).toContain("- [ ] Rickard Snow: Hunting whoever knows.");
  });
});
