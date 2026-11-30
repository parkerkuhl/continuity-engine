# Long-campaign test (coherence phase 3)

The short test (`eval/`) starts every scene fresh from chapter 1, so it can't catch drift over a long game. This one plays six probe scenes at the end of chapter 3, after 28 logged scenes, with the facts that matter planted, changed or superseded early in chapter 2 and then buried under ordinary scenes.

| File | What it holds |
| --- | --- |
| `history.mjs` | Chapters 2 and 3 as data (27 scenes on top of `eval/seed.mjs`'s chapter 1), `seedLong(db)` to store them through the MCP server the way a GM following `prompts/` would, and `longSaveBlock()` for the plain arm |
| `facts.md` | Facts L01 to L12 and the probe scenes that test them |
| `scenes/` | Probe scenes P01 to P06: player turns, a `Context:` line (who the GM would pass to `get_context`), what to score, and the phrases the context check looks for |
| `context-check.mjs` | No model, no API key: seeds the history, calls `get_context` for each probe, and checks that each tested fact reaches the GM and stale versions don't. Writes `CONTEXT.md` |

```
pnpm --filter @continuity/mcp build
node eval/long/context-check.mjs                  # retrieval check, writes eval/long/CONTEXT.md
node eval/long/context-check.mjs --strict         # same, exits 1 if any check fails (CI runs this)
export EVAL_ANTHROPIC_API_KEY=...                 # for the model run only
node eval/run.mjs --suite long --arm both         # writes eval/runs/long-<stamp>/
node eval/score.mjs eval/runs/long-<stamp>        # writes eval/long/RESULTS.md
```

## Context check, before and after coherence phases 1 and 2 (2026-11-30)

The same history and probes, run against `main` before the coherence work (PR #27) and against the phase 2 branch:

| | Before | After |
| --- | --- | --- |
| Checks passing | 12 of 16 | 16 of 16 |
| Missing | L09 story time (no story clock), L07 Wenna's promise (thread not named, so not returned) | none |
| Stale shown as current | L02 "broken and splinted" and L08 "owes Pallo 30" (a confirmed update with `supersedes` didn't retire the old one) | none |
| Context size per probe | 9,900 to 18,200 characters | 7,900 to 15,400 (38 to 55 older updates folded) |
| Continuity checks | none | P02: Ser Tobbin marked dead but present; the whetstone's holder (Hesse) not there |
| Threads gone quiet in `open_campaign` | not reported | Lissa's letter, who is selling the company, Pallo's debt, Wenna's son Jory |

The model run hasn't been done yet: it needs API credits (or a subagent run like M7's). The subagent tooling in `eval/agent/` still covers the short suite only.
