# Voice drift (drift reduction)

`measure.mjs` counts default-voice tells and a few style numbers in GM narration. No model, no API key.

```
node eval/drift/measure.mjs narration.md --sample voice-sample.txt --avoid "phrase one; phrase two"
node eval/drift/measure.mjs narration.md --json
```

- Paste only the GM's replies into `narration.md`, with a line holding just `---` between replies. With three or more replies it also compares the first third of the chat with the last third, which is where drift shows.
- Tells are the built-in phrases in `packages/core/src/rules/tells.json` (the same list `get_context` hands the GM as phrases to avoid), plus anything in `--avoid` (the campaign's own avoid list).
- Numbers: tells per 1,000 words, dashes per 1,000 words, sentence length (mean ± spread), the share of one-sentence paragraphs, and paragraphs that open with the same word as the one before.

The fixed probe-scene drift test that needs API credits is planned as round 4.
