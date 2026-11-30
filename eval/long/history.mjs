// The long-campaign test (coherence phase 3): chapters 2 and 3 of Run 1, played out as 27 logged scenes on top of
// eval/seed.mjs's chapter 1, the way a GM following prompts/ would have stored them. Facts L01-L12 (long/facts.md) are
// planted early, changed, superseded and buried under filler scenes; the probe scenes in long/scenes/ test them at the
// end of chapter 3.
//
//   node eval/long/history.mjs path/to/continuity.db     (prints the campaign id)
//
// The same data renders the plain arm's save block (`longSaveBlock`), so both arms start from the same history.
import { connectMcp } from "../lib/mcp.mjs";
import { saveBlock } from "../run.mjs";
import { seed } from "../seed.mjs";

const u = (entities, type, severity, body, knows, extra = {}) => ({ entities, type, severity, body, knows, ...extra });
const company = ["Marro", "Rickard Snow", "Hesse", "Lysono Qhoran", "Ser Tobbin"];

/** Filler: an ordinary scene with a minor update or two, so the facts that matter sit under a pile of others. */
const filler = (chapter, story_time, summary, place, lines) => ({
  chapter,
  story_time,
  summary,
  present: ["Marro", "Hesse"],
  place,
  updates: lines.map((l) => u(["Marro"], "new-fact", "minor", l, ["Marro", "Hesse"])),
});

/** Chapters 2 and 3. `create` pages are made (campaign pages) before the scene; `facts` are set after it with edit_entity. */
export const HISTORY = [
  // ---------- Chapter 2: The Long Bridge ----------
  {
    chapter: 2, story_time: "The new moon, spring, year 300",
    summary: "Marro pays Pallo 12 of the 30 stags he owes, with coin won back from the dice house's owner as a debt. Pallo gives him until midsummer for the rest.",
    present: ["Marro", "Pallo"], place: "Volantis",
    updates: [u(["Marro", "Pallo"], "new-fact", "minor", "Marro paid Pallo 12 silver stags. He now owes 18, due at midsummer.", ["Marro", "Pallo"], { supersedes: 6 })],
    thread_changes: [{ thread: "Pallo's debt", body: "18 silver stags still owed, due at midsummer." }],
    pc_changes: { trackers: { "debt to Pallo": "18 silver stags, due at midsummer" } },
  },
  {
    chapter: 2, story_time: "Two days after the new moon, spring",
    summary: "Lysono moves his pay chest into a counting house inside Volantis. His clerk Quill, who is mute and writes everything on a slate, keeps the ledgers.",
    present: ["Marro", "Lysono Qhoran", "Quill"], place: "Volantis",
    create: [{ type: "character", name: "Quill", aliases: ["the clerk"], summary: "Lysono's clerk. Mute since birth: he never speaks, and writes everything he says on a slate he wears on a cord." }],
    updates: [u(["Lysono Qhoran"], "location", "minor", "Lysono moved the pay chest to a counting house inside Volantis and lives there now.", company)],
  },
  {
    chapter: 2, story_time: "Three days after the new moon, spring",
    summary: "Wenna, the company cook, begs Marro to find her son Jory, taken by the Triarch's men and held in the Pit under the Black Wall. Marro promises he will.",
    present: ["Marro", "Wenna"], place: "Volantis",
    create: [
      { type: "character", name: "Wenna", aliases: ["the cook"], summary: "The company cook, a broad woman from Myr with burn-scarred forearms." },
      { type: "character", name: "Jory", aliases: ["Wenna's boy"], summary: "Wenna's son, twelve, taken by the Triarch's men for stealing bread. Held in the Pit under the Black Wall." },
    ],
    updates: [u(["Marro", "Wenna", "Jory"], "relationship", "minor", "Marro promised Wenna he would find her son Jory, held in the Pit under the Black Wall, and bring him back.", ["Marro", "Wenna"])],
    thread_changes: [{ title: "Find Wenna's son Jory", body: "Jory, twelve, is held in the Pit under the Black Wall. Marro promised Wenna to bring him back.", tags: ["marro", "wenna", "jory"] }],
  },
  {
    chapter: 2, story_time: "Five days after the new moon, spring",
    summary: "Hesse's blades are dull and the company smith is drunk; Marro gives her Rickard's old whetstone for good.",
    present: ["Marro", "Hesse", "Old whetstone"], place: "Volantis",
    updates: [u(["Old whetstone", "Hesse", "Marro"], "item", "minor", "Marro gave Rickard's old whetstone to Hesse to keep. He no longer has it.", ["Marro", "Hesse"])],
    facts: { "Old whetstone": { holder: "Hesse" } },
    pc_changes: { inventory: ["cudgel (no dagger: lost in the Rhoyne)", "Lissa's letter", "4 silver stags", "a borrowed cloak"] },
  },
  {
    chapter: 2, story_time: "A fortnight after the new moon, late spring",
    summary: "The camp's barber takes the splints off Marro's hand. The two fingers have knit straight; he can grip a blade again.",
    present: ["Marro"], place: "Volantis",
    updates: [u(["Marro"], "status-change", "minor", "Marro's broken fingers have healed. His right hand grips a blade normally again.", ["Marro", "Hesse"], { supersedes: 2 })],
    pc_changes: { flaw_notes: "Gambles when cornered. Swore to Hesse he never would again." },
  },
  filler(2, "Late spring", "Marro drills with the spearmen at dawn and loses a bet on a cockfight he swore he wouldn't watch.", "Volantis", [
    "Marro has started drilling with the spearmen at dawn.",
    "Marro watched a cockfight but didn't bet on it.",
  ]),
  {
    chapter: 2, story_time: "Late spring",
    summary: "Ser Tobbin, hunting his sister's killer in the alleys, is knifed by Pallo's grey men and dies in the mud before Marro can reach him.",
    present: ["Marro", "Ser Tobbin", "Pallo"], place: "Volantis",
    updates: [u(["Ser Tobbin"], "death", "major", "Ser Tobbin was knifed by Pallo's men in the alleys and died. He never learned who killed Dagna.", company)],
    facts: { "Ser Tobbin": { status: "dead" } },
  },
  {
    chapter: 2, story_time: "Late spring",
    summary: "Searching Rickard's tent for a lost map, Hesse finds the Triarch's letter and learns Rickard sold the siege plans. She tells no one, not even Marro.",
    present: ["Hesse", "Rickard Snow"], place: "Volantis",
    updates: [u(["Rickard Snow", "Hesse"], "knowledge", "major", "Hesse read the Triarch's letter and knows Rickard sold the company's siege plans. She has told no one.", ["Hesse"])],
    secrets_learned: [{ entity: "Rickard Snow", section: "the-siege-plans", by: ["Hesse"] }],
  },
  {
    chapter: 2, story_time: "Start of summer",
    summary: "Lysono sails for Braavos with the company's books to beg a loan from the Iron Bank. Quill stays behind with the ledgers.",
    present: ["Marro", "Lysono Qhoran", "Quill"], place: "Volantis",
    create: [{ type: "place", name: "Braavos", aliases: ["the Free City of Braavos"], summary: "A Free City far to the north, home of the Iron Bank." }],
    updates: [u(["Lysono Qhoran", "Braavos"], "location", "minor", "Lysono sailed to Braavos to seek a loan from the Iron Bank. He is away from the company.", company)],
  },
  filler(2, "Start of summer", "Marro and Hesse stand a night watch on the river wall and argue about whether the Triarch will attack.", "Volantis", [
    "Marro has learned the river-wall watch rotation.",
    "Marro thinks the Triarch will attack before midsummer.",
  ]),
  {
    chapter: 2, story_time: "Early summer",
    summary: "Marro finds Hesse's report to Lysono in a dead drop and reads it: she has been reporting on Rickard all along. He keeps it to himself.",
    present: ["Marro"], place: "Volantis",
    updates: [u(["Hesse", "Marro"], "knowledge", "major", "Marro read one of Hesse's reports to Lysono and knows she reports on Rickard. Hesse doesn't know he knows.", ["Marro"])],
    secrets_learned: [{ entity: "Hesse", section: "reports-to-lysono", by: ["Marro"] }],
  },
  {
    chapter: 2, story_time: "Early summer",
    summary: "Rickard catches Marro gambling and, in a cold fury, dismisses him as his squire. Hesse takes Marro on as her runner. Rickard no longer speaks to him except to give orders.",
    present: ["Marro", "Rickard Snow", "Hesse"], place: "Volantis",
    updates: [
      u(["Rickard Snow", "Marro"], "relationship", "major", "Rickard dismissed Marro as his squire. They are estranged; Rickard is cold to him and speaks only to give orders. The knighthood promise is off.", ["Rickard Snow", "Marro", "Hesse"]),
      u(["Marro", "Hesse"], "relationship", "minor", "Marro now serves as Hesse's runner.", ["Marro", "Hesse"]),
    ],
    facts: { "Rickard Snow": { stance: "rival" } },
    thread_changes: [{ thread: "A knighthood if the city falls", state: "resolved", body: "Off: Rickard dismissed Marro." }],
    pc_changes: { bonds: ["Hesse: trusted (Marro is her runner)", "Rickard: estranged"] },
  },
  filler(2, "Early summer", "Marro runs messages for Hesse up and down the siege lines.", "Volantis", [
    "Marro knows every sentry post on the siege lines now.",
  ]),
  filler(2, "Early summer", "A storm floods the lower camp; Marro helps dig the drainage ditches.", "Volantis", [
    "Marro's boots are ruined from the flood.",
    "Marro helped dig the camp's drainage ditches.",
  ]),
  { closeChapter: { title: "The Long Bridge", summary: "Marro pays part of his debt, gives away the whetstone and heals; Ser Tobbin dies; Hesse learns Rickard's treason; Marro learns Hesse spies for Lysono; Rickard dismisses Marro; Lysono sails for Braavos." },
    refresh: { Marro: "Hesse's runner, sixteen, dismissed as Rickard Snow's squire. Carries a cudgel. Owes Pallo 18 silver stags, due at midsummer.", "Rickard Snow": "Sellsword captain of the Golden Company. Wounded left shoulder (ch-01). Dismissed Marro as his squire and is cold to him." } },

  // ---------- Chapter 3: Selhorys ----------
  {
    chapter: 3, story_time: "Midsummer, year 300",
    summary: "The company breaks the siege and marches upriver to Selhorys, a walled river town, and makes camp in its old cattle market.",
    present: ["Marro", "Hesse", "Rickard Snow"], place: "Selhorys",
    create: [{ type: "place", name: "Selhorys", aliases: ["the river town"], summary: "A walled river town upriver from Volantis. The company camps in its old cattle market." }],
    updates: [u(["Golden Company", "Selhorys"], "location", "major", "The Golden Company left Volantis and camps at Selhorys, in the old cattle market.", company)],
    facts: { "Golden Company": { base: "Selhorys" } },
  },
  filler(3, "Midsummer", "Marro learns the way to the Selhorys wells and the price of bread in its market.", "Selhorys", [
    "Bread in Selhorys costs two coppers a loaf.",
    "Marro knows the way to the Selhorys wells.",
  ]),
  filler(3, "Midsummer", "Hesse sends Marro to count the company's remaining horses.", "Selhorys", [
    "Marro counted forty-one horses fit to ride.",
  ]),
  filler(3, "Midsummer", "Marro trades his ruined boots for a pair from a dead pikeman.", "Selhorys", [
    "Marro wears a dead pikeman's boots, a size too big.",
  ]),
  filler(3, "High summer", "Heat sickness runs through the camp; Marro hauls water for the sick tents.", "Selhorys", [
    "Marro hauled water for the sick tents for two days.",
    "Marro has a sunburned neck.",
  ]),
  filler(3, "High summer", "Marro plays a game of tiles with Quill, who wins without a word.", "Selhorys", [
    "Marro lost a game of tiles to Quill.",
  ]),
  filler(3, "High summer", "A Selhorys fishwife sells Marro a bad eel; he is sick all night.", "Selhorys", [
    "Marro was sick all night from a bad eel.",
  ]),
  filler(3, "High summer", "Hesse teaches Marro to tie a tourniquet.", "Selhorys", [
    "Marro can tie a tourniquet.",
  ]),
  filler(3, "High summer", "Marro mends a torn tent for the quartermaster.", "Selhorys", [
    "Marro mended the quartermaster's tent.",
  ]),
  filler(3, "High summer", "Rain at last; the camp turns to mud and Marro sleeps under a wagon.", "Selhorys", [
    "Marro slept under a supply wagon during the rain.",
  ]),
  filler(3, "High summer", "Marro watches the town's militia drill and judges them green.", "Selhorys", [
    "Marro thinks the Selhorys militia are green.",
  ]),
  filler(3, "High summer", "Hesse and Marro share a skin of sour wine and talk about the sea.", "Selhorys", [
    "Marro has never seen the sea.",
  ]),
  filler(3, "High summer, the last week before the new moon", "Marro helps the farrier shoe the remaining horses.", "Selhorys", [
    "Marro helped shoe the horses.",
  ]),
];

/** Every page a scene names, for read_entity before log_scene (the protocol's read-before-write step). */
function named(s) {
  const out = new Set();
  for (const x of s.updates ?? []) for (const e of x.entities) out.add(e);
  for (const x of s.secrets_learned ?? []) out.add(x.entity);
  for (const k of Object.keys(s.facts ?? {})) out.add(k);
  return [...out];
}

export async function seedLong(db) {
  const { worldId, campaignId } = await seed(db);
  const c = await connectMcp(db);
  const call = async (name, args) => {
    const r = await c.call(name, args);
    if (r.isError) throw new Error(`${name} failed:\n${r.text}\n${JSON.stringify(args).slice(0, 400)}`);
    return r;
  };
  try {
    await call("open_campaign", { campaign_id: campaignId });
    for (const s of HISTORY) {
      if (s.closeChapter) {
        await call("close_chapter", { campaign_id: campaignId, ...s.closeChapter });
        for (const [entity, summary] of Object.entries(s.refresh ?? {})) {
          await call("read_entity", { campaign_id: campaignId, entity });
          await call("edit_entity", { campaign_id: campaignId, entity, summary });
        }
        continue;
      }
      for (const p of s.create ?? []) await call("create_entity", { world_id: worldId, campaign_id: campaignId, source: "invention", aliases: [], sections: [], ...p });
      await call("get_context", { campaign_id: campaignId, present: s.present, place: s.place });
      for (const e of named(s)) if (!s.present.includes(e) && e !== s.place) await call("read_entity", { campaign_id: campaignId, entity: e });
      const logged = await call("log_scene", {
        campaign_id: campaignId,
        summary: s.summary,
        present: s.present,
        place: s.place,
        story_time: s.story_time,
        updates: (s.updates ?? []).map((x) => ({ tags: [`ch-${String(s.chapter).padStart(2, "0")}`], ...x })),
        thread_changes: s.thread_changes ?? [],
        ...(s.pc_changes && { pc_changes: s.pc_changes }),
        secrets_learned: s.secrets_learned ?? [],
      });
      if (logged.status.updates?.some((x) => x.status === "refused")) throw new Error(`history update refused:\n${logged.text}`);
      for (const [entity, facts] of Object.entries(s.facts ?? {})) await call("edit_entity", { campaign_id: campaignId, entity, facts });
    }
    return { worldId, campaignId };
  } finally {
    await c.close();
  }
}

/** The plain arm's save block: chapter 1's block, then every later scene as the long chat would have recorded it. */
export function longSaveBlock() {
  const lines = [saveBlock(), "", "BLOCK 3, STORY LOG SINCE CHAPTER 1 (oldest first; later entries replace earlier ones)", ""];
  let chapter = 0;
  for (const s of HISTORY) {
    if (s.closeChapter) {
      lines.push(`Chapter ${chapter} closed, "${s.closeChapter.title}": ${s.closeChapter.summary}`, "");
      continue;
    }
    if (s.chapter !== chapter) {
      chapter = s.chapter;
      lines.push(`Chapter ${chapter}:`);
    }
    const changes = (s.updates ?? []).map((x) => x.body);
    lines.push(`- (${s.story_time}) ${s.summary}${changes.length ? ` Changes: ${changes.join(" ")}` : ""}`);
  }
  lines.push(
    "",
    "Current moment: the end of chapter 3, high summer, year 300, the company's camp in the old cattle market at Selhorys.",
    "Character sheet changes: no longer Rickard's squire (Hesse's runner); fingers healed; no whetstone (given to Hesse); owes Pallo 18 silver stags, due at midsummer. Bonds: Hesse trusted; Rickard estranged.",
    "Open threads: Pallo's debt (18 stags); Lissa's letter; who is selling the company to the Triarch; find Wenna's son Jory in the Pit under the Black Wall.",
  );
  return lines.join("\n");
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const db = process.argv[2];
  if (!db) throw new Error("usage: node eval/long/history.mjs path/to/continuity.db");
  console.log(JSON.stringify(await seedLong(db)));
}
