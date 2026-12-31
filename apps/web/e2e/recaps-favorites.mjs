// Drift reduction round 2, in a browser: the GM saves favorites and closes a chapter with a recap over MCP; the
// user sees the recap waiting in the review queue, approves it on Story so far, pins a favorite and pastes one in.
// Build mcp and web first. Usage: node e2e/recaps-favorites.mjs [db file] [screenshot folder]
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const tmp = mkdtempSync(join(tmpdir(), "ce-recaps-"));
const db = process.argv[2] ?? join(tmp, "e2e.db");
const out = process.argv[3] ?? tmp;
const client = new Client({ name: "check", version: "1" });
await client.connect(new StdioClientTransport({ command: process.execPath, args: ["../mcp/dist/bin/server.js"], env: { ...process.env, CONTINUITY_DB: db }, stderr: "ignore" }));
const call = async (name, args) => { const r = await client.callTool({ name, arguments: args }); if (r.isError) throw new Error(`${name}: ${r.content[0].text}`); return r; };
const worldId = JSON.parse((await call("create_world", { name: "Ashfall", pitch: "A city under ash.", depth: "compact", approval_mode: "autopilot" })).content[1].text).world_id;
const campaignId = JSON.parse((await call("create_campaign", { world_id: worldId, name: "First run" })).content[1].text).campaign_id;
await call("set_voice_anchor", { campaign_id: campaignId, sample: "Ash on the sill. Nobody swept it.", profile: "Clipped, close third.", interior_level: "deep", avoid_list: [] });
await call("open_campaign", { campaign_id: campaignId });
await call("create_entity", { world_id: worldId, campaign_id: campaignId, type: "character", name: "Marro", source: "ruling", summary: "The PC.", sections: [] });
await call("update_campaign", { campaign_id: campaignId, pc_sheet: { name: "Marro" } });
await call("get_context", { campaign_id: campaignId, present: ["Marro"] });
await call("log_scene", { campaign_id: campaignId, summary: "Marro reaches the gate.", present: ["Marro"], updates: [] });
await call("save_passage", { campaign_id: campaignId, passage: "The gate was older than the city. It had opinions." });
await call("save_passage", { campaign_id: campaignId, passage: "He counted the bells. Seven. One short." });
const closed = await call("close_chapter", { campaign_id: campaignId, title: "The Gate", summary: "Marro got through the gate.", recap: "### What happened\nMarro got through the **gate** at dusk.\n\n### Where people stand\n- Marro: tired, inside the walls." });
console.log(closed.content[0].text.split("\n").slice(-6).join("\n"));
await client.close();

const port = 3197;
const web = spawn("node_modules/.bin/next", ["start", "-p", String(port)], { env: { ...process.env, CONTINUITY_DB: db }, stdio: "ignore" });
const base = `http://localhost:${port}`;
for (let i = 0; i < 60; i++) { try { if ((await fetch(base)).ok) break; } catch {} await new Promise((r) => setTimeout(r, 500)); }
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1200, height: 1000 } });
try {
  await page.goto(`${base}/c/${campaignId}/review`);
  console.log("review note:", await page.getByRole("note").innerText());
  await page.goto(`${base}/c/${campaignId}/story`);
  await page.screenshot({ path: `${out}/story-before.png`, fullPage: true });
  await page.getByRole("button", { name: "Approve recap" }).click();
  await page.getByText("Approved", { exact: true }).waitFor();
  await page.reload();
  console.log("status after approve:", await page.getByText("Approved", { exact: true }).count());
  await page.screenshot({ path: `${out}/story-after.png`, fullPage: true });
  await page.goto(`${base}/c/${campaignId}/voice`);
  await page.getByRole("button", { name: "Pin" }).first().click();
  await page.getByText("Pinned. It comes back").waitFor();
  await page.getByText("Add a favorite").click();
  await page.getByLabel(/Paste a passage/).fill("Smoke, then quiet.");
  await page.getByRole("button", { name: "Save favorite" }).click();
  await page.getByText("Favorite saved.").waitFor();
  await page.reload();
  await page.locator("#passages").screenshot({ path: `${out}/voice.png` });
  const listed = await page.locator('[aria-label="Favorite passages"] blockquote').count();
  console.log("favorites listed:", listed);
  if (listed !== 3) throw new Error(`expected 3 favorites, saw ${listed}`);
  console.log(`ok (screenshots in ${out})`);
} finally {
  await browser.close();
  web.kill();
}
