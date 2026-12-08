import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { RulesEngine, SqliteStorage } from "@continuity/core";
import { describe, expect, it } from "vitest";
import { createServer } from "../src/server";

// Claude's clients pass structuredContent to the model in place of the text blocks when a result has both.
// So no tool may return structuredContent, or the GM sees only ids and never the Markdown (Before you write included).
type Raw = { content: { type: string; text: string }[]; structuredContent?: unknown; isError?: boolean };

describe("Tool replies reach the model as text", () => {
  it("returns Markdown plus a JSON status and no structuredContent, for answers and refusals alike", async () => {
    const engine = new RulesEngine(SqliteStorage.open(":memory:"));
    const server = createServer(engine);
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(a);
    const client = new Client({ name: "test", version: "0" });
    await client.connect(b);
    const call = async (name: string, args: Record<string, unknown>) => (await client.callTool({ name, arguments: args })) as Raw;

    const world = await call("create_world", { name: "Ashfall", pitch: "A city under ash.", depth: "compact", approval_mode: "autopilot" });
    const worldId = JSON.parse(world.content[1]!.text).world_id as string;
    const campaign = await call("create_campaign", { world_id: worldId, name: "First run" });
    const campaignId = JSON.parse(campaign.content[1]!.text).campaign_id as string;
    await call("set_voice_anchor", { campaign_id: campaignId, sample: "Ash on the sill. Nobody swept it.", profile: "Clipped, close third.", interior_level: "deep", avoid_list: [] });
    await call("open_campaign", { campaign_id: campaignId });
    await call("create_entity", { world_id: worldId, campaign_id: campaignId, type: "character", name: "Marro", source: "ruling", summary: "A courier.", sections: [] });
    const ctx = await call("get_context", { campaign_id: campaignId, present: ["marro"] });
    const refusal = await call("read_entity", { campaign_id: campaignId, entity: "nobody-at-all" });

    for (const r of [world, campaign, ctx, refusal]) {
      expect(r.structuredContent).toBeUndefined();
      expect(r.content[0]!.type).toBe("text");
      expect(() => JSON.parse(r.content[1]!.text)).not.toThrow();
    }
    expect(ctx.content[0]!.text).toContain("Before you write");
    expect(ctx.content[0]!.text).toContain("Ash on the sill");
    expect(refusal.isError).toBe(true);
  });
});
