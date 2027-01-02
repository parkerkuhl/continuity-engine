/**
 * Has GLM 5.2 write a scene's prose from the GM's brief (MCP `write_scene`): it plans the scene in detail, writes it,
 * checks it against the brief and corrects it once. Nothing here reads or writes the wiki.
 *
 * The prompts were tested in Parker's AI-Model repo (`tools/play_story.py`, `training/prompts/plan-scene.md`).
 */
import { containsPhrase, findPatterns, impliedPatterns, isAvoidPhrase, listsOfThree, PATTERN_LABELS, sharedPhrases, type ProsePattern } from "@continuity/core";
import { z } from "zod";

export const WRITER_MODEL = "z-ai/glm-5.2";
const API = "https://openrouter.ai/api/v1/chat/completions";

/** claude.ai gives up on a tool call after about 240 seconds, so no step starts that couldn't finish before then. */
const TOTAL_MS = 210_000;
/** A correction needs a new scene and a second check. With less time left than this, the first scene is returned. */
const CORRECTION_MS = 80_000;
/** Fixing slips with small edits takes about ten seconds. */
const EDIT_MS = 25_000;
/** A second reading and a second round of edits. */
const AGAIN_MS = 50_000;
/** The scene itself is always given at least this long: planning stops early enough to leave it. */
const WRITE_MS = 110_000;
/** GLM comes back well under the length it is asked for, so it is asked for more. */
const ASK_FOR = 1.25;
/** With one number to go by instead of a range, a scene may be this share shorter or longer. */
const LEEWAY = 0.25;
const DEFAULT_WORDS = 300;
/** A finished scene under this share of the number aimed for gets a few words more, even inside its range. */
const NEAR = 0.8;
/** This many words in a row from the voice sample or a voice card count as copied. */
const COPIED_WORDS = 5;
/** And this many from the beats. Three such runs in a scene are too many. */
const NOTE_WORDS = 6;

const text = z.string().trim().min(1);

export const SceneVoice = z.object({
  description: text.describe("how the narration reads: rhythm, distance, vocabulary, humor"),
  sample: text.optional().describe("a passage whose manner to match, never to copy"),
  avoid: z.array(text).default([]).describe("phrases and habits to keep out"),
  rules: z.array(text).default([]).describe("rules for the prose, most often broken first; the scene is checked against each"),
  cards: z.array(z.object({ name: text, card: text })).optional().describe("how each person in the scene talks: manner, humor, oaths, a sample line. The viewpoint character's card also shapes the narration"),
  interior: text.optional().describe("how much of the viewpoint character's inner voice shows, e.g. light or deep; lets it react even when player.control is strict"),
});
/** `watch` and `patterns` come from the campaign's rulings: words to look for, each with its rule, and countable habits. */
export type SceneVoice = Omit<z.infer<typeof SceneVoice>, "rules"> & { rules?: string[]; watch?: { phrase: string; rule: string }[]; patterns?: ProsePattern[] };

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
  beats: z.array(text).min(1).describe("what happens, in order, as plain present-tense notes. You decide the events; only things the viewpoint character could notice. Say what each person gets across, not a finished line: the writer puts it in their own manner. Put a line in double quotation marks only when it must be said word for word. The last beat is the end_on moment: put anything else that happens around it in an earlier beat"),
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
  fixes: z
    .array(z.object({ before: text, after: z.string().trim() }))
    .max(12)
    .default([])
    .describe("lines from earlier scenes the user had corrected, newest first: the line as it was and as it should have been (empty when it was cut). The writer and its editor learn the voice from them"),
  used: z.array(text).default([]).describe("the already used list earlier write_scene calls returned, so it isn't repeated"),
  target_words: z.number().int().min(30).max(1500).optional().describe("leave out to follow the campaign's turn_length setting (300 without one). Give a number only when this scene should run shorter or longer than that, such as a set piece or a length the user asked for"),
};
const SceneInput = z.object(sceneInput);
export type SceneBrief = z.infer<typeof SceneInput> & { voice: SceneVoice; target_words: number; words?: WordRange };

export interface WordRange {
  min: number;
  max: number;
}

/** What a campaign's free-text `turn_length` asks for: "long (300 to 600 words, aim near 600)", "about 300 words", "long". Null when it says nothing usable. */
export function turnLength(setting: string | undefined): (WordRange & { target: number }) | null {
  if (!setting) return null;
  const s = setting.toLowerCase().replace(/(\d),(?=\d{3})/g, "$1");
  const clamp = (n: number) => Math.min(1500, Math.max(30, n));
  const aim = /\b(?:aim|near|close to|around|about|ideally)\D{0,15}(\d{2,4})(?!\d|\s*(?:-|–|—|to)\s*\d)/.exec(s);
  const range = /(\d{2,4})\s*(?:-|–|—|to|and)\s*(\d{2,4})/.exec(s);
  if (range) {
    const [a, b] = [clamp(Number(range[1])), clamp(Number(range[2]))];
    const [min, max] = [Math.min(a, b), Math.max(a, b)];
    const near = aim ? Number(aim[1]) : NaN;
    return { min, max, target: near >= min && near <= max ? near : Math.round((min + max) / 2) };
  }
  const one = aim?.[1] ?? /(\d{2,4})\s*words?/.exec(s)?.[1];
  if (one) return { target: clamp(Number(one)), ...around(clamp(Number(one))) };
  // The two choices of the intake questions (prompts/20-intake.md).
  if (/\blong\b/.test(s)) return { min: 300, max: 600, target: 450 };
  if (/\bstandard\b/.test(s)) return { min: 150, max: 300, target: 225 };
  return null;
}

const around = (n: number): WordRange => ({ min: Math.round(n * (1 - LEEWAY)), max: Math.round(n * (1 + LEEWAY)) });

/** The length a scene is held to: the one the call asks for, else the campaign's. */
export function sceneLength(asked: number | undefined, setting: string | undefined): { target_words: number; words: WordRange } {
  const own = turnLength(setting);
  if (asked === undefined && !own) return { target_words: DEFAULT_WORDS, words: around(DEFAULT_WORDS) };
  if (own && (asked === undefined || (asked >= own.min && asked <= own.max))) return { target_words: asked ?? own.target, words: { min: own.min, max: own.max } };
  return { target_words: asked!, words: around(asked!) };
}
const rangeOf = (b: SceneBrief): WordRange => b.words ?? around(b.target_words);

const CONTROL = {
  strict: "Add no action, thought or feeling beyond the player's input. What the character sees, hears and physically senses is fine. They speak only lines the input asks for: no replies or follow-ups.",
  light: "You may add small connecting movements and bodily reactions. Add no opinions or decisions. They speak only lines the input asks for: no replies or follow-ups.",
  open: "You may add thoughts, feelings and speech that carry out the player's input. Make no new decision for them.",
};
/** With an inner voice set, `strict` still holds back actions, speech and decisions, but not a reaction. */
const STRICT_INTERIOR = "Add no action, speech or decision beyond the player's input. They speak only lines the input asks for: no replies or follow-ups.";
const interior = (level: string) =>
  `Inner voice: ${level}. Within that, the character's unspoken reactions and opinions belong in the scene, in their own words, above all when they learn something big. They never decide, plan or settle what to do next.`;

const INVENTION = {
  none: "Make up nothing. Use only what this brief gives you.",
  incidental: "You may make up passing detail that nobody would need to remember, such as weather, sounds and ordinary objects. Make up no names, history, clues, injuries, or facts about people and places.",
  open: "You may make up names, history and detail that fit the facts.",
};

const WRITE = `You write scenes for interactive fiction. The user gives you a brief. Write the scene it describes.

- Follow the brief exactly: point of view, tense, player limits, facts, invention level and length.
- Cover every beat in order. The beats are notes, not prose: keep who, what, how many and what is said, and tell each one the way the viewpoint character would, in the voice. Never copy a note's wording.
- Stop at the moment named under "End on".
- If the brief leaves something unexplained, leave it unexplained. Never leave a placeholder or a note to the reader.
- Put speech in double quotation marks. What a beat has someone say, they say on the page. Never report it ("Ana says I can't have the key").
- The words a beat uses for what someone says are the brief's summary, not their line. Keep what it tells, with every fact, name and number, and say it the way that person's card talks: their temper, their humor, their oaths. Nobody else in the scene could have said it that way. Only words a beat puts in quotation marks stay as they are.
- A beat that names a feeling or a thought ("he is furious", "she realizes") tells you what is inside. Don't name it, sum it up or argue it: give what the viewpoint character would mutter or want to do about it, in the words of their own card.
- The last sentence is the End on moment itself, as someone does it. Anything else in the last beat comes before it.
- Reply with the scene only: no title, headings, preamble or comments.

The story is written one turn at a time. After the brief you may get notes on the story so far:
- "Already happened" and "Settled details" are true even if the previous text doesn't mention them. Never contradict them. Don't retell them.
- "Already used" lists sounds, gestures, comparisons and turns of phrase that earlier turns spent. Don't use them, or close relatives of them, again. If a beat needs one, state it plainly.

Say every fact, number and name in the beats outright, since later turns depend on them.
If a beat or the brief doesn't say whose something is, why something happened or what something means, don't decide it.
Don't fill space with background noise, light or weather. Most turns need none. Prefer what people say and do.
Show a gesture, a prop in use, a pain or a look once, then leave it. Show a thing and move on: don't add what it means or what someone didn't say.
A voice rule that asks for something (a temper, a smell, slang, a kind of sentence) has to show on the page more than once, in different words each time. Keeping the other rules is no reason to go flat.
A thought is a reaction: a curse, a want, a worry, a joke. It never works out or sums up what the scene just showed.
Say a thing once. Don't come back to it later in other words, and don't tell it again as a thought.
Most sentences are whole, with their subject ("I flex my hand", not "Flex my hand"). A fragment is for a jolt: never two in a row.
No line anybody could have written: no breath let out that nobody knew they held, no muscles that ache or scream, no faces that go still. Say the particular thing this person would say.
Write what happened, not what it was like. Use a comparison only if the voice rules allow it and the reader would be lost without it.
Vary how sentences open. If the brief has voice rules, they come before the voice sample and before length: a shorter scene is better than one that breaks them.
Don't ask or answer anything that would be the player's next move.`;

const PLAN = `You plan scenes for interactive fiction. The user gives you a brief. Another writer will write the scene from your plan alone, and will make nothing up. Decide everything the scene needs.

Reply with one JSON object and nothing else:

{
  "beats": ["..."],
  "input": "..." or null
}

Rules:

1. beats: 8 to 20 plain notes in present tense, in order. Cover every beat of the brief and add the small things a scene is made of: what each person says in answer, one thing each person does, an object in use, a thought, a joke. Write out each line of speech the way the person says it, after their name and a colon (Ana, aloud: You can't have the key.). The brief's words for what someone says are a summary: keep what they tell, and word the line the way that person's card talks, with their humor or their oath where it fits. Give each person who speaks at least one line nobody else there could say. Someone the brief has saying nothing stays quiet. Keep each note under 40 words, with no quotation marks in it. Plan only as much as fits the length.
2. Let people talk. Give them something each of them wants, and let them misunderstand, dodge or change the subject. Prefer an odd, particular detail to a fitting one. No humming, ticking or dripping, and no silence settling. Give each gesture, prop, look, pain, fact and thought to one note only. Plan no comparisons. Follow the voice rules, and when one asks for something (a temper, a smell, slang), give it to two or three notes. A note with a thought holds a reaction (a curse, a want, a worry, a joke), never what something means or what it shows.
3. Obey the brief's Invention section, its player limit and its avoid list. Invent no names, history, injuries or lasting facts unless it allows them, and nothing about what anyone said, did or felt before this scene. Leave unexplained what it says to leave unexplained. Put nothing marked PRIVATE in a note.
4. input: when the brief has a Player section, the player's own words, followed by the small things the limit lets the character do, say or feel, in short first person sentences. Otherwise null. If there is an Inner voice line and the character learns something big, one note gives their unspoken reaction to it.
5. The last beat is the End on moment and holds nothing else. What the brief's last beat has around it goes in a note before it. Nothing comes after it.
6. Notes on earlier turns may follow the brief. "Already happened" and "Settled details" are true: never contradict or retell them. Plan nothing from "Already used", or close to it. Say every fact, number and name in the brief's beats outright.`;

const CHECK = `You are the continuity editor of a story written one turn at a time. You get the brief for a turn, notes on the story so far, and the new scene.

List only problems that would confuse a player or break a later turn:
- the wrong person, tense or viewpoint character
- a beat, number or name from the brief that is missing or changed
- anything that contradicts the brief, the previous text or the notes, or can't physically happen
- a lasting fact the brief doesn't give (who owns something, a reason, a history, what someone said, did or felt at an earlier time), stated as true
- the player's character says, decides or does something important that the input didn't ask for
- a name for a person, place, company or thing that the brief doesn't give, unless its Invention section allows names
- a body, number or position that doesn't add up. Count again: two fingers missing from a hand leaves three
- a private fact stated or hinted at
- something from "Already used" used again
- a line that makes no sense where it stands: who or what it means is unclear, or it doesn't follow from the line before

Then, under "details", go through the scene line by line and list what it states as true about the past, a body or an injury, who has or owns something, where someone is, a number, or a reason. Leave out anything said word for word in a beat, and passing things nobody needs to remember (weather, a smell, how a door looks). At most 15. For each:
- "quote": the words, copied exactly from the scene
- "from": the beat, fact or note that gives it, in a few words, or null when nothing in the brief or the notes gives it. What anyone does, feels, guesses, looks or sounds like in this moment is no detail.
Don't repeat under "problems" what you list here.

Length is checked elsewhere: never list it.

Then keep the notes up to date from this scene alone:
- "settled": concrete details a later turn could contradict, such as where objects and people are, who holds what, amounts, looks. Short. At most 5.
- "used": background sounds, light, repeated gestures, comparisons and pet phrases in this scene, each in a few words. At most 6. Leave out objects the plot needs.

Reply with JSON only: {"problems": ["..."], "details": [{"quote": "...", "from": "..."}], "settled": ["..."], "used": ["..."]}`;

const VOICE_CHECK = `You are the line editor of a story written one turn at a time. You get the brief for a turn, the new scene, and a numbered checklist of the story's voice rules. Another editor checks the facts. You check only how it is written. A third looks for lines that explain or repeat, so leave those unless a rule on the checklist is about them.

Go through the checklist one number at a time and read the whole scene again for each. Every number gets an answer.
- A rule that forbids something is broken by any line that does it. Quote each one. The examples in a rule only show the kind of thing meant: look for others like them.
- A rule that asks for something (a temper, a smell, slang, longer sentences) is broken when the scene doesn't show it, or shows it once where it had several chances. Quote the flat line that should carry it, and write that line again with it.
- A rule may allow exceptions. Respect them. What the beats ask for has to stay, but the words for it don't: a line that breaks a rule is listed even when its words come from a beat, with a fix that says the same thing.

Then, under "problems", list any place where the scene:
- adds a comparison (like, as if, the way) that only decorates
- has the viewpoint character learn something big with no reaction from them, if the brief has an Inner voice line

"quote" is copied exactly from the scene. "fix" is the line as it should read, in the scene's voice, or "" to cut it. Don't list the same words twice.

Reply with JSON only: {"rules": [{"rule": 1, "breaks": [{"quote": "...", "fix": "..."}]}, {"rule": 2, "breaks": []}], "problems": ["..."]}`;

const HUNT = `You are the cutting editor of a story written one turn at a time. You get the brief for a turn and the new scene. You look for two faults and nothing else. Read the scene sentence by sentence, and ask both questions of each one.

1. Does it explain? It follows something the scene showed or someone said, and tells the reader what that meant, why it matters, how it works or what to conclude from it. Cut it and the reader loses nothing. Examples of the kind: "That's what they do.", "They don't have to. The dogs do the work.", "It was never about the money.", "Like the numbers were just numbers to her."
2. Does it say again what the scene already said? The same fact, feeling, pain, gesture, look or smell a second time, in any words, even far apart. Keep the better one and list the other.

Leave alone: a reaction (a curse, a want, a worry, a joke), anything a beat asks for (a doubt or a thought included) the first time it comes, speech, and anything a voice rule asks for.

"quote" is the words to cut or change, copied exactly from the scene, a whole sentence where you can. "fix" is what should stand there instead, or "" to cut it. Prefer "".

Reply with JSON only: {"explains": [{"quote": "...", "fix": ""}], "repeats": [{"quote": "...", "fix": ""}]}`;

const SPEAKERS = `You are the dialogue editor of a story written one turn at a time. You get the brief for a turn, with a card for how each person talks, and the new scene. You look at speech and nothing else.

Take the people with a card one by one, and read every line they say in the scene. For each person ask:
1. Could anyone else there have said this line? Then it is flat. Their card names a manner and a kind of humor: each person who speaks shows theirs at least once. Say the line again so it does.
2. Is it a written line: balanced halves, a motto, a neat turn of phrase? People say the plain thing and stop. Say it again the way this person would.
3. Do they swear the way their card and the voice rules have them swear? If several people speak and none of them swears where the rules give them oaths, give one oath to the person whose card fits it best.

The brief's words for a line are only a summary, so a line that matches them can still be flat. Keep everything the line tells: facts, names, numbers, the question it asks. Keep its length, about. Never reuse a card's sample line or its joke, and make up no facts. Leave a line alone when it already sounds like its speaker, when the brief has it in quotation marks, and when it belongs to the player's character. At most two lines for each person.

"quote" is the words inside the quotation marks, copied exactly from the scene, without the marks. "fix" is what they say instead.

Reply with JSON only: {"people": [{"name": "...", "lines": [{"quote": "...", "fix": "..."}]}]}`;

const NARRATION = `You are the narration editor of a story written one turn at a time. You get the brief for a turn and the new scene. The narration is the viewpoint character's own voice. You look at narration, never at speech, for three faults and nothing else.

1. Stock: a line anybody could have written for any story, such as a breath let out that nobody knew they held, muscles that ache, a face that goes still, a silence that falls.
2. Flat: a place where this character would have something to say about it and the narration only reports, or names the feeling, or lays it out as a neat contrast ("She sees a house. I see a debt."). Look first at the biggest moment for them in the scene. Their card and the voice rules say how they talk, what they joke about and what makes them angry. Say it again as they would mutter it: rude, funny, bitter or scared, as the card has it, with something particular in it.
3. Ending: the last sentence is a small tidy picture or a closing thought instead of the End on moment. Then quote it and give the End on moment as somebody does it. If the last sentence holds something the brief needs, leave that for an earlier line.

Keep every fact, name and number. Decide nothing for the character, and add no speech, event, history or comparison. Write no line that explains what the scene showed. Use no oath the scene already has twice. At most six lines, the worst first; fewer when the scene is good.

"quote" is copied exactly from the scene, whole sentences where you can. "fix" is what stands there instead, or "" to cut it.

Reply with JSON only: {"stock": [{"quote": "...", "fix": "..."}], "flat": [{"quote": "...", "fix": "..."}], "ending": [{"quote": "...", "fix": "..."}]}`;

const EDIT = `You fix slips in a scene of interactive fiction with the smallest edits that work. You get the brief, the scene and a numbered list of problems.

Reply with JSON only: {"edits": [{"problems": [1], "find": "...", "replace": "..."}]}

- find: words copied exactly from the scene, long enough to appear only once. replace: what goes there instead, or "" to cut it.
- When a problem comes with its own rewritten line, use that line unless it breaks another rule.
- When a rule asks for something the scene lacks, don't cut: rewrite the flat line so it has it, at about the same length.
- Otherwise prefer a cut. Take the whole sentence or clause, leave no stray fragment, and reread the sentence as it will stand: it must read naturally and not repeat a word it already has.
- Change only the words a problem quotes, and what has to change for the sentence to read right. Every sentence you leave is whole: keep its subject, its "the" or "a", and its punctuation. Never turn a whole sentence into a fragment, and never join two sentences so that they say something new.
- New words are plain, in the scene's person, tense and voice, and follow the voice rules. No comparisons.
- Never cut a beat of the brief or a line of speech a beat asks for, and never change a name or a number, unless that is the problem. The wording of a beat or a line may change when a problem gives a new one; what it tells stays.
- For a missing reaction, find the sentence it should follow and replace it with that sentence and one or two short lines of unspoken reaction.
- One edit may fix several problems, and a problem may need several edits. Edits must not overlap. If cuts would take the scene under the fewest words it may have, put plain words of about the same length in their place: speech, or something new the viewpoint character notices. Leave out a problem that is wrong or that no small edit can fix.`;

const LONGER = `You make a scene of interactive fiction a little longer with a few edits. You get the brief, the scene and how many words to add.

Reply with JSON only: {"edits": [{"problems": [1], "find": "...", "replace": "..."}]}

- find: a whole sentence copied exactly from the scene, long enough to appear only once. replace: that same sentence with the new sentences after it.
- Spread the new words over three or more places. Deepen beats that are already there: more of what someone says, what the viewpoint character notices for the first time, and their unspoken reaction where the brief allows it.
- Add no new event, name, number, history or decision, and nothing for the player's character to say or do. Add nothing after the last line.
- Follow every voice rule and the avoid list. No comparisons, no gesture, prop or detail the scene already shows, and no line that explains what was just shown.`;

const correct = (problems: string[]) => `An editor found these problems in your scene:

${bullets(problems)}

Write the scene again with those problems fixed. Keep everything else as it is. Reply with the scene only.`;

const bullets = (items: string[]) => items.map((i) => `- ${i}`).join("\n");

/** The brief as the writer reads it. Only named fields go in. */
/** `perBeat`: for the writer, whose scenes come out nearer the length asked for when each beat has its share. */
export function renderBrief(b: SceneBrief, perBeat = false): string {
  const parts: string[] = [];
  const add = (title: string, body: string) => parts.push(`## ${title}\n${body}`);
  add("Task", "Write this scene.");
  add("Point of view", `${b.person[0]!.toUpperCase()}${b.person.slice(1)} person, ${b.tense} tense, inside ${b.viewpoint}.`);
  if (b.player) add("Player", `Character: ${b.player.character}\nInput: ${b.player.input}\nLimit: ${b.voice.interior && b.player.control === "strict" ? STRICT_INTERIOR : CONTROL[b.player.control]}${b.voice.interior && b.player.character === b.viewpoint ? `\n${interior(b.voice.interior)}` : ""}`);
  add("Voice", b.voice.description);
  const own = b.voice.cards?.find((c) => c.name === b.viewpoint);
  if (own) add(`How ${own.name} thinks and talks (the narration is in this voice)`, own.card);
  const others = b.voice.cards?.filter((c) => c !== own) ?? [];
  if (others.length) add("How each person speaks (a sample line shows the manner; never reuse it or its joke)", others.map((c) => `- ${c.name}: ${c.card}`).join("\n"));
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
  add("Length", `About ${b.target_words} words${b.words ? `, between ${b.words.min} and ${b.words.max}` : ""}.${perBeat ? ` Give each of the ${b.beats.length} numbered beats about ${Math.round(b.target_words / b.beats.length)} words, in one or two paragraphs.` : ""}`);
  if (b.already_happened.length) add("Already happened", bullets(b.already_happened));
  if (b.settled.length) add("Settled details", bullets(b.settled));
  if (b.used.length) add("Already used", bullets(b.used));
  if (b.voice.rules?.length) add("Voice rules (every one is checked; the first ones get broken most)", b.voice.rules.map((r, i) => `${i + 1}. ${r}`).join("\n"));
  if (b.fixes?.length) add("Corrected before (the user changed these lines; learn from them, don't reuse them)", bullets(b.fixes.map((f) => `"${f.before}" became ${f.after ? `"${f.after}"` : "nothing: it was cut"}`)));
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

/** Patterns code can judge alone. How a scene ends is left to the voice editor: a short last line is often right. */
const COUNTED: ProsePattern[] = ["not_x_but_y", "simile_rider", "list_of_three", "one_line_paragraphs", "same_openings"];
const COMPARISON = /(?<!\b(?:would|wouldn't|don't|didn't|doesn't|you|i|we|they|feel|feels|felt)\s)\blike (?:a|an|the|he|she|it|they|i|you|we|his|her|its|my|your|their|there|someone|somebody|something)(?:'\w+)?\b[^.!?,;"\n]*|\bas (?:if|though)\b[^.!?,;"\n]*|\bthe way (?:a|an|he|she|they|you|someone|people|men|women)(?:'\w+)?\b[^.!?,;"\n]*|\bthe (?:kind|sort) of \w+ (?:a|an|you|that|who|people|someone)\b[^.!?,;"\n]*/gi;
/** Lines any story could hold. */
const STOCK =
  /\b(?:breath (?:(?:that )?(?:\w+ )?(?:didn't|hadn't|don't|never) (?:\w+ )?(?:know|known|realize|realized|notice|noticed))[^.!?,;"\n]*|every (?:muscle|bone|inch|part)(?: (?:of|in) \w+(?: \w+)?)? (?:ach|hurt|scream|holler|protest|burn)\w*|(?:face|eyes|expression)(?:'s| has| have| had)? (?:gone|go|goes|went) (?:\w+ )?(?:still|blank|hard|cold|dark)|(?:silence|quiet) (?:falls|fell|settles|settled|stretches|stretched|descends|descended)|time (?:slows|slowed|stops|stopped|stands still|stood still)|blood (?:runs|ran|goes|went) cold|(?:heart|pulse) (?:skips|skipped|hammers|hammered|pounds|pounded|races|raced))\b/gi;
/** A rule against British idiom, and the idioms GLM falls back on. A rule's own examples are never the whole list. */
const NO_BRITISH = /(?:\b(?:no|not|never|avoid|without|drop|cut)\b[^.;]{0,30}\bbritish|^british)/i;
const BRITISH =
  /\b(?:\w+'d got|round (?:my|his|her|its|your|our|their|the)|(?:am|is|are|was|were|\w+'(?:m|s|re)) (?:stood|sat)|a bit of a|not half (?:bad|as)|whilst|maths|mum|queu(?:e[sd]?|e?ing)|blokes?|knackered|bollocks|nick(?:ed|ing)|buggers?|sod(?:s|ding)?|daft|gobsmacked|fortnight|shan't|innit|swear(?:s|ing)? blind|have a go|had a go|taking the piss)\b/gi;
const unspoken = (t: string) => t.replace(/[“”]/g, '"').replace(/[‘’]/g, "'").replace(/"[^"\n]*"/g, '""');

/** What the campaign's voice rules and avoid list forbid and code can count, with the words to change. */
export function voiceSlips(b: SceneBrief, scene: string): string[] {
  const out: string[] = [];
  const story = renderBrief({ ...b, voice: { description: "-", avoid: [] }, previous_text: undefined, fixes: [] });
  const has = (p: string) => new RegExp(`(?<![\\p{L}\\p{N}])${p.replace(/[’]/g, "'").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`, "iu");
  const plain = scene.replace(/[’]/g, "'");
  const found = (p: string) => has(p).test(plain) && !has(p).test(story);
  for (const p of b.voice.avoid.filter(isAvoidPhrase)) if (found(p)) out.push(`"${p}" is on the avoid list. Cut it or say it plainly`);
  for (const w of b.voice.watch ?? []) if (found(w.phrase)) out.push(`"${w.phrase}" goes against this rule: ${w.rule}`);
  const rules = [...(b.voice.rules ?? []), ...b.voice.avoid.filter((a) => !isAvoidPhrase(a))];
  const banned = new Set([...(b.voice.patterns ?? []), ...rules.flatMap(impliedPatterns)]);
  const seen = findPatterns(scene);
  for (const p of COUNTED) if (p !== "simile_rider" && banned.has(p) && seen[p]) out.push(`${PATTERN_LABELS[p]}: ${p === "list_of_three" ? listsOfThree(scene).map((x) => `"${x}"`).join(", ") : seen[p]}. The voice rules forbid them`);
  if (rules.some((r) => NO_BRITISH.test(r))) {
    const british = [...new Set([...plain.matchAll(BRITISH)].map((m) => m[0]).filter((x) => !has(x).test(story)))];
    if (british.length) out.push(`British idiom: ${british.map((x) => `"${x}"`).join(", ")}. Say it another way`);
  }
  const oaths = new Map<string, number>();
  for (const m of scene.matchAll(OATH)) oaths.set(m[0].toLowerCase(), (oaths.get(m[0].toLowerCase()) ?? 0) + 1);
  for (const [oath, n] of oaths) if (n > 2) out.push(`"${oath}" comes ${n} times. Keep two at most, and cut the others or say them another way`);
  const narration = unspoken(scene);
  for (const m of narration.replace(/[’]/g, "'").matchAll(STOCK)) if (!has(m[0]).test(story)) out.push(`"${m[0]}" is a stock line any story could have. Cut it, or say the particular thing this character would`);
  const like = [...narration.matchAll(COMPARISON)].map((m) => `"${m[0].trim()}"`);
  if (like.length > (banned.has("simile_rider") ? 0 : 2)) out.push(`comparisons: ${like.join(", ")}. Cut each one${banned.has("simile_rider") ? " unless a voice rule plainly allows it" : " but the best"}`);
  const opens = narration.split(/(?<=[.!?]["']?)\s+|\n+/).map((x) => /^[\p{L}']+/u.exec(x)?.[0].toLowerCase()).filter((x): x is string => !!x);
  for (const w of new Set(opens)) {
    const n = opens.filter((x) => x === w).length;
    if (n >= 7 && n / opens.length > 0.3) out.push(`${n} of ${opens.length} sentences open with "${w}". Join some and open others another way`);
  }
  return out;
}

/** Opens without its subject ("Can't shake it."), or with a word that usually starts a fragment. */
const NO_SUBJECT = /^(?:(?:can|could|do|did|does|won|would|was|is|have|has|ain)(?:n't|'t)|wish|guess|figure|hope|want|feels?|looks?|keeps?|goes|holds?|fills|hits|lands|steps|throbs|takes|smells)\b/i;
const FRAGMENT = /^(?:barely|got|just|no|not|never|still)\b(?!.*\b(?:I|you|he|she|it|we|they|there|one)\b)/i;
/** Very short but whole: "I run.", "The door opens.", "Eleven walked out." */
const WHOLE = /^(?:.*\b(?:I|you|he|she|it|we|they)\b.*|(?:the|my|his|her|its|our|their|everything|everyone|nothing|nobody|no one) .*\w(?:s|ed)|\S+ .*\w{2}ed\b.*)[.!?]$/i;
/** Short sentences that are only a fragment or drop their subject, paragraph by paragraph. Lines with speech in them are left out. */
function choppy(text: string): { all: number; found: string[]; runs: string[] } {
  const out = { all: 0, found: [] as string[], runs: [] as string[] };
  for (const p of unspoken(text).split(/\n+/)) {
    let run: string[] = [];
    const end = () => {
      if (run.length > 2) out.runs.push(run.join(" "));
      run = [];
    };
    for (const s of p.split(/(?<=[.!?])\s+/).filter(Boolean)) {
      const n = wordCount(s);
      const quoted = s.includes('"');
      if (!quoted) out.all++;
      if (!quoted && ((n <= 3 && !WHOLE.test(s)) || (n <= 10 && (NO_SUBJECT.test(s) || FRAGMENT.test(s))))) {
        out.found.push(s);
        run.push(s);
      } else end();
    }
    end();
  }
  return out;
}
/** A share of short fragments that reads like a voice; more reads like a habit. */
const CHOPPY = 0.22;

/** Fragments and dropped subjects past what the campaign's own voice sample has. A voice described as clipped is left alone. */
export function choppySlips(b: SceneBrief, scene: string): string[] {
  if (/\b(?:clipped|fragment\w*|staccato|telegraphic|choppy)\b/i.test(b.voice.description)) return [];
  const sample = choppy(b.voice.sample ?? "");
  const allowed = Math.max(CHOPPY, sample.all >= 5 ? sample.found.length / sample.all : 0);
  const { all, found, runs } = choppy(scene);
  const out = sample.runs.length ? [] : runs.map((r) => `"${r}" is a run of fragments. Join them, or give them their subjects back`);
  if (found.length >= 8 && found.length / all > allowed)
    out.push(`${found.length} of ${all} sentences are fragments or drop their subject, such as ${found.slice(0, 8).map((x) => `"${x}"`).join(", ")}. Join about ${Math.ceil(found.length - all * allowed) + 1} of them to the sentence beside them, or give them their subject back`);
  return out;
}

/** Speech told instead of spoken: "Ana says the gate is shut." with no quotation marks near it. */
const REPORTED = /(?:^|[.!?]\s+)((?:[\p{Lu}][\p{L}'-]+|He|She|They)(?: [\p{Lu}][\p{L}'-]+)? (?:says|said|asks|asked|tells|told|answers|answered)(?! (?:it|so|this|that|nothing|no more|again)\b[^.!?]{0,20}[.!?])(?:\s+[^\s".!?]+){4,}[.!?])/gu;
export function reportedSpeech(scene: string): string[] {
  return scene
    .replace(/[“”]/g, '"')
    .replace(/[’]/g, "'")
    .split(/\n+/)
    .filter((p) => !p.includes('"'))
    .flatMap((p) => [...p.matchAll(REPORTED)].map((m) => `"${m[1]}" reports what someone says. Put the words in double quotation marks, as they would say them`));
}

/** Slips that code finds more surely than the editor does: copied sample wording and made-up names. */
export function sceneSlips(b: SceneBrief, scene: string): string[] {
  const out: string[] = [];
  const story = renderBrief({ ...b, voice: { description: "-", avoid: [] }, fixes: [] });
  for (const run of sharedPhrases(scene, [b.voice.description, b.voice.sample ?? "", ...(b.voice.cards ?? []).map((c) => c.card)], COPIED_WORDS)) {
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

const FROM_NOTES = "These words are copied from the brief's notes: ";
/** Made-up oaths are mostly built on "damn". A rule that asks for swearing gets the same one in every paragraph. */
const OATH = /\b(?:[\w-]*damn\w*|hells?|shit|fuck\w*)\b/gi;

/** Narration that repeats the GM's notes reads like a list of events. The GM never hears of it: the facts in it are right. */
export function copiedNotes(b: SceneBrief, scene: string): string[] {
  const runs = sharedPhrases(unspoken(scene), b.beats.map(unspoken), NOTE_WORDS);
  return runs.length >= 3 ? [`${FROM_NOTES}${runs.slice(0, 8).map((r) => `"${r.replace(/ (t|s|re|ll|d|ve|m)(?= |$)/g, "'$1")}"`).join(", ")}. Say each in the viewpoint character's own voice, with the same facts and about the same length`] : [];
}

/** What to tell the writer about a scene cut short. The GM never hears of it: a short scene is fine to post, and padding it isn't. */
export function tooShort(b: SceneBrief, scene: string): string[] {
  const n = wordCount(scene);
  return n < rangeOf(b).min ? [`the scene has ${n} words and should have about ${b.target_words}. Give the beats more speech, and thought where the brief allows it; add no new events and repeat no gesture`] : [];
}

/** A scene that runs past the length asked for is cut back by the small edits. */
export function tooLong(b: SceneBrief, scene: string): string[] {
  const n = wordCount(scene);
  const { max } = rangeOf(b);
  return n > max ? [`the scene has ${n} words and may have at most ${max}. Cut about ${n - max + 10} words of description, repeats and explanation`] : [];
}

export interface WrittenScene {
  scene: string;
  /** How long it came out, and the length it was held to. */
  words: WordRange & { count: number };
  /** What the editor still objects to in the scene returned; null when the check itself failed. */
  problems: string[] | null;
  settled: string[];
  used: string[];
  /** False when the voice editor failed, so only code checked the voice rules. */
  voiceChecked: boolean;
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
const Look = z.object({
  problems: z.array(z.string()),
  /** What the scene states as true, and where the brief gives it. "null" in quotes counts as null. */
  details: z.array(z.object({ quote: z.string().min(1), from: z.string().nullish().transform((x) => (x && !/^(?:null|none)$/i.test(x.trim()) ? x : null)) })).default([]),
  settled: z.array(z.string()),
  used: z.array(z.string()),
});

const VoiceLook = z.object({
  rules: z.array(z.object({ rule: z.number(), breaks: z.array(z.object({ quote: z.string(), fix: z.string().default("") })).default([]) })).default([]),
  problems: z.array(z.string()).default([]),
});

/** Most of a line's own words come from one beat or fact, so cutting it would lose something the GM asked for. */
function fromBrief(b: SceneBrief, line: string): boolean {
  const stems = (t: string) => new Set((t.toLowerCase().replace(/[’]/g, "'").match(/[\p{L}']{4,}/gu) ?? []).filter((w) => !/^(?:that's|that|this|with|have|from|they|them|then|there|when|what|don't|doesn't|just|like|into|over|were|will|would)$/.test(w)).map((w) => w.slice(0, 5)));
  const own = [...stems(line)];
  return [...b.beats, ...b.facts.map((f) => f.text)].some((x) => {
    const has = stems(x);
    const shared = own.filter((w) => has.has(w)).length;
    return shared >= 2 && shared / own.length >= 0.6;
  });
}

/** What the line editor goes through one by one: the voice rules, then the habits on the avoid list. */
const checklist = (b: SceneBrief): string[] => [...new Set([...(b.voice.rules ?? []), ...b.voice.avoid.filter((a) => !isAvoidPhrase(a))])];
const Cuts = z.array(z.object({ quote: z.string().min(1), fix: z.string().default("") })).default([]);
const Hunt = z.object({ explains: Cuts, repeats: Cuts });
const Speakers = z.object({ people: z.array(z.object({ name: z.string(), lines: Cuts })).default([]) });
const Narration = z.object({ stock: Cuts, flat: Cuts, ending: Cuts });
const Edits = z.object({ edits: z.array(z.object({ problems: z.array(z.number()), find: z.string().min(1), replace: z.string() })) });

/** Applies each edit whose words are in the scene exactly once. `applied` holds the numbers of the problems all of whose edits went in. */
export function applyEdits(scene: string, edits: { problems: number[]; find: string; replace: string }[]): { scene: string; applied: Set<number> } {
  let out = scene;
  const applied = new Set<number>();
  const missed = new Set<number>();
  for (const e of edits) {
    const once = out.split(e.find).length === 2;
    if (once) out = out.replace(e.find, () => e.replace);
    for (const n of e.problems) (once ? applied : missed).add(n);
  }
  for (const n of missed) applied.delete(n);
  out = out
    .split(/\n\s*\n/)
    .map((p) => p.replace(/ {2,}/g, " ").replace(/ +([.,!?])/g, "$1").replace(/,+(?=[.!?])/g, "").replace(/([!?])\.(?!\.)|(?<!\.)\.\.(?!\.)/g, (m, x) => x ?? ".").replace(/(?<=^|[.!?] )([^.!?"]{8,}[.!?])(?: \1)+(?= |$)/g, "$1").trim())
    .filter(Boolean)
    // An edit can take the full stop with it.
    .map((p) => (/[\p{L}\d]$/u.test(p) ? `${p}.` : p))
    .join("\n\n");
  return { scene: out, applied };
}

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

    async function call(messages: Message[], effort: "none" | "low" | "medium", ms: number, asJson: boolean): Promise<{ text: string; cutOff: boolean }> {
      const res = await send(API, {
        method: "POST",
        headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
        body: JSON.stringify({
          model: WRITER_MODEL,
          max_tokens: 12_000,
          reasoning: effort === "none" ? { enabled: false } : { effort },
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
    const asked: SceneBrief = { ...brief, words: undefined, target_words: Math.round((brief.target_words * ASK_FOR) / 10) * 10 };
    let planned: SceneBrief | null = null;
    try {
      planned = await twice(WRITE_MS, async (ms) => {
        const p = Plan.parse(json((await call([{ role: "system", content: PLAN }, { role: "user", content: renderBrief(asked) }], "low", ms, true)).text));
        // GLM sometimes stops at a quotation mark inside a note. Half a plan makes half a scene.
        if (p.beats.length < brief.beats.length) throw new Error("the plan leaves beats out");
        // The brief's own facts are kept, so one marked private stays marked.
        return { ...asked, beats: p.beats, ...(brief.player && { player: { ...brief.player, input: p.input?.trim() || brief.player.input } }) };
      });
    } catch (e) {
      if (e instanceof WriterError) throw e; // otherwise a scene without a plan is better than no scene
    }

    const messages: Message[] = [{ role: "system", content: WRITE }, { role: "user", content: renderBrief(planned ?? asked, true) }];
    // No thinking here: GLM drafts the whole scene again and again in it until the reply runs out, and the plan and the checks already do that work.
    const write = (from: Message[], keep: number) =>
      twice(keep, async (ms) => {
        const r = await call(from, "none", ms, false);
        const scene = clean(r.text);
        if (!scene || r.cutOff) throw new Error("the scene came back empty or cut off");
        return scene;
      });
    // The check goes by the GM's own brief, so it catches what the plan made up.
    const look = (scene: string) =>
      twice(0, async (ms) => Look.parse(json((await call([{ role: "system", content: CHECK }, { role: "user", content: `${shown}\n# New scene\n\n${scene}` }], "medium", ms, true)).text)))
        .then(({ details, ...r }) => ({
          ...r,
          // With open invention the scene may make up what it likes.
          problems: [...r.problems, ...(brief.invention === "open" ? [] : details.filter((d) => !d.from && scene.includes(d.quote)).map((d) => `"${d.quote}" isn't in the brief. Cut it, or say only what the brief gives`))],
        }))
        .catch(() => null);

    const rules = checklist(brief);
    const readVoice = (scene: string) =>
      twice(0, async (ms) => {
        const asked = `${shown}\n# Checklist\n\n${rules.map((r, i) => `${i + 1}. ${r}`).join("\n") || "(no rules)"}\n\n# New scene\n\n${scene}`;
        // Thinking off: with it on, GLM went through the rules over and over until the reply ran out.
        const r = VoiceLook.parse(json((await call([{ role: "system", content: VOICE_CHECK }, { role: "user", content: asked }], "none", ms, true)).text));
        const broken = r.rules.flatMap((x) => (rules[x.rule - 1] ? x.breaks.filter((k) => k.fix || !fromBrief(brief, k.quote)).map((k) => ({ quote: k.quote, text: `"${k.quote}" ${k.fix ? `should read "${k.fix}"` : "should go"}. Rule: ${rules[x.rule - 1]}` })) : []));
        return { broken, loose: r.problems, seen: r.rules.map((x) => x.rule) };
      }).catch(() => null);
    const hunt = (scene: string) =>
      twice(0, async (ms) => {
        const r = Hunt.parse(json((await call([{ role: "system", content: HUNT }, { role: "user", content: `${shown}\n# New scene\n\n${scene}` }], "none", ms, true)).text));
        const say = (why: string) => (k: { quote: string; fix: string }) => ({ quote: k.quote, text: `"${k.quote}" ${k.fix ? `should read "${k.fix}"` : "should go"}. ${why}` });
        const kept = (k: { quote: string; fix: string }) => !!k.fix || !fromBrief(brief, k.quote);
        return [...r.explains.filter(kept).map(say("It explains what the scene already showed")), ...r.repeats.filter(kept).map(say("The scene already says this"))].filter((x) => scene.includes(x.quote));
      }).catch(() => null);
    const cast = (brief.voice.cards ?? []).filter((c) => c.name !== brief.player?.character);
    /** Speech that could be anyone's, one speaker at a time. Asked as one more voice rule, GLM let every flat line through. */
    const hear = (scene: string) =>
      twice(0, async (ms) => {
        const r = Speakers.parse(json((await call([{ role: "system", content: SPEAKERS }, { role: "user", content: `${shown}\n# New scene\n\n${scene}` }], "none", ms, true)).text));
        return r.people
          .filter((p) => p.name !== brief.player?.character)
          .flatMap((p) => p.lines.slice(0, 2).filter((k) => k.fix && k.fix !== k.quote).map((k) => ({ quote: k.quote, text: `"${k.quote}" should read "${k.fix}". It doesn't sound like ${p.name}` })))
          .filter((x) => scene.includes(x.quote));
      }).catch(() => null);
    /** Stock and flat narration, and the last line. */
    const narrate = (scene: string) =>
      twice(0, async (ms) => {
        const r = Narration.parse(json((await call([{ role: "system", content: NARRATION }, { role: "user", content: `${shown}\n# New scene\n\n${scene}` }], "none", ms, true)).text));
        const say = (why: string) => (k: { quote: string; fix: string }) => ({ quote: k.quote, text: `"${k.quote}" ${k.fix ? `should read "${k.fix}"` : "should go"}. ${why}` });
        const kept = (k: { quote: string; fix: string }) => k.fix !== k.quote && (!!k.fix || !fromBrief(brief, k.quote));
        return [...r.stock.filter(kept).map(say("Any story could have this line")), ...r.flat.filter(kept).map(say(`It doesn't sound like ${brief.viewpoint}`)), ...r.ending.slice(0, 1).filter(kept).map(say("The scene has to stop on the End on moment"))].filter((x) => scene.includes(x.quote));
      }).catch(() => null);
    /** `readers` at once, because each misses some, and the cutting editor beside them. A line two of them quote counts once. The dialogue and narration editors read only the first time: asked again, they'd go on rewording good lines. */
    const lookVoice = async (scene: string, readers: number) => {
      const full = readers > 1;
      const [cuts, said, told, ...all] = await Promise.all([hunt(scene), full && cast.length ? hear(scene) : [], full ? narrate(scene) : [], ...Array.from({ length: readers }, () => readVoice(scene))]);
      const reads = all.filter((x) => x !== null);
      if (!reads.length && !cuts) return null;
      const broken = new Map([...reads.flatMap((x) => x.broken), ...(cuts ?? []), ...(said ?? []), ...(told ?? [])].reverse().map((x) => [x.quote, x.text]));
      const seen = new Set(reads.flatMap((x) => x.seen));
      return { problems: [...[...broken.values()].reverse(), ...new Set(reads.flatMap((x) => x.loose))], all: !!cuts && !!said && !!told && reads.length > 0 && rules.every((_, i) => seen.has(i + 1)) };
    };
    const slips = (scene: string) => [...sceneSlips(brief, scene), ...voiceSlips(brief, scene), ...tooLong(brief, scene), ...reportedSpeech(scene), ...choppySlips(brief, scene), ...copiedNotes(brief, scene)];
    /** Both editors at once, so the second one adds no wait. */
    const review = async (scene: string, readers = 2) => {
      const [facts, voice] = await Promise.all([look(scene), lookVoice(scene, readers)]);
      return { facts, voice, problems: [...slips(scene), ...(facts?.problems ?? []), ...(voice?.problems ?? [])] };
    };

    let scene = await write(messages, 30_000);
    let { facts: notes, voice, problems } = await review(scene);
    let corrected = false;
    const short = tooShort(brief, scene);
    if (short.length && left() > CORRECTION_MS) {
      try {
        const again = await write([...messages, { role: "assistant", content: scene }, { role: "user", content: correct([...problems, ...short]) }], 30_000);
        // A correction that lost a third of the scene isn't a correction.
        if (wordCount(again) > wordCount(scene) * 0.66) {
          const after = await review(again);
          // Nor is one that broke more than it fixed.
          if (after.problems.length <= problems.length) {
            scene = again;
            corrected = true;
            ({ facts: notes, voice, problems } = after);
          }
        }
      } catch {
        // The first scene still stands, with its problems listed.
      }
    }
    // Small edits, not a rewrite: a rewrite fixes one slip and makes another. What an edit couldn't fix stays on the list.
    const fix = async () => {
      if (!problems.length || left() < EDIT_MS) return false;
      try {
        const numbered = problems.map((p, i) => `${i + 1}. ${p}`).join("\n");
        const { text } = await call([{ role: "system", content: EDIT }, { role: "user", content: `${shown}\n# Scene\n\n${scene}\n\nThe scene has ${wordCount(scene)} words and must keep at least ${rangeOf(brief).min}.\n\n# Problems\n\n${numbered}` }], "none", left(), true);
        const done = applyEdits(scene, Edits.parse(json(text)).edits);
        if (!done.applied.size || wordCount(done.scene) <= wordCount(scene) * 0.66) return false;
        const byCode = new Set(slips(scene));
        scene = done.scene;
        corrected = true;
        // An edit for one problem can take out the line another one quotes.
        const gone = (p: string) => {
          const line = /^(?:"(.+?)"|'(.+?)')(?=[\s.,:;])/s.exec(p);
          const quote = line?.[1] ?? line?.[2];
          // Two words or fewer may be a name or a rule's own words.
          return quote !== undefined && wordCount(quote) > 2 && !scene.includes(quote);
        };
        problems = [...slips(scene), ...problems.filter((p, i) => !byCode.has(p) && !done.applied.has(i + 1) && !gone(p))];
        return true;
      } catch {
        return false; // The scene still stands, with its problems listed.
      }
    };
    const edited = await fix();
    // Cuts can leave it under the campaign's length, or far from the number it aims for. This adds to beats that are there, and is dropped if code finds a new slip in it.
    const least = Math.max(rangeOf(brief).min, Math.round(brief.target_words * NEAR));
    if (wordCount(scene) < least && left() > EDIT_MS) {
      try {
        const add = Math.max(30, Math.round((least - wordCount(scene)) * ASK_FOR) + 20);
        const { text } = await call([{ role: "system", content: LONGER }, { role: "user", content: `${shown}\n# Scene\n\n${scene}\n\nAdd about ${add} words.` }], "none", left(), true);
        const longer = applyEdits(scene, Edits.parse(json(text)).edits).scene;
        if (wordCount(longer) > wordCount(scene) && wordCount(longer) <= rangeOf(brief).max && slips(longer).length <= slips(scene).length) {
          const before = new Set(slips(scene));
          scene = longer;
          corrected = true;
          problems = [...slips(scene), ...problems.filter((p) => !before.has(p))];
        }
      } catch {
        // A short scene is still fine to post.
      }
    }
    // The edits wrote new lines nobody has read, and one reading misses slips: both editors read it again, and get one more round. The notes for the next turn come from this reading, so they don't list what the edits took out.
    if (edited && left() > AGAIN_MS) {
      const again = await review(scene, 1);
      if (again.facts && again.voice) {
        ({ facts: notes, voice, problems } = again);
        await fix();
      }
    }
    problems = problems.filter((p) => !p.startsWith(FROM_NOTES));
    return { scene, words: { count: wordCount(scene), ...rangeOf(brief) }, problems: notes || problems.length ? problems : null, settled: notes?.settled ?? [], used: notes?.used ?? [], voiceChecked: !!voice?.all, planned: !!planned, corrected, cost };
  };
}

/** The reply to the GM: the scene, then what to do with it. */
export function renderWritten(w: WrittenScene): string {
  const list = (items: string[]) => (items.length ? bullets(items) : "- (none)");
  const check =
    w.problems === null
      ? "The scene could not be checked. Read it against your brief before posting."
      : w.problems.length
        ? `These may still be problems. Leave out any that is wrong, fix the rest with the smallest change that works, or call write_scene again:\n${bullets(w.problems)}`
        : "The editors found no problems.";
  return [
    `# Scene\n\n${w.scene}`,
    `---\n\n# For the GM (don't show)\n\nBefore posting, read the scene once against the pages of everyone in it and your brief: bodies and injuries, numbers, names, who holds what, what each person knows. Fix a wrong fact with the smallest change that works. Fix what the check below lists too. Otherwise post it word for word as your reply: don't polish, shorten, retell or add to it. If a campaign rule has you check the voice before posting, change only the words that break a rule and keep every other sentence as it stands, then check the words you wrote against the same rules. If more than about five lines need work, call write_scene again with those lines in \`fixes\`.${w.planned ? "" : " It was written without a plan, because planning failed."}`,
    `## Check\n${check}${w.voiceChecked ? "" : "\nThe voice rules were only partly checked. Read the scene against them yourself."}`,
    `## Length\n${w.words.count} words; asked for ${w.words.min} to ${w.words.max}.${w.words.count < w.words.min ? " It came out short. Post it as it is: don't pad it." : ""}`,
    `## Settled details (log what lasts; pass these in \`settled\` next time)\n${list(w.settled)}`,
    `## Already used (pass these in \`used\` next time)\n${list(w.used)}`,
  ].join("\n\n");
}
