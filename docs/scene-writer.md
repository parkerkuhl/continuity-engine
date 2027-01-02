# Scenes written by GLM (`write_scene`)

An optional tool. The GM (Claude) decides what happens and passes a brief; GLM 5.2, through OpenRouter, plans the scene,
writes it, checks it against the brief and the voice rules, and fixes what the checks find with small edits. The tool saves nothing. It works with or without a campaign,
so any project that has this connector can use it.

## Turn it on (once)

Set these in Vercel (Production), then redeploy. Without both, the tool isn't listed and nothing else changes.

| Variable | Value |
| --- | --- |
| `OPENROUTER_API_KEY` | An OpenRouter key. Give it its own spending limit: that is the only cap on what this tool can spend |
| `SCENE_WRITER_USERS` | The account ids allowed to use it, separated by commas (`users.id`, the Supabase user id). Other accounts never see the tool |

Locally, the stdio server only needs `OPENROUTER_API_KEY`.

## Use it in a project

1. Turn on the Continuity Engine connector.
2. Add `prompts/40-glm-writer.md` to the project's instructions.

For a game with no campaign in the wiki, the GM passes `voice` itself and leaves `campaign_id` out.

## What it guards

- Code checks each scene for wording copied from the voice sample or a voice card, names the brief doesn't give, and a scene well under the length asked for (`sceneSlips`, `tooShort`). A scene that came out short is written again once. Every other problem, from code or from GLM's own checks, goes to one last GLM call that returns small edits (find these words, put these in their place), and code applies them (`applyEdits`); a full rewrite tended to fix one slip and make another. What no edit reached is listed for the GM. GLM is asked for a quarter more words than the brief wants, because it writes short, with a share of the words for each beat. It writes with thinking off: left on, it drafted the whole scene over and over in its thinking until the reply ran out, and the scene came back empty.
- Length follows the campaign's `turn_length` setting (`turnLength` reads a range, "aim near N" or one number out of the text), unless the call gives `target_words`; with neither, about 300 words. After the small edits, a scene that fell under the range, or under 80% of the number aimed for, gets one more small call that adds to beats already there; a scene over it is cut back by the edits. The reply gives the word count.
- The campaign's voice rulings go to GLM as numbered rules, the ones that keep slipping first. After the scene, code counts what it can (comparisons, watched words, avoid-list phrases, patterns the rules name, sentence openings: `voiceSlips`), and a second GLM check, run at the same time as the first, reads for the rest. A game with no campaign can pass `voice.rules` and `voice.interior`.
- The line editor answers for every voice rule and avoid-list habit by number, so none is skipped and a rule that asks for something (a temper, a smell, slang) counts as broken when it's missing. Two line editors read at once, because each misses some, with thinking off: with it on, GLM went over the rules until the reply ran out. After the edits the facts editor and one line editor read the scene again, what they still find gets one more round, and the settled and used lists come from that reading. A rule against British idiom also turns on a built-in list of common ones (`BRITISH`).
- A cutting editor (`HUNT`) reads beside the line editors, first time and second, for two faults only: lines that explain what the scene showed, and things said twice. Asked about these at the end of a longer list, the line editor missed most of them.
- The facts editor lists what the scene states about the past, bodies, who has what, places, numbers and reasons, and where the brief gives each. What the brief doesn't give goes back to be cut, unless invention is open. It also looks for lines that make no sense where they stand.
- A line that carries a beat or a fact is never cut for explaining or repeating (`fromBrief`). A plan with fewer beats than the brief is asked for again: GLM once stopped after three, and the scene skipped the middle of the story.
- Speech told instead of spoken ("Ana says the gate is shut") goes back to be put in quotation marks (`reportedSpeech`), and the plan writes each line out after the speaker's name.
- Code counts short fragments and sentences with no subject (`choppySlips`): three in a row, or more than 22% of a scene's sentences, unless the campaign's voice sample has more or its voice is described as clipped.
- Narration that copies six words in a row from the beats in three places or more is sent back to be told in the character's voice (`copiedNotes`).
- The same oath more than twice in a scene is a problem too: a rule that asks for swearing got it in every paragraph.
- `fixes` carries lines the user had corrected, as they were and as they should read, to the writer and the editor. Nothing stores them: the GM passes them while the chat lasts.
- The brief's words for what someone says are treated as a summary, so the plan and the writer word each line by the speaker's card. A dialogue editor (`SPEAKERS`) then takes the speakers one by one and rewords lines anyone could have said, mottos and missing oaths; only a line the brief puts in quotation marks is left as it is. Before this, lines copied from the brief went through unchecked, because the editors were told to leave what a beat asks for.
- A narration editor (`NARRATION`) looks for stock lines, for places where the viewpoint character would have something to say and the narration only reports, and for an ending that isn't the End on moment. Code finds the commonest stock lines too (`STOCK`). Both editors read the first draft only.
- The player's own character's voice card goes along as the narrator's voice (`refreshVoice` returns it as `pcCard`). The GM's block leaves it out, and the writer used to miss it for the same reason.
- Voice cards come from the brief's `present`, not from the scene open in the wiki, which may be an earlier one.
- GLM's check misses small errors of fact, so the GM reads every scene against the wiki before posting it.
- A brief that repeats four or more words in a row of something the PC doesn't know about a page in the scene is refused before anything is sent (`RulesEngine.briefLeaks`). A reworded secret still gets through, so the GM prompt says to leave secrets out.
- claude.ai drops a tool call after about 240 seconds. The writer stops starting new steps before that and returns the best scene it has. The `/mcp` route's limit is 240 seconds for the same reason.
- The brief, with the voice sample and the facts in it, goes to OpenRouter and the company running the model.
