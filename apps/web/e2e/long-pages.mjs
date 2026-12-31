// Long wiki pages in a browser, on the long evaluation campaign (3 chapters): a character's appearances, updates and
// knowledge fold by chapter, wiki types fold, and nothing scrolls sideways on a phone.
// Build mcp and web first. Usage: node e2e/long-pages.mjs [screenshot folder]
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { seedLong } from "../../../eval/long/history.mjs";
const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const tmp = mkdtempSync(join(tmpdir(), "ce-long-"));
const out = process.argv[2] ?? tmp;
const db = join(tmp, "e2e.db");
const seeded = await seedLong(db);
const campaignId = seeded.campaignId ?? seeded.campaign_id;

const port = 3197;
const base = `http://localhost:${port}/c/${campaignId}`;
const web = spawn("node_modules/.bin/next", ["start", "-p", String(port)], { env: { ...process.env, CONTINUITY_DB: db }, stdio: "ignore" });
for (let i = 0; i < 60; i++) { try { if ((await fetch(base)).ok) break; } catch {} await new Promise((r) => setTimeout(r, 500)); }
const browser = await chromium.launch();
const errors = [];
const open = async (viewport) => {
  const page = await browser.newPage({ viewport, deviceScaleFactor: 2 });
  page.setDefaultTimeout(8000);
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto(`${base}/cast`, { waitUntil: "networkidle" });
  await page.getByRole("switch", { name: "GM spoilers" }).click();
  await page.locator('[aria-label="GM spoilers"][aria-checked="true"]').waitFor();
  return page;
};
const expect = (ok, what) => { if (!ok) throw new Error(what); console.log("ok:", what); };
const states = (page) => page.locator("details[data-fold]").evaluateAll((ds) => ds.map((d) => d.open));
const screens = (page) => page.evaluate(() => (document.documentElement.scrollHeight / innerHeight).toFixed(1));
try {
  const page = await open({ width: 1200, height: 900 });
  await page.goto(`${base}/e/marro`, { waitUntil: "networkidle" });
  const seen = page.locator("section", { has: page.getByRole("heading", { name: "Appearances" }) }).last();
  expect((await seen.locator("li:visible").count()) === 5, "a character page lists the five latest appearances");
  await seen.locator("summary", { hasText: "Chapter 2" }).click();
  expect((await seen.locator("li:visible").count()) > 5, "an older chapter's appearances open on a click");
  await seen.locator("summary", { hasText: "Chapter 2" }).click();
  await page.screenshot({ path: `${out}/character.png`, fullPage: true });
  console.log("character page screens:", await screens(page));

  await page.goto(`${base}/e/marro?tab=updates`, { waitUntil: "networkidle" });
  const s = await states(page);
  expect(s.length === 3 && s[0] && !s[1] && !s[2], "updates fold by chapter, the newest open");
  await page.screenshot({ path: `${out}/updates.png`, fullPage: true });
  const old = await page.locator('li[id^="u-"]').last().getAttribute("id");
  await page.goto(`${base}/cast`);
  await page.goto(`${base}/e/marro?tab=updates#${old}`, { waitUntil: "networkidle" });
  expect(await page.locator(`#${old}`).evaluate((e) => { const r = e.getBoundingClientRect(); return r.height > 0 && r.top >= 0 && r.top < innerHeight; }), "a link to an old update opens its chapter");
  await page.goto(`${base}/e/marro?tab=knows`, { waitUntil: "networkidle" });
  expect((await states(page)).filter(Boolean).length === 1, "what a character knows folds by chapter too");

  await page.goto(`${base}/wiki`, { waitUntil: "networkidle" });
  expect((await states(page)).every(Boolean), "wiki types start open");
  await page.getByRole("button", { name: "Collapse all" }).click();
  expect(!(await states(page)).some(Boolean), "Collapse all folds every wiki type");
  await page.locator('main form[role="search"] input[name="q"]').fill("Hesse");
  await page.locator('main form[role="search"]').evaluate((f) => f.requestSubmit());
  await page.waitForURL(/q=Hesse/);
  await page.locator("main").getByRole("link", { name: /Hesse/ }).first().waitFor({ state: "visible" });
  expect((await states(page)).every(Boolean), "a search opens the types it finds pages in");

  await page.goto(`${base}/e/hesse`, { waitUntil: "networkidle" });
  const link = page.locator(".hovercard-wrap > a").first();
  expect(!(await page.locator(".hovercard").first().isVisible()), "hover cards start closed");
  await link.hover();
  await page.locator(".hovercard-wrap:hover .hovercard").waitFor({ state: "visible" });
  expect(true, "a hover card still opens on hover");

  const phone = await open({ width: 390, height: 844 });
  for (const path of ["wiki", "story", "timeline", "cast", "e/marro", "e/hesse", "e/rickard-snow"]) {
    await phone.goto(`${base}/${path}`, { waitUntil: "networkidle" });
    expect(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${path} fits a phone (${await screens(phone)} screens)`);
    if (path === "wiki" || path === "e/marro") await phone.screenshot({ path: `${out}/${path.replace("/", "-")}-phone.png`, fullPage: path !== "wiki" });
  }
  expect(errors.length === 0, `no browser errors ${errors.join(" | ")}`);
  console.log(`screenshots in ${out}`);
} finally {
  await browser.close();
  web.kill();
}
