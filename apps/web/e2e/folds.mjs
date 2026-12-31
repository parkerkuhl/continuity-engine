// Folding chapters and scenes on Timeline and Story so far, in a browser, on the long evaluation campaign (3 chapters).
// Build mcp and web first. Usage: node e2e/folds.mjs [screenshot folder]
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { seedLong } from "../../../eval/long/history.mjs";
const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const tmp = mkdtempSync(join(tmpdir(), "ce-folds-"));
const out = process.argv[2] ?? tmp;
const db = join(tmp, "e2e.db");
const seeded = await seedLong(db);
const campaignId = seeded.campaignId ?? seeded.campaign_id;

const port = 3196;
const base = `http://localhost:${port}/c/${campaignId}`;
const web = spawn("node_modules/.bin/next", ["start", "-p", String(port)], { env: { ...process.env, CONTINUITY_DB: db }, stdio: "ignore" });
for (let i = 0; i < 60; i++) { try { if ((await fetch(base)).ok) break; } catch {} await new Promise((r) => setTimeout(r, 500)); }
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1200, height: 900 }, deviceScaleFactor: 2 });
page.setDefaultTimeout(8000);
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
const isOpen = (sel) => page.locator(sel).evaluate((d) => d.open);
const height = () => page.evaluate(() => document.documentElement.scrollHeight);
const expect = (ok, what) => { if (!ok) throw new Error(what); console.log("ok:", what); };
try {
  for (const screen of ["story", "timeline"]) {
    await page.goto(`${base}/${screen}`, { waitUntil: "networkidle" });
    expect(!(await isOpen("#ch-1")) && !(await isOpen("#ch-2")) && (await isOpen("#ch-3")), `${screen}: only the latest chapter starts open`);
    await page.screenshot({ path: `${out}/${screen}.png` });
    const folded = await height();
    await page.getByRole("button", { name: "Expand all" }).click();
    expect(await page.evaluate(() => [...document.querySelectorAll("details[data-fold]")].every((d) => d.open)), `${screen}: Expand all opens everything`);
    console.log(`${screen} height: ${folded} folded, ${await height()} expanded`);
    await page.getByRole("button", { name: "Collapse all" }).click();
    expect(!(await isOpen("#ch-1")) && !(await isOpen("#ch-3")), `${screen}: Collapse all folds the chapters`);
    await page.screenshot({ path: `${out}/${screen}-collapsed.png` });

    await page.locator("#ch-1 > summary").focus();
    await page.keyboard.press("Enter");
    expect(await isOpen("#ch-1"), `${screen}: the keyboard opens a chapter`);
    await page.waitForTimeout(11_000);
    expect((await isOpen("#ch-1")) && !(await isOpen("#ch-3")), `${screen}: an auto-refresh leaves chapters as they were`);
    await page.locator(`a[href="/c/${campaignId}/cast"]:visible`).first().click();
    await page.waitForURL("**/cast");
    await page.goBack();
    await page.locator("#ch-1").waitFor();
    expect((await isOpen("#ch-1")) && !(await isOpen("#ch-3")), `${screen}: Back finds the chapters as they were left`);

    await page.goto(`${base}/cast`);
    await page.goto(`${base}/${screen}#ch-2`, { waitUntil: "networkidle" });
    expect((await isOpen("#ch-2")) && (await page.locator("#ch-2").evaluate((d) => Math.abs(d.getBoundingClientRect().top - 88) < 30)), `${screen}: a link to a chapter opens it and scrolls to it`);
    const printed = await page.evaluate(() => {
      const all = () => [...document.querySelectorAll("details[data-fold]")].map((d) => d.open);
      const before = all().join();
      window.dispatchEvent(new Event("beforeprint"));
      const during = all().every(Boolean);
      window.dispatchEvent(new Event("afterprint"));
      return during && all().join() === before;
    });
    expect(printed, `${screen}: printing opens every chapter, then puts them back`);
  }
  const jump = page.getByRole("link", { name: /^Latest scene/ });
  const latest = await jump.getAttribute("href");
  for (const round of ["first", "second"]) {
    await page.getByRole("button", { name: "Collapse all" }).click();
    await jump.click();
    expect((await isOpen(latest)) && (await isOpen("#ch-3")) && (await page.locator(latest).evaluate((d) => { const r = d.getBoundingClientRect(); return r.top >= 0 && r.top < innerHeight; })), `timeline: Latest scene opens its chapter and scene (${round} click)`);
    await page.evaluate(() => scrollTo(0, 0));
  }
  const phone = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
  await phone.goto(`${base}/timeline`, { waitUntil: "networkidle" });
  expect(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "timeline: fits a phone");
  await phone.screenshot({ path: `${out}/timeline-phone.png` });
  expect(errors.length === 0, `no browser errors ${errors.join(" | ")}`);
  console.log(`screenshots in ${out}`);
} finally {
  await browser.close();
  web.kill();
}
