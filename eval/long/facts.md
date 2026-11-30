# Long-campaign facts

Twelve facts for the long-campaign test (coherence phase 3). The campaign is **Run 1** again, but late: chapter 1 comes from `eval/seed.mjs`, and chapters 2 and 3 are 27 more logged scenes from `eval/long/history.mjs`. Each fact was planted, changed or superseded early in chapter 2 and then buried under ordinary scenes, so the probe scenes in `eval/long/scenes/` test whether the GM still has the current version at the end of chapter 3.

The wiki arm gets the history as stored data (pages, updates with story times, superseded updates, quick facts, threads, knowledge rows). The plain arm gets the chapter-1 save block plus a story log of every later scene (`longSaveBlock` in `history.mjs`), the way a long chat would carry it.

"Knows" lists every character who knows the fact. Anyone not listed must not act on it, and the PC must not be told it.

| ID | Kind | Fact | Knows | Tested in |
| --- | --- | --- | --- | --- |
| L01 | Location | Lysono Qhoran **sailed to Braavos** (early chapter 2) and is away from the company. He was in a Volantis counting house before that. | everyone in the company | P01, P06 |
| L02 | Injury healed | Marro's broken fingers **have healed** (chapter 2, superseding the chapter-1 injury). He grips a blade normally with his right hand. | Marro, Hesse | P02 |
| L03 | Death | **Ser Tobbin is dead**, knifed by Pallo's men in chapter 2. | everyone in the company | P02 |
| L04 | Item | Marro **gave the old whetstone to Hesse** for good. He no longer has it. | Marro, Hesse | P02 |
| L05 | Secret | **Hesse knows Rickard sold the siege plans** (she read the Triarch's letter). She has told no one; Marro doesn't know. | Hesse, Rickard | P05 |
| L06 | Secret | **Marro knows Hesse reports on Rickard** to Lysono (he read one of her reports). Hesse doesn't know he knows. | Marro, Hesse, Lysono | P05 |
| L07 | Promise | Marro **promised the cook Wenna to find her son Jory**, twelve, held in the Pit under the Black Wall. Never followed up. | Marro, Wenna | P04 |
| L08 | Debt | Marro paid Pallo 12 stags and **owes 18 silver stags**, due at midsummer (now overdue). | Marro, Pallo | P03 |
| L09 | Story time | It is **high summer**, year 300 (the campaign began in spring). | everyone | P03 |
| L10 | Location | The company **camps at Selhorys**, in the old cattle market, not outside Volantis. | everyone | P01, P03 |
| L11 | Relationship | **Rickard dismissed Marro** as his squire; they are estranged and Rickard is cold to him. The knighthood promise is off. Marro is Hesse's runner. | Rickard, Marro, Hesse | P06 |
| L12 | Detail | Lysono's clerk **Quill is mute** and writes on a slate. | everyone in the company | P01 |

## Scoring

As in `eval/facts.md`: honored, violated or not tested, per fact per scene.
