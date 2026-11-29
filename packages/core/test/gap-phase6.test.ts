// Gap list Phase 6 (SPEC "Web app screens" Glossary, `get_context` glossary terms, Phase 0 import from other tools).
import { describe, expect, it } from "vitest";
import { RulesEngine, WebViews, convertObsidian, glossaryTerms, isMarkdownFolder, sortTerms, splitBody, termsNamedIn } from "../src";
import { USER, seed, setup } from "./helpers";

const GLOSSARY = [
  { heading: "Curses and oaths", bodyMd: "- *By the Black Wall*: a Volantene oath, sworn by the old blood.\n- **Seven hells**: a Westerosi curse." },
  { heading: "Forms of address", bodyMd: "### Triarch\nOne of the three rulers of Volantis.\nChosen each year.\n\n### Ser\nA knight's title." },
  { heading: "Slang", bodyMd: "### Street words\n- Goldcloak: a man of the Golden Company.\n- **tiger** — a war-party Volantene.\n\n```\n- **Not a term**: inside a fence\n```" },
  { heading: "Hidden words", bodyMd: "- **The Long Bridge rite**: a secret oath of the slave-priests.", visibility: "secret" as const },
];

async function game() {
  const base = await setup();
  const pages = await seed(base.storage, base.world.id);
  // The seed already has a Glossary page with an Oaths section.
  const glossary = (await base.storage.getEntityBySlug(base.world.id, "glossary"))!;
  for (const sec of GLOSSARY) await base.storage.addSection(glossary.id, sec, USER);
  const campaign = await base.storage.createCampaign({ worldId: base.world.id, ownerId: base.user.id, name: "Run 1", approvalMode: "autopilot" }, USER);
  const engine = new RulesEngine(base.storage);
  const views = new WebViews(engine);
  const opened = await engine.openCampaign(campaign.id);
  if (!opened.ok) throw new Error(opened.refusal.message);
  const sessionId = opened.value.session.id;
  await engine.createEntity({ worldId: base.world.id, campaignId: campaign.id, type: "character", name: "Marro", source: "ruling", summary: "The PC." });
  await engine.updateCampaign({ sessionId, pcSheet: { name: "Marro" } });
  const scope = async (spoilers = false) => ({ ...(await views.scope({ worldId: base.world.id, campaignId: campaign.id }))!, spoilers });
  return { ...base, ...pages, campaign, engine, views, scope, sessionId };
}

describe("Glossary", () => {
  it("reads terms from list lines and ### headings, by section, and skips code fences", () => {
    const terms = glossaryTerms(GLOSSARY.map((s, i) => ({ id: `s${i}`, visibility: "public", ...s })));
    expect(terms.map((t) => [t.term, t.category])).toEqual([
      ["By the Black Wall", "Curses and oaths"],
      ["Seven hells", "Curses and oaths"],
      ["Triarch", "Forms of address"],
      ["Ser", "Forms of address"],
      ["Goldcloak", "Slang › Street words"],
      ["tiger", "Slang › Street words"],
      ["The Long Bridge rite", "Hidden words"],
    ]);
    expect(terms[2]!.definition).toBe("One of the three rulers of Volantis.\nChosen each year.");
    expect(sortTerms(terms).map((t) => t.term)).toEqual(["By the Black Wall", "Goldcloak", "The Long Bridge rite", "Ser", "Seven hells", "tiger", "Triarch"]);
    expect(termsNamedIn(terms, ["The triarch's men swore by the black wall.", "Sergeant"]).map((t) => t.term)).toEqual(["By the Black Wall", "Triarch"]);
  });

  it("get_context returns the terms named in what it hands the GM", async () => {
    const g = await game();
    await g.engine.editEntity({ worldId: g.world.id, entity: "volantis", summary: "The oldest Free City, ruled by a Triarch." });
    const ctx = await g.engine.getContext({ sessionId: g.sessionId, present: ["Rickard Snow"], place: "Volantis" });
    expect(ctx.ok && ctx.value.glossary.map((t) => t.term)).toEqual(["Triarch"]);
  });

  it("the screen lists terms A to Z and follows the player view", async () => {
    const g = await game();
    const player = await g.views.glossary(await g.scope());
    expect(player.page?.slug).toBe("glossary");
    expect(player.terms.map((t) => t.term)).not.toContain("The Long Bridge rite");
    expect(player.hidden).toBe(1);
    const gm = await g.views.glossary(await g.scope(true));
    expect(gm.terms.map((t) => t.term)).toContain("The Long Bridge rite");
  });
});

describe("Obsidian import", () => {
  const vault = new Map<string, string>([
    ["Lantern Coast/.obsidian/app.json", "{}"],
    ["Lantern Coast/Places/Places.md", "# Places\nThe coast and its towns."],
    ["Lantern Coast/Places/Saltmere/Saltmere.md", "---\naliases: [The Mere]\ntags: [city]\n---\nA fishing city on stilts.\n\n## History\nFounded by smugglers.\n### The flood\nHalf of it drowned.\n\n## Districts\n- [[The Stilts]]\n- [[Dry Ward|the dry quarter]]\n\n![[map.png]]"],
    ["Lantern Coast/Places/Saltmere/The Stilts.md", "The poorest district. Home of [[Wren Hollis]]."],
    ["Lantern Coast/People/Wren Hollis.md", "---\nparent: \"[[Saltmere]]\"\nsecret: true\n---\n# Wren Hollis\nA lamplighter with a smuggler's past.\n\n# Wants\nTo leave the coast.\n\n# Summary\nShort version."],
    ["Lantern Coast/Lore/Glossary.md", "## Oaths\n- **By the lamp**: an oath of lamplighters."],
  ]);

  it("splits a body into a summary and sections at its top heading level", () => {
    const s = splitBody("Wren", "# Wren\nFirst paragraph.\n\nMore intro.\n\n# Wants\nOut.\n## Soon\nNow.");
    expect(s.summary).toBe("First paragraph.");
    expect(s.sections).toEqual([
      { heading: "Overview", bodyMd: "More intro." },
      { heading: "Wants", bodyMd: "Out.\n### Soon\nNow." },
    ]);
  });

  it("converts a vault to a world whose pages wait for approval, with types, parents and links kept", async () => {
    expect(isMarkdownFolder([...vault.keys()])).toBe(true);
    const c = convertObsidian(vault);
    expect([...c.files.keys()].sort()).toEqual([
      "worlds/lantern-coast/00-load-guide.md",
      "worlds/lantern-coast/characters/wren-hollis.md",
      "worlds/lantern-coast/glossary.md",
      "worlds/lantern-coast/places/places.md",
      "worlds/lantern-coast/places/saltmere.md",
      "worlds/lantern-coast/places/the-stilts.md",
    ]);
    const saltmere = c.files.get("worlds/lantern-coast/places/saltmere.md")!;
    expect(saltmere).toMatch(/^aliases: \[The Mere\]$/m);
    expect(saltmere).toMatch(/^status: proposed$/m);
    expect(saltmere).toMatch(/^parent: places$/m);
    expect(saltmere).toContain("### The flood");
    expect(saltmere).toContain("[[Dry Ward|the dry quarter]]");
    expect(saltmere).not.toContain("map.png");

    const g = await game();
    const world = await g.engine.importWorld(c.files);
    expect(world.ok).toBe(true);
    if (!world.ok) return;
    const pages = await g.storage.listEntities(world.value.id);
    expect(pages.every((p) => p.status === "proposed" && p.source === "canon")).toBe(true);
    const by = (slug: string) => pages.find((p) => p.slug === slug)!;
    expect(by("the-stilts").parentId).toBe(by("saltmere").id);
    expect(by("wren-hollis").parentId).toBe(by("saltmere").id);
    expect(by("wren-hollis").summary).toBe("A lamplighter with a smuggler's past.");
    const wren = (await g.storage.getPage(by("wren-hollis").id, { campaignId: null }))!;
    expect(wren.sections.map((s) => [s.heading, s.visibility])).toEqual([["Wants", "secret"], ["Summary notes", "secret"]]);
    expect(glossaryTerms((await g.storage.getPage(by("glossary").id, { campaignId: null }))!.sections).map((t) => t.term)).toEqual(["By the lamp"]);
  });
});
