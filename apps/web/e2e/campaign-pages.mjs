// Threads, Rulings and Voice as their own pages, GM health's folded checks, and the page queue folded by type, in a browser.
// Build mcp and web first. Usage: node e2e/campaign-pages.mjs [screenshot folder]
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { seedLong } from "../../../eval/long/history.mjs";
const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const tmp = mkdtempSync(join(tmpdir(), "ce-camp-"));
const out = process.argv[2] ?? tmp;
const db = join(tmp, "e2e.db");
const seeded = await seedLong(db);
const campaignId = seeded.campaignId ?? seeded.campaign_id;

// A second world with eight drafted pages of three types waiting for review.
const client = new Client({ name: "e2e", version: "0" });
await client.connect(new StdioClientTransport({ command: process.execPath, args: ["../mcp/dist/bin/server.js"], env: { ...process.env, CONTINUITY_DB: db }, stderr: "ignore" }));
const call = async (name, args) => {
  const r = await client.callTool({ name, arguments: args });
  if (r.isError) throw new Error(`${name}: ${r.content[0].text}`);
  return r.content.map((c) => c.text).join("\n");
};
const worldId = /[0-9a-f]{8}-[0-9a-f-]{27}/.exec(await call("create_world", { name: "Drafts", pitch: "Pages to review.", depth: "compact", approval_mode: "review" }))[0];
for (const [type, names] of [["character", ["Ada", "Bram", "Cleo"]], ["place", ["Dock", "Elm Row", "Fort"]], ["concept", ["Guild law", "Harvest"]]])
  for (const name of names) await call("create_entity", { world_id: worldId, type, name, source: "invention", summary: `${name}, drafted.` });
await client.close();

const port = 3198;
const root = `http://localhost:${port}`;
const base = `${root}/c/${campaignId}`;
const web = spawn("node_modules/.bin/next", ["start", "-p", String(port)], { env: { ...process.env, CONTINUITY_DB: db }, stdio: "ignore" });
for (let i = 0; i < 60; i++) { try { if ((await fetch(base)).ok) break; } catch {} await new Promise((r) => setTimeout(r, 500)); }
const browser = await chromium.launch();
const errors = [];
const expect = (ok, what) => { if (!ok) throw new Error(what); console.log("ok:", what); };
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 900 }, deviceScaleFactor: 2 });
  page.setDefaultTimeout(8000);
  page.on("pageerror", (e) => errors.push(String(e)));
  const main = page.locator("main");
  const nav = async (name) => { await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name }).click(); await main.getByRole("heading", { level: 1, name: String(name).replace(/\W/g, "") }).waitFor(); };

  await page.goto(base, { waitUntil: "networkidle" });
  expect((await main.getByRole("heading", { name: /^(Open threads|Rulings|Voice)$/ }).count()) === 0, "settings no longer carries threads, rulings or voice");
  await page.screenshot({ path: `${out}/settings.png`, fullPage: true });

  await nav(/^Threads/);
  expect((await main.locator("li:visible").count()) === 4, "Threads lists the open threads");
  await main.locator("summary", { hasText: "Resolved" }).click();
  await main.getByText("A knighthood if the city falls").waitFor({ state: "visible" });
  expect(true, "resolved threads can be read");
  await page.screenshot({ path: `${out}/threads.png` });

  await nav(/^Rulings/);
  await main.getByRole("button", { name: "Retire" }).first().click();
  await main.getByText("Retired (1)").waitFor();
  expect(true, "a ruling can be retired on the Rulings page");
  await main.getByText("Retired (1)").click();
  await main.getByRole("button", { name: "Bring back" }).click();
  await main.getByRole("button", { name: "Retire" }).first().waitFor();

  await nav(/^Voice/);
  await main.getByText("Edit voice").click();
  await main.getByRole("textbox", { name: /Sample/ }).fill("Snow fell, and nobody counted it.");
  await main.getByRole("button", { name: "Save voice" }).click();
  await main.locator("blockquote", { hasText: "Snow fell, and nobody counted it." }).waitFor();
  expect(true, "the voice sample can be edited on the Voice page");
  await page.screenshot({ path: `${out}/voice.png`, fullPage: true });

  await page.getByRole("switch", { name: "GM spoilers" }).click();
  await page.locator('[aria-label="GM spoilers"][aria-checked="true"]').waitFor();
  await page.goto(`${base}/health`, { waitUntil: "networkidle" });
  expect(await main.getByRole("region", { name: "Threads gone quiet" }).isVisible(), "GM health shows what needs work");
  expect(!(await main.locator('section[aria-label="Unlogged scene"]').isVisible()), "GM health folds what is fine");
  await page.screenshot({ path: `${out}/health.png`, fullPage: true });
  await main.locator("summary", { hasText: "fine" }).click();
  await main.locator('section[aria-label="Unlogged scene"]').waitFor({ state: "visible" });

  await page.goto(`${root}/w/${worldId}/review`, { waitUntil: "networkidle" });
  expect((await main.locator("details[data-fold]").evaluateAll((ds) => ds.map((d) => d.open).join())) === "true,false,false", "the world queue folds by type, the first open");
  await page.screenshot({ path: `${out}/world-review.png`, fullPage: true });
  await main.locator("summary", { hasText: "Places" }).click();
  await main.getByRole("button", { name: "Approve these 3 places" }).click();
  await main.locator("summary", { hasText: "Places" }).waitFor({ state: "detached" });
  await main.getByText("5 pages the GM drafted.").waitFor();
  expect(true, "approving a type approves only that type");

  const phone = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
  await phone.goto(base, { waitUntil: "networkidle" });
  await phone.getByRole("switch", { name: "GM spoilers" }).click();
  await phone.locator('[aria-label="GM spoilers"][aria-checked="true"]').waitFor();
  for (const path of ["", "/threads", "/rulings", "/voice", "/health"]) {
    await phone.goto(`${base}${path}`, { waitUntil: "networkidle" });
    const m = await phone.evaluate(() => ({ fits: document.documentElement.scrollWidth <= innerWidth, screens: (document.documentElement.scrollHeight / innerHeight).toFixed(1) }));
    expect(m.fits, `${path || "/settings"} fits a phone (${m.screens} screens)`);
  }
  expect(errors.length === 0, `no browser errors ${errors.join(" | ")}`);
  console.log(`screenshots in ${out}`);
} finally {
  await browser.close();
  web.kill();
}
