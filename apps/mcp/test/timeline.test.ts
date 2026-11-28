// Timelines (SPEC "Timelines"): read_timeline and write_timeline over MCP.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { RulesEngine, SqliteStorage } from "@continuity/core";
import { describe, expect, it } from "vitest";
import { GM_ONLY } from "../src/render";
import { createServer } from "../src/server";

async function connect() {
  const server = createServer(new RulesEngine(SqliteStorage.open(":memory:")));
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new Client({ name: "test", version: "0" });
  await client.connect(b);
  return async (name: string, args: Record<string, unknown> = {}) => {
    const r = (await client.callTool({ name, arguments: args })) as { content: { text: string }[]; isError?: boolean };
    return { text: r.content[0]!.text, status: JSON.parse(r.content[1]?.text ?? "{}") as Record<string, unknown>, isError: !!r.isError };
  };
}

describe("Timelines over MCP", () => {
  it("writes world entries while building, places them with after, adds campaign entries in play, and hides secrets in GM ONLY", async () => {
    const call = await connect();
    const world = await call("create_world", { name: "Lantern Coast", pitch: "Lights and fog.", depth: "compact", approval_mode: "autopilot", as_of: "Year 212" });
    const worldId = world.status.world_id as string;
    await call("create_entity", { world_id: worldId, type: "place", name: "The Spire", source: "canon", summary: "The great light." });
    const first = await call("write_timeline", { world_id: worldId, when: "Year 1", title: "The Compact is sworn" });
    expect(first.isError).toBe(false);
    expect(first.text).toMatch(/stored as \*\*confirmed\*\*/);
    const night = await call("write_timeline", { world_id: worldId, when: "Year 201", title: "The Night of No Lights", entities: ["the spire"] });
    const guild = await call("write_timeline", { world_id: worldId, when: "Year 200", title: "The Guild sells the lights", visibility: "secret", after: first.status.entry_id });
    const bad = await call("write_timeline", { world_id: worldId, title: "x", entities: ["nowhere"] });
    expect(bad.isError).toBe(true);

    const read = await call("read_timeline", { world_id: worldId });
    const [pub, gm] = read.text.split(GM_ONLY);
    expect(pub!.indexOf("Year 1")).toBeLessThan(pub!.indexOf("Year 201"));
    expect(pub).toContain("pages: the-spire");
    expect(pub).toContain("Story starts: Year 212");
    expect(pub).not.toContain("Guild");
    expect(gm).toContain('The Guild sells the lights');
    expect(gm).toContain('(after "The Compact is sworn")');

    const campaign = await call("create_campaign", { world_id: worldId, name: "Run 1", settings: { genre: "fantasy" } });
    const campaignId = campaign.status.campaign_id as string;
    await call("open_campaign", { campaign_id: campaignId });
    const mine = await call("write_timeline", { campaign_id: campaignId, when: "Year 211", title: "Asha's ship goes down" });
    expect(mine.text).toContain("this campaign");
    expect((await call("read_timeline", { campaign_id: campaignId })).text).toContain("Asha's ship goes down");
    expect((await call("read_timeline", { world_id: worldId })).text).not.toContain("Asha");

    const removed = await call("write_timeline", { campaign_id: campaignId, entry_id: night.status.entry_id, remove: true });
    expect(removed.status.status).toBe("removed");
    expect((await call("read_timeline", { world_id: worldId })).text).not.toContain("No Lights");

    // A secret entry is learned in play: log_scene secrets_learned with the entry id.
    expect((await call("read_timeline", { campaign_id: campaignId })).text).toContain("Nobody in the story knows it yet");
    const asha = await call("create_entity", { world_id: worldId, campaign_id: campaignId, type: "character", name: "Asha", source: "invention", summary: "The PC." }); expect(asha.isError).toBe(false);
    const logged = await call("log_scene", { campaign_id: campaignId, summary: "Asha finds the ledger.", present: ["asha"], updates: [], secrets_learned: [{ timeline_entry: guild.status.entry_id, by: ["asha"] }] });
    expect(logged.isError).toBe(false);
    expect(logged.text).toContain("Timeline secrets learned:");
    expect((await call("read_timeline", { campaign_id: campaignId })).text).toContain("Known by: asha");
    const publicOne = await call("log_scene", { campaign_id: campaignId, summary: "x", present: ["asha"], updates: [], secrets_learned: [{ timeline_entry: first.status.entry_id, by: ["asha"] }] });
    expect(publicOne.isError).toBe(true);
  });
});
