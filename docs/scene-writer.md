# Scenes written by GLM (`write_scene`)

An optional tool. The GM (Claude) decides what happens and passes a brief; GLM 5.2, through OpenRouter, plans the scene,
writes it, checks it against the brief and corrects it once. The tool saves nothing. It works with or without a campaign,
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

- Code checks each scene for wording copied from the voice sample or a voice card, names the brief doesn't give, and a scene well under the length asked for (`sceneSlips`, `tooShort`). These go to GLM for its one correction, along with what its own check finds. GLM is asked for a quarter more words than the brief wants, because it writes short.
- GLM's check misses small errors of fact, so the GM reads every scene against the wiki before posting it.
- A brief that repeats four or more words in a row of something the PC doesn't know about a page in the scene is refused before anything is sent (`RulesEngine.briefLeaks`). A reworded secret still gets through, so the GM prompt says to leave secrets out.
- claude.ai drops a tool call after about 240 seconds. The writer stops starting new steps before that and returns the best scene it has. The `/mcp` route's limit is 240 seconds for the same reason.
- The brief, with the voice sample and the facts in it, goes to OpenRouter and the company running the model.
