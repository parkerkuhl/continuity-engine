/**
 * Has GLM 5.2 write a scene's prose from the GM's brief (MCP `write_scene`): it plans the scene in detail, writes it,
 * checks it against the brief and corrects it once. Nothing here reads or writes the wiki.
 *
 * The prompts were tested in Parker's AI-Model repo (`tools/play_story.py`, `training/prompts/plan-scene.md`).
 */
import { containsPhrase, sharedPhrases } from "@continuity/core";
import { z } from "zod";

export const WRITER_MODEL = "z-ai/glm-5.2";
const API = "https://openrouter.ai/api/v1/chat/completions";

/** claude.ai gives up on a tool call after about 240 seconds, so no step starts that couldn't finish before then. */
const TOTAL_MS = 210_000;
/** A correction needs a new scene and a second check. With less time left than this, the first scene is returned. */
const CORRECTION_MS = 80_000;
/** The scene itself is always given at least this long: planning stops early enough to leave it. */
const WRITE_MS = 110_000;
/** GLM comes back well under the length it is asked for, so it is asked for more. */
const ASK_FOR = 1.25;
/** Under this share of the length asked for, a scene is too short. */
const TOO_SHORT = 0.75;
/** This many words in a row from the voice sample or a voice card count as copied. */
const COPIED_WORDS = 5;

const text = z.string().trim().min(1);

export const SceneVoice = z.object({
  description: text.describe("how the narration reads: rhythm, distance, vocabulary, humor"),
  sample: text.optional().describe("a passage whose manner to match, never to copy"),
  avoid: z.array(text).default([]).describe("phrases and habits to keep out"),
});
export type SceneVoice = z.infer<typeof SceneVoice>;

/** Every field the writer may see. A secret the viewpoint character doesn't know belongs in none of them. */
export const sceneInput = {
  person: z.enum(["first", "second", "third"]),
  tense: z.enum(["past", "present"]),
  viewpoint: text.describe("the character whose senses and thoughts the scene stays inside"),
  player: z
    .object({
      character: text,
      input: text.describe("what the player just said their character does or says, in their own words"),
      control: z
        .enum(["strict", "light", "open"])
        .default("strict")
        .describe("what the scene may add for the player's character. strict: only what they sense. light: also small movements and reactions. open: also thoughts, feelings and speech that carry out the input. Never a new decision"),
    })
    .optional()
    .describe("leave out when nobody in the scene is played"),
  place: text,
  time: text,
  present: z.array(text).min(1).describe("everyone in the scene, the viewpoint and player characters included"),
  beats: z.array(text).min(1).describe("what happens, in order, as plain present-tense notes. You decide the events; only things the viewpoint character could notice"),
  end_on: text.optional().describe("the moment to stop at, normally just before the player's next choice"),
  facts: z
    .array(z.object({ text, private: z.boolean().default(false).describe("the viewpoint character knows it, but the scene must not state or hint at it") }))
    .default([])
    .describe("canon the scene may draw on: names, relationships, looks, objects. Never a secret the viewpoint character doesn't know"),
  invention: z.enum(["none", "incidental", "open"]).default("incidental").describe("how much the scene may make up. incidental: passing detail nobody needs to remember. open: names and history too, which you then log"),
  unexplained: z.array(text).default([]).describe("gaps left on purpose, named without hinting at the answer"),
  previous_text: text.optional().describe("the last few paragraphs of the story, word for word"),
  already_happened: z.array(text).default([]).describe("earlier events that stay true even if previous_text doesn't show them"),
  settled: z.array(text).default([]).describe("the settled details earlier write_scene calls returned"),
  used: z.array(text).default([]).describe("the already used list earlier write_scene calls returned, so it isn't repeated"),
  target_words: z.number().int().min(30).max(1500).default(300),
};
const SceneInput = z.object(sceneInput);
export type SceneBrief = z.infer<typeof SceneInput> & { voice: SceneVoice };

const CONTROL = {
  strict: "Add no action, thought or feeling beyond the player's input. What the character sees, hears and physically senses is fine. They speak only lines the input asks for: no replies or follow-ups.",
  light: "You may add small connecting movements and bodily reactions. Add no opinions or decisions. They speak only lines the input asks for: no replies or follow-ups.",
  open: "You may add thoughts, feelings and speech that carry out the player's input. Make no new decision for them.",
};
const INVENTION = {
  none: "Make up nothing. Use only what this brief gives you.",
  incidental: "You may make up passing detail that nobody would need to remember, such as weather, sounds and ordinary objects. Make up no names, history, clues, injuries, or facts about people and places.",
  open: "You may make up names, history and detail that fit the facts.",
};

const WRITE = `You write scenes for interactive fiction. The user gives you a brief. Write the scene it describes.

- Follow the brief exactly: point of view, tense, player limits, facts, invention level and length.
- Cover every beat in order. Turn the notes into prose; don't copy their wording.
- Stop at the moment named under "End on".
- If the brief leaves something unexplained, leave it unexplained. Never leave a placeholder or a note to the reader.
- Put speech in double quotation marks.
- Reply with the scene only: no title, headings, preamble or comments.

The story is written one turn at a time. After the brief you may get notes on the story so far:
- "Already happened" and "Settled details" are true even if the previous text doesn't mention them. Never contradict them. Don't retell them.
- "Already used" lists sounds, gestures, comparisons and turns of phrase that earlier turns spent. Don't use them, or close relatives of them, again. If a beat needs one, state it plainly.

Say every fact, number and name in the beats outright, since later turns depend on them.
If a beat or the brief doesn't say whose something is, why something happened or what something means, don't decide it.
Don't fill space with background noise, light or weather. Most turns need none. Prefer what people say and do.
Don't ask or answer anything that would be the player's next move.`;

const PLAN = `You plan scenes for interactive fiction. The user gives you a brief. Another writer will write the scene from your plan alone, and will make nothing up. Decide everything the scene needs.

Reply with one JSON object and nothing else:

{
  "beats": ["..."],
  "input": "..." or null
}

Rules:

1. beats: 8 to 20 plain notes in present tense, in order. Cover every beat of the brief and add the small things a scene is made of: what each person says in answer, what hands are busy with, what is on the table, a thought, a comparison, a joke. Give the content of each line of speech. Keep each note under 40 words. Plan only as much as fits the length.
2. Let people talk. Give them something each of them wants, and let them misunderstand, dodge or change the subject. Prefer an odd, particular detail to a fitting one. No humming, ticking or dripping, and no silence settling.
3. Obey the brief's Invention section, its player limit and its avoid list. Invent no names, history, injuries or lasting facts unless it allows them. Leave unexplained what it says to leave unexplained. Put nothing marked PRIVATE in a note.
4. input: when the brief has a Player section, the player's own words, followed by the small things the limit lets the character do, say or feel, in short first person sentences. Otherwise null.
5. The last beat is the End on moment. Nothing comes after it.
6. Notes on earlier turns may follow the brief. "Already happened" and "Settled details" are true: never contradict or retell them. Plan nothing from "Already used", or close to it. Say every fact, number and name in the brief's beats outright.`;

const CHECK = `You are the continuity editor of a story written one turn at a time. You get the brief for a turn, notes on the story so far, and the new scene.

List only problems that would confuse a player or break a later turn:
- the wrong person, tense or viewpoint character
- a beat, number or name from the brief that is missing or changed
- anything that contradicts the brief, the previous text or the notes, or can't physically happen
- a lasting fact the brief doesn't give (who owns something, a reason, a history), stated as true
- the player's character says, decides or does something important that the input didn't ask for
- a name for a person, place, company or thing that the brief doesn't give, unless its Invention section allows names
- a body, number or position that doesn't add up. Count again: two fingers missing from a hand leaves three
- a private fact stated or hinted at
- something from "Already used" used again

Length is checked elsewhere: never list it.

Then keep the notes up to date from this scene alone:
- "settled": concrete details a later turn could contradict, such as where objects and people are, who holds what, amounts, looks. Short. At most 5.
- "used": background sounds, light, repeated gestures, comparisons and pet phrases in this scene, each in a few words. At most 6. Leave out objects the plot needs.

Reply with JSON only: {"problems": ["..."], "settled": ["..."], "used": ["..."]}`;

const correct = (problems: string[]) => `An editor found these problems in your scene:

${bullets(problems)}

Write the scene again with those problems fixed. Keep everything else as it is. Reply with the scene only.`;

const bullets = (items: string[]) => items.map((i) => `- ${i}`).join("\n");

/** The brief as the writer reads it. Only named fields go in. */
export function renderBrief(b: SceneBrief): string {
  const parts: string[] = [];
  const add = (title: string, body: string) => parts.push(`## ${title}\n${body}`);
  add("Task", "Write this scene.");
  add("Point of view", `${b.person[0]!.toUpperCase()}${b.person.slice(1)} person, ${b.tense} tense, inside ${b.viewpoint}.`);
  if (b.player) add("Player", `Character: ${b.player.character}\nInput: ${b.player.input}\nLimit: ${CONTROL[b.player.control]}`);
  add("Voice", b.voice.description);
  if (b.voice.avoid.length) add("Avoid", bullets(b.voice.avoid));
  if (b.voice.sample) add("Voice sample (match the manner, don't copy)", b.voice.sample);
  add("Scene", `Place: ${b.place}\nTime: ${b.time}\nPresent: ${b.present.join(", ")}`);
  if (b.facts.length) add("Facts (use only what the scene needs)", bullets(b.facts.map((f) => f.text + (f.private ? " [PRIVATE: may shape behavior; never state or hint at it]" : ""))));
  add("Invention", INVENTION[b.invention]);
  if (b.unexplained.length) add("Leave unexplained (on purpose; don't supply an answer)", bullets(b.unexplained));
  add(
    "What happens, in order",
    b.beats.map((x, i) => `${i + 1}. ${x}`).join("\n") + (b.player ? "\n\nIf a beat would need an action the player didn't take, show it another way or leave it out." : ""),
  );
  if (b.previous_text) add("Previous text", b.previous_text);
  if (b.end_on) add("End on", b.end_on);
  add("Length", `About ${b.target_words} words.`);
  if (b.already_happened.length) add("Already happened", bullets(b.already_happened));
  if (b.settled.length) add("Settled details", bullets(b.settled));
  if (b.used.length) add("Already used", bullets(b.used));
  return `${parts.join("\n\n")}\n`;
}

/** What is wrong with a brief that its field types can't say. */
export function briefProblems(b: SceneBrief): string[] {
  const out: string[] = [];
  if (!b.present.includes(b.viewpoint)) out.push(`viewpoint "${b.viewpoint}" isn't in present`);
  if (b.player && !b.present.includes(b.player.character)) out.push(`player.character "${b.player.character}" isn't in present`);
  if (b.player && b.person === "second" && b.player.character !== b.viewpoint) out.push("in second person, the viewpoint must be the player's character");
  return out;
}

const NOT_NAMES = new Set("I God Lord Lady Sir Madam Ma'am Miss Mister Mr Mrs Ms Dr Mom Mum Mama Mother Dad Da Papa Father Gran Grandma Grandpa Monday Tuesday Wednesday Thursday Friday Saturday Sunday January February March April May June July August September October November December Christmas".split(" "));

/** Slips that code finds more surely than the editor does: copied sample wording and made-up names. */
export function sceneSlips(b: SceneBrief, scene: string): string[] {
  const out: string[] = [];
  const story = renderBrief({ ...b, voice: { description: "-", avoid: [] } });
  for (const run of sharedPhrases(scene, [b.voice.description, b.voice.sample ?? ""], COPIED_WORDS)) {
    if (!containsPhrase(story, run)) out.push(`"${run}" is copied from the voice notes. Say something new in its place`);
  }
  if (b.invention !== "open") {
    const known = new Set(renderBrief(b).toLowerCase().match(/[\p{L}]+/gu));
    // A capital after a lowercase word or a comma is a name; one that opens a sentence or a line of speech may not be.
    const names = [...scene.matchAll(/(?<=[\p{Ll}\d],? )(\p{Lu}[\p{L}]+(?:['’]\p{L}+)?)/gu)].map((m) => m[1]!.replace(/['’]s$/, "")).filter((n) => !NOT_NAMES.has(n) && !known.has(n.toLowerCase()));
    for (const n of new Set(names)) out.push(`"${n}" is a made-up name. Leave it out or say it without a name`);
  }
  return out;
}

/** What to tell the writer about a scene cut short. The GM never hears of it: a short scene is fine to post, and padding it isn't. */
export function tooShort(b: SceneBrief, scene: string): string[] {
  const n = wordCount(scene);
  return n < b.target_words * TOO_SHORT ? [`the scene has ${n} words and should have about ${b.target_words}. Give the beats more speech and small action; add no new events`] : [];
}

export interface WrittenScene {
  scene: string;
  /** What the editor still objects to in the scene returned; null when the check itself failed. */
  problems: string[] | null;
  settled: string[];
  used: string[];
  planned: boolean;
  corrected: boolean;
  cost: number;
}

export type SceneWriter = (brief: SceneBrief) => Promise<WrittenScene>;

const Reply = z.object({
  choices: z.array(z.object({ finish_reason: z.string().nullish(), message: z.object({ content: z.string().nullish() }) })).min(1),
  usage: z.object({ cost: z.number().optional() }).optional(),
});
const Plan = z.object({ beats: z.array(text).min(1), input: z.string().nullish() });
const Look = z.object({ problems: z.array(z.string()), settled: z.array(z.string()), used: z.array(z.string()) });

type Message = { role: "system" | "user" | "assistant"; content: string };

/** Drops wrapping a model may add around the scene. Never touches the prose. */
export function clean(raw: string): string {
  return raw
    .trim()
    .replace(/^```\w*\n([\s\S]*?)\n?```$/, "$1")
    .trim()
    .replace(/^(#+ .*|\*\*[^*\n]+\*\*)\n+/, "")
    .trim();
}

const json = (raw: string): unknown => JSON.parse(/\{[\s\S]*\}/.exec(raw)?.[0] ?? "");
const wordCount = (t: string) => t.split(/\s+/).filter(Boolean).length;

/** A problem the GM or the user has to fix, such as a refused key or an empty balance. Trying again won't help. */
class WriterError extends Error {}

export function openRouterWriter(apiKey: string, { fetch: send = fetch, now = Date.now }: { fetch?: typeof fetch; now?: () => number } = {}): SceneWriter {
  return async (brief) => {
    const start = now();
    const left = () => TOTAL_MS - (now() - start);
    let cost = 0;

    async function call(messages: Message[], effort: "low" | "medium", ms: number, asJson: boolean): Promise<{ text: string; cutOff: boolean }> {
      const res = await send(API, {
        method: "POST",
        headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
        body: JSON.stringify({
          model: WRITER_MODEL,
          max_tokens: 8000,
          reasoning: { effort },
          usage: { include: true },
          ...(asJson && { response_format: { type: "json_object" } }),
          messages,
        }),
        signal: AbortSignal.timeout(Math.max(1000, ms)),
      });
      if (res.status === 401 || res.status === 403) throw new WriterError("OpenRouter refused the key. The user should check OPENROUTER_API_KEY where this server is hosted.");
      if (res.status === 402) throw new WriterError("OpenRouter is out of credit, or the key reached its limit. The user should add credit at openrouter.ai.");
      if (!res.ok) throw new Error(`OpenRouter answered ${res.status}`);
      const reply = Reply.parse(await res.json());
      cost += reply.usage?.cost ?? 0;
      const choice = reply.choices[0]!;
      return { text: choice.message.content ?? "", cutOff: choice.finish_reason === "length" };
    }

    /** `job` run twice at most, while `keep` ms would still be left for the steps after it. */
    async function twice<T>(keep: number, job: (ms: number) => Promise<T>): Promise<T> {
      for (let last = false; ; last = true) {
        try {
          return await job(left() - keep);
        } catch (e) {
          if (last || e instanceof WriterError || left() - keep < 15_000) throw e;
        }
      }
    }

    const shown = renderBrief(brief);
    const asked: SceneBrief = { ...brief, target_words: Math.round((brief.target_words * ASK_FOR) / 10) * 10 };
    let planned: SceneBrief | null = null;
    try {
      planned = await twice(WRITE_MS, async (ms) => {
        const p = Plan.parse(json((await call([{ role: "system", content: PLAN }, { role: "user", content: renderBrief(asked) }], "low", ms, true)).text));
        // The brief's own facts are kept, so one marked private stays marked.
        return { ...asked, beats: p.beats, ...(brief.player && { player: { ...brief.player, input: p.input?.trim() || brief.player.input } }) };
      });
    } catch (e) {
      if (e instanceof WriterError) throw e; // otherwise a scene without a plan is better than no scene
    }

    const messages: Message[] = [{ role: "system", content: WRITE }, { role: "user", content: renderBrief(planned ?? asked) }];
    const write = (from: Message[], keep: number) =>
      twice(keep, async (ms) => {
        const r = await call(from, "medium", ms, false);
        const scene = clean(r.text);
        if (!scene || r.cutOff) throw new Error("the scene came back empty or cut off");
        return scene;
      });
    // The check goes by the GM's own brief, so it catches what the plan made up.
    const look = (scene: string) =>
      twice(0, async (ms) => Look.parse(json((await call([{ role: "system", content: CHECK }, { role: "user", content: `${shown}\n# New scene\n\n${scene}` }], "medium", ms, true)).text))).catch(() => null);

    let scene = await write(messages, 30_000);
    let notes = await look(scene);
    let problems = [...sceneSlips(brief, scene), ...(notes?.problems ?? [])];
    let corrected = false;
    const short = tooShort(brief, scene);
    if ((problems.length || short.length) && left() > CORRECTION_MS) {
      try {
        const again = await write([...messages, { role: "assistant", content: scene }, { role: "user", content: correct([...problems, ...short]) }], 30_000);
        // A correction that lost a third of the scene isn't a correction.
        if (wordCount(again) > wordCount(scene) * 0.66) {
          const after = await look(again);
          const still = [...sceneSlips(brief, again), ...(after?.problems ?? [])];
          // Nor is one that broke more than it fixed.
          if (still.length <= problems.length) {
            scene = again;
            corrected = true;
            notes = after;
            problems = still;
          }
        }
      } catch {
        // The first scene still stands, with its problems listed.
      }
    }
    return { scene, problems: notes || problems.length ? problems : null, settled: notes?.settled ?? [], used: notes?.used ?? [], planned: !!planned, corrected, cost };
  };
}

/** The reply to the GM: the scene, then what to do with it. */
export function renderWritten(w: WrittenScene): string {
  const list = (items: string[]) => (items.length ? bullets(items) : "- (none)");
  const check =
    w.problems === null
      ? "The scene could not be checked. Read it against your brief before posting."
      : w.problems.length
        ? `The editor still sees these problems. Fix each with the smallest change that works, or call write_scene again:\n${bullets(w.problems)}`
        : "The editor found no problems.";
  return [
    `# Scene\n\n${w.scene}`,
    `---\n\n# For the GM (don't show)\n\nBefore posting, read the scene once against the pages of everyone in it and your brief: bodies and injuries, numbers, names, who holds what, what each person knows. Fix a wrong fact with the smallest change that works. Otherwise post it word for word as your reply: don't polish, shorten or add to it.${w.planned ? "" : " It was written without a plan, because planning failed."}`,
    `## Check\n${check}`,
    `## Settled details (log what lasts; pass these in \`settled\` next time)\n${list(w.settled)}`,
    `## Already used (pass these in \`used\` next time)\n${list(w.used)}`,
  ].join("\n\n");
}
