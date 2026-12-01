# CLAUDE.md

Guidance for Claude Code in this repo. `SPEC.md` is the source of truth; this file only summarizes it.

## Ground rules

- **Never edit `SPEC.md` without asking Parker first.** If code and spec disagree, stop and ask; don't silently change either.
- Build one milestone at a time. Don't start the next milestone until the current one's acceptance checks pass.
- TypeScript strict everywhere. Tests with Vitest. Zod for every tool input and every stored JSON field.
- The storage layer sits behind one interface (`Storage` in `packages/core/src/storage/types.ts`) so the SQLite backend and the later Postgres backend are swappable. Nothing outside `packages/core` touches the database.
- Every write path goes through the rules engine (Milestone 2). No MCP tool or web action writes to storage directly.
- Nothing is hard-deleted in the MVP. Every change writes exactly one `versions` row.

## What the product is

A wiki and rules server that an AI game master (Claude, over MCP) reads before every scene and updates after it, so long interactive-fiction campaigns keep continuity. The server stores the world, enforces canon rules, and hands Claude only the context each scene needs. A local web app lets the user browse, edit, review AI updates and toggle GM spoilers.

## Architecture

```
apps/mcp   (stdio MCP server, M3)  ─┐
apps/web   (Next.js, M5)           ─┼─> packages/core ──> SQLite (better-sqlite3 + Drizzle, FTS5)
                                    │     schema, storage interface, rules engine,
                                    │     alias resolution, search, Markdown export/import
```

- **Stack:** Node 20+, pnpm workspaces, TypeScript strict, Drizzle ORM over better-sqlite3, FTS5 for search, Zod, Vitest. Web is Next.js + Tailwind (M5). MCP uses the official TypeScript SDK (M3).
- **Two data layers:** world rows (`campaign_id` null) are shared canon; campaign rows belong to one playthrough and win over world rows for that campaign. A campaign section with the same `key` overrides the world section.
- **Schema portability:** the schema must port to Postgres unchanged. Ids are text UUIDs, timestamps are ISO strings, arrays and objects are JSON text validated by Zod.
- **Search:** `entities_fts` (FTS5) holds one row per entity over name, aliases, summary and all section bodies. Storage refreshes it inside the same transaction as each entity or section write. It is a derived index, not a "write" (no `versions` row).

### packages/core layout

| Path | What it holds |
| --- | --- |
| `src/schema.ts` | Drizzle schema for every table in SPEC "Data model" |
| `drizzle/` | Generated migrations (`pnpm --filter @continuity/core db:generate`), plus a hand-written one for FTS5 |
| `src/db.ts` | Opens a database file (or `:memory:`) and applies migrations |
| `src/enums.ts` | Zod enums and JSON field schemas shared by storage, rules and tools |
| `src/slug.ts` | `slugify` (lowercase kebab-case) and fuzzy matching helpers |
| `src/storage/types.ts` | The `Storage` interface. The only API the rest of the code uses |
| `src/storage/sqlite.ts` | SQLite implementation |
| `src/markdown/` | Entity page format (front matter + `##` sections), world export/import (`world.ts`), campaign export/import (`campaign.ts`), multi-section file helpers (`multi.ts`) and timeline entries (`timeline-file.ts`) |
| `src/rules/` | Rules engine (`engine.ts`), precedence and context assembly (`precedence.ts`), continuity checks (`checks.ts`), refusal values (`result.ts`), web read models and the player view (`views.ts`), Timeline page line reader (`timeline.ts`) |

### apps/mcp layout

| Path | What it holds |
| --- | --- |
| `src/server.ts` | `createServer(engine)`: registers every tool (24: the SPEC's 22, `who_knows`, `amend_log` and `refresh_voice` included, plus `read_timeline` and `write_timeline`) with Zod input schemas; keeps one open session per campaign |
| `src/render.ts` | Compact Markdown for each result; secrets go in a final `GM ONLY` block |
| `src/index.ts` | stdio entry point (`CONTINUITY_DB`, default `~/.continuity-engine/continuity.db`) |
| `build.mjs` | esbuild bundle to `dist/bin/server.js`, migrations copied to `dist/drizzle` |
| `README.md` | Build and Claude Desktop setup |

### apps/web layout

| Path | What it holds |
| --- | --- |
| `lib/server.ts` | The one `RulesEngine` + `WebViews` per process, on `CONTINUITY_DB`; world and campaign scopes |
| `app/actions.ts` | Server actions; each calls `RulesEngine` or `WebViews` only |
| `app/` | Routes: `/` home, `/w/[worldId]` world wiki (plus `review` for drafted pages), `/c/[campaignId]` dashboard, `wiki`, `e/[slug]`, `review`, `gm`, `health`, plus `timeline` under both a world and a campaign |
| `components/` | App shell (dark sidebar; top bar with search and the Player view / GM view spoiler switch), wiki browser, entity view, inline editor with the edit-confirm dialog, update cards. Styling follows Parker's UI design: tokens in `app/globals.css`, Inter and Source Serif 4 self-hosted via @fontsource |
| `e2e/run.mjs` | Browser run of the M5 acceptance checks and the M6 page review against the real MCP server and `next start` |

## Conventions

- **Writes:** every `Storage` write method takes a `WriteMeta` (`author: ai | user`, optional `editKind: retcon | forward`, optional `reason`) and runs in one transaction that also inserts exactly one `versions` row. A failed write rolls back and leaves no `versions` row.
- **Slugs and tags:** lowercase kebab-case. Entity slugs are unique per world. Section keys are unique per entity and layer; `summary` is reserved (it maps to the entity's `summary` field).
- **Section bodies** are Markdown and may not contain a level-2 heading (`## `) outside a code fence, because `##` delimits sections in the page format. Use `###` or deeper.
- **Alias resolution:** a reference (slug, name, alias or id) is slugified and matched against each entity's slug, name and aliases in the world plus the given campaign. Unknown references return the closest matches and are never auto-created. Two matches return `ambiguous`.
- **Export layout** (SPEC "Page format and export layout"): `worlds/<world-slug>/00-load-guide.md` is generated and carries the world's own fields in its front matter. Entities go to `characters/`, `places/`, `factions/`, `items/`, `setting/` (concept and rule), and `events/` (event). Concept entities with slug `glossary` or `timeline` go to the world root as `glossary.md` and `timeline.md`. A campaign export (`src/markdown/campaign.ts`) holds its world plus `campaigns/<campaign-slug>/`: `campaign.md` (fields in front matter), `voice-anchor.md`, `rulings.md`, `pc.md`, `overlays/<type folder>/<slug>.md` (a world page's campaign sections with `overlay: true`, or a whole campaign-only page; section knowers in front matter as `knows` / `world_knows`), `threads.md`, `chapters/ch-NN.md` (summary plus `## Scene N`), `log/NNNN.md` (one update each, references by slug and seq, scenes as `ch-NN-sN`) and `gm/<kind>/<key>.md`. Headings in multi-section campaign files carry fields as a YAML flow map comment, and body lines starting `## ` are written `\## `. Import creates the bundled world as a new world, or joins an existing world by id; it checks every reference before writing. Rulings' and scenes' creation times are not exported.
- **Bookkeeping is not content:** sessions, reads and `campaigns.last_session_at` (all written by `openSession`/`recordReads`/`closeSession`) and the FTS index write no `versions` row.
- **Rules engine** (`src/rules/`): `RulesEngine` checks every rule before writing anything. AI calls carry a session id from `openCampaign`; user calls are the web app's. AI page edits during play apply directly to the page (an existing section is changed where it lives; a new section joins the entity's own layer), and every change, AI or user, shows in `RulesEngine.changelog` (built from `versions`). Tags are a fixed set of types for now: a `ch-NN` time tag or an entity (character, place, faction, item, event, concept, rule); `log_scene` results report each tag's type. Free-form tags are planned for later. `updates.conflicts_with` (added in M2 with Parker's OK; not yet in the SPEC data model table) links a parked update to the update or locked section it clashes with.
- **Player view** (`WebViews`, spoilers off): public sections, plus secret sections and updates with the PC (the entity named on the PC sheet) as a knower; no GM notes. A campaign keeps its toggle in `campaigns.spoilers_on`; world-only screens use a cookie. The review queue follows the toggle too.
- **Entity page outline** (`OUTLINES` in `views.ts`): each type has a standard list of sections (a character has Background, Appearance, Personality, Wants, Relationships, Inventory). It is a display aid only. A missing slot shows empty with a Write button, which goes through `addSection`, and nothing is stored until the user writes it. In a campaign, `WebViews.entity` also returns a `profile` built from play: relationship and item updates, co-appearances, what the entity knows, scenes, tagged threads, and the PC sheet. All of it follows the player view.
- **Page status** (M6, SPEC "Approval modes"): `entities.status` is proposed, confirmed or rejected. A page Claude creates follows its layer's approval mode (`pageStatusFor`: campaign mode with a new page as major; world default mode, mixed counting as review); `confirm_import` pages are confirmed. Proposed pages rank 4 and are labeled `PROPOSED PAGE`. The user approves or rejects them in the review queue (`RulesEngine.approvePage`/`rejectPage`); a rejected page keeps its row, gets a `-rejected-<id>` slug suffix and drops out of `listEntities`, resolution and search. `edit_entity` takes `world_id` while building a world (no session, no read needed; a changed confirmed page goes back to proposed) and `source` (never ruling). Worlds have `as_of_story_time` (`create_world`/`update_world` `as_of`); new campaigns start from it. `log_scene` `secrets_learned` writes section `knowledge` rows (`Storage.addSectionKnowers`).
- **Who knows a page edit** (UX review #1, Parker's OK): during play `edit_entity` takes `knows`; when the PC isn't in it, a change to a public section goes to a campaign secret section `<key>-secret` with those characters as knowers (a summary change is refused), so the player view shows it only after `log_scene` `secrets_learned` names the PC.
- **What the AI changed** (UX review #3, #4, #9): each section shows who last wrote it, the scene and when (`WebViews.entity` `latest`, from `versions`); the review queue's Page changes group lists the GM's play edits not yet reviewed (`WebViews.pageChanges`; Keep is a browser cookie per campaign, Undo is `restoreVersion`); History and the edit dialog show a word diff (`wordDiff`, `@continuity/core/diff`).
- **UX review phase 5** (2026-11-28): search quick-jump (`components/quick-jump.tsx`) and match reasons (`WebViews.whyMatched`); page-name auto-links (`autolink`, `@continuity/core/autolink`, rendering only); `userEditSection`/`userEditEntity` take `expectedBody`/`expectedSummary` and refuse `stale`; the review queue groups by scene (`UpdateView.scene`, `pcKnows`, `at`; `WebViews.approveVisibleScene`); `WebViews.lookup` resolves alias URLs; per-request `cache()` read helpers in `lib/server.ts` (`wikiView`, `reviewQueue`, `pageQueue`, `dashboard`); `theme` cookie sets `data-theme`.
- **Tests** live in `packages/core/test`, run against an in-memory database, and are named after the acceptance check they cover.

## Commands

```
pnpm install
pnpm test          # all packages (CI: .github/workflows/ci.yml also runs test:pglite and the long context check)
pnpm typecheck
pnpm --filter @continuity/core db:generate   # after changing src/schema.ts
pnpm --filter @continuity/mcp build          # bundle the MCP server for Claude Desktop
pnpm --filter @continuity/web dev            # web app on http://localhost:3100
pnpm --filter @continuity/web e2e            # browser acceptance run (build mcp and web first)
```

## Milestones

- [x] **Milestone 1, Storage core** (done 2026-11-23, PR #2): monorepo scaffold, Drizzle schema and migrations, storage interface, one `versions` row per write, alias resolution, FTS5 search, Markdown export and import of a world.
- [x] **Milestone 2, Rules engine** (done 2026-11-24, PR #3): sessions and reads, every server-enforced rule, changelog, tag types.
- [x] **Milestone 3, MCP server (local)** (accepted 2026-11-24, PR #4; Parker still runs the Claude Desktop check by hand): stdio server with every SPEC tool, `GM ONLY` block, README setup.
- [x] **Milestone 4, Prompt modules** (accepted 2026-11-24, PR #5; Parker still plays the test chapter by hand): the four modules in `prompts/`, plus `update_campaign` and a fuller `open_campaign` (SPEC.md updated with Parker's OK).
- [x] **Milestone 5, Web app** (accepted 2026-11-24, PR #6): Next.js app in `apps/web` with every SPEC screen, styled to Parker's UI design, plus a per-type entity outline and a profile drawn from play.
- [x] **Milestone 6, Phase 0 flows** (accepted 2026-11-24, PR #7): interview with page approval, multi-file import checks, unverified labels, world as-of moment, secrets learned.
- [x] **Milestone 7, Evaluation** (PR #8): the continuity test in SPEC "Evaluation", results in `eval/RESULTS.md`.
- [x] **Milestone 8, Remote** (accepted 2026-11-24, PR #9; voice sample PR #10, auto-refresh PR #11, To the PC labels PR #12): Postgres (Supabase), sign-in, remote MCP endpoint for Claude's custom connector, Vercel. See `docs/remote.md`.

## Prompt modules (Milestone 4)

`prompts/` holds the GM prompt as four modules (SPEC "GM prompt refactor"): `00-protocol.md` (when to call each tool, always loaded), `10-worldbuilding.md` (Phase 0), `20-intake.md` (Phases 1 and 2, hidden story design), `30-play.md` (play rules and OOC commands). The storytelling rules come from Parker's GM prompt; its storage duties live in the server. Added in M4 with Parker's OK (SPEC.md updated): an `update_campaign` tool (settings, as-of moment, PC sheet outside a scene), and `open_campaign` also returns every ruling and this chapter's logged scenes. `close_chapter` restarts the voice-audit scene count, since the play module audits at every chapter opening. Every tool name, argument and enum value a module mentions in a code span must match `apps/mcp/src/server.ts`; `apps/mcp/test/m4-prompts.test.ts` checks this.

## Milestone 6, Phase 0 flows (done)

Added in M6 with Parker's OK (SPEC.md updated): page status, `worlds.as_of_story_time`, the `update_world` tool, `edit_entity` `world_id` and `source`, and `log_scene` `secrets_learned`.

## Milestone 7, Evaluation (done)

`eval/` is a workspace package: `seed.mjs`, `run.mjs` (Claude API), `score.mjs`; results in `eval/RESULTS.md`. See `eval/README.md`.

## Current milestone: Milestone 8, Remote

Scope and checks: SPEC "Milestone 8". Setup and layout: `docs/remote.md`.

- **Two backends:** `SqliteStorage` (local) and `PgStorage` (`src/storage/pg.ts`, Drizzle pg-core, `entities_search` tsvector table instead of FTS5). `schema-pg.ts` mirrors `schema.ts` (`test/m8-schema-parity.test.ts`); Postgres migrations live in `drizzle-pg/` (`pnpm --filter @continuity/core db:generate:pg`). The core suite runs on either: `CONTINUITY_TEST_BACKEND=pglite|postgres` (`test:pglite`, `test:pg`).
- **Per-account access:** `scopeStorage(storage, userId)` hides every world and campaign the account has no `permissions` row for (lookups read as missing, so engine paths refuse with `not_found`). M8 uses `owner` rows only; sharing is planned in SPEC "Later: sharing and invites". `RulesEngine` takes `{ ownerId, imports }`.
- **Remote state:** `src/remote/store.ts` (`schema-remote.ts`, Postgres only): OAuth clients, codes and tokens (hashed), and pending imports. Infrastructure, not content: no `versions` rows; pending imports are deleted on confirm.
- **Stateless MCP:** `createServer(engine, { stateless: true })` looks up a campaign's open session with `Storage.getOpenSession`. The HTTP endpoint is `apps/web/app/mcp/route.ts`.
- **Web remote mode** (`CONTINUITY_DATABASE_URL` set): `app()` is per request and scoped to the Supabase user; `proxy.ts` (Next 16 name for middleware) sends signed-out visitors to `/login`. Without it the web app is the local M5 app.
- **M7 follow-ups (fixed in M8 with Parker's OK):** `get_context`/`read_entity` put updates the PC doesn't know (and what an NPC knows that the PC doesn't) in the GM ONLY block (`assembleEntityContext` takes the PC id); the protocol module tells the GM to read every entity it will update before `log_scene`.

- **Voice sample (added after the M8 build with Parker's OK, SPEC updated):** the campaign dashboard ("Campaign settings") has a Voice card where the user reads and edits the voice anchor (`RulesEngine.editVoiceAnchor`, allowed at any time, keeps voice rulings and the audit count). `get_context` returns the anchor so Claude writes every scene against the sample; `log_scene` sets `voiceAuditDue` every `VOICE_AUDIT_SCENES` (4) scenes; a user edit shows in the changelog and the `open_campaign` change feed (the audit-count bookkeeping alone does not).

- **Timelines (after M8, Parker's pick, 2026-11-28; SPEC change pending his OK):** `timeline_entries` (world rows, plus a campaign's own rows among them by `position`, a real; `when` is free text, so order is `position` only; `removed` instead of delete; `versions` object type `timeline_entry`, restorable). `RulesEngine.readTimeline`/`writeTimeline` (MCP `read_timeline`/`write_timeline`: `world_id` while building, `campaign_id` in play where new entries join the campaign; `after` an entry id or "start"; `remove` true/false) and `userWriteTimeline` (web). `entriesFromTimelinePage` turns an older Timeline page's `- **Year 201**: ...` lines into entries. Secret entries have knowers (`knowledge` rows, target `timeline_entry`): `write_timeline` `knows` and `log_scene` `secrets_learned` `{timeline_entry, by}` add them, and the player view shows a secret entry once the PC knows it (GM view lists who knows). Read models: `WebViews.worldTimeline` and `campaignTimeline` (world history, then chapter > scene > saved updates, player view applied, rejected updates left out). Export: `timeline-entries.md` in the world folder and in the campaign folder (`position` kept; the campaign file carries knowers: `knows` on its own entries, front matter `world_knows` keyed by world entry position).

- **UI passes 1 and 2 (after M8, Parker's pick):** the wiki groups pages by type and has a Cards / List switch (`?view=list`); a missing To the PC label shows as one line above the grid, not a pill per card (`cleanLabel` trims trailing punctuation). The PC sheet lists bonds and inventory instead of pills. Campaign settings opens with a What's next strip, then two columns with Voice full width. Entity pages have tabs (`?tab=updates|knows|history`, default Page). The Page tab has an On this page menu; unwritten outline slots with nothing from play fold into one "Not written yet" line (`EmptySlots`), and Add a section opens on demand. Updates are one-line rows that expand.

- **To the PC label (added after the M8 build with Parker's OK, SPEC updated):** each character other than the PC has a campaign section `to-the-pc` (`TO_PC_KEY` in `engine.ts`), such as "Older brother". `edit_entity` always writes it in the campaign layer, even on a world character. `WebViews.wiki` rows carry `toPc` (player view applies); wiki cards show it as a chip and the character page under the name, with a "To the PC" outline slot first. `open_campaign` returns `missingToPc` so the GM backfills labels (`prompts/30-play.md`).

- **Gap list Phase 1 (2026-11-29, Parker approved the gap list plan and its SPEC changes for phases 2 to 6):** read views from stored data, player view applied. `WebViews.cast` (`/c/[id]/cast`: characters met in logged scenes with the PC, most recent first, then labelled characters not seen yet), `WebViews.mentionedIn` (entity page aside; `mentions` in `@continuity/core/autolink`: whole words or `[[links]]`, outside code), `WebViews.worldHome` (cards at the top of `/w/[id]`), Story so far (`/c/[id]/story`, from `campaignTimeline`, print stylesheet in `globals.css`), and CSS-only hover cards on page links (`HoverLink` in `components/markdown.tsx`, targets from `pageLinks` in `lib/server.ts`). SPEC.md now also describes phases 2 to 6 (quests, quick facts, images, nested pages, glossary and importers); those aren't built yet.

- **Gap list Phase 3, quick facts (2026-11-29; Phase 2 quests dropped at Parker's request):** `entities.facts` (JSON `Fact[]`: `field`, `value`, `campaignId` null for world, `visibility`); fields per type in `FACT_FIELDS` (`enums.ts`), kinds text, page (stores the page id) and choice. A campaign fact wins over the world fact for the same field (`effectiveFacts`, `rules/facts.ts`). `edit_entity`/`create_entity` take `facts` (during play they go to the campaign layer; with `knows` lacking the PC they're secret with knowers, `knowledge` target `fact`), `log_scene` `secrets_learned` takes `{entity, fact, by}`, the web app uses `userSetFacts`. Shown in `get_context`/`read_entity` (secret ones in GM ONLY), the entity page sidebar (`components/quick-facts.tsx`, editable) and the Cast page. Export: page front matter `facts` (`markdown/facts-file.ts`); campaign overlays carry the campaign layer.

- **Gap list Phase 4, images (2026-11-29):** `entities.image` and `worlds.cover` (`ImageRef`: file store `key` `<owner id>/<uuid>.<ext>`, `alt`, `uploadedBy`). Files sit behind `FileStore` (`src/files.ts`: `LocalFileStore`, `images/` next to the SQLite file; `MemoryFileStore` in tests; `supabaseFiles()` in `apps/web/lib/files.ts`, private bucket `images`, setup SQL in `docs/remote.md`); never deleted, so restore works. Web only: `RulesEngine.userSetImage` (PNG/JPEG/WebP, 2 MB; the web app resizes to 1600 px WebP with sharp in `prepareUpload`), `readImage`; served by `app/img/[...key]`. The GM reads only "Has an image". Export: front matter `image: {file, alt}` (load guide `cover`, file `images/_cover.<ext>`), the bytes from `exportImages` go in each export's `images/` folder in the zip; import takes them back (a missing file means no image).

- **Gap list Phase 5, nested pages (2026-11-29; quest lines removed from SPEC.md with Parker's OK):** `entities.parent_id` (same world; a world page can't sit inside a campaign-only page; no loops, checked in `parentRule` plus a chain walk in storage and in `RulesEngine.parentFor`). `create_entity`/`edit_entity` take `parent` (null takes it out); `get_context`/`read_entity` show "Inside: A › B" (`EntityContext.parents`); web `userSetParent`; restore brings the parent back. `WebViews.entity` returns `parents` and `children`: breadcrumbs, an "Inside <page>" sidebar card with the move form (`components/page-place.tsx`), and a Tree layout on the wiki (`?view=tree`). Export: front matter `parent: <slug>`, set after every page exists on import.

- **Gap list Phase 6, glossary and importers (2026-11-29):** glossary terms come from the world's `glossary` concept page (`rules/glossary.ts`: each section is a category; a term is a `- **Term**: meaning` line or a `###` heading; a `###` heading with list terms under it is a subcategory). `get_context` returns `glossary` (terms named in its rulings, summaries, sections and updates; secret ones in GM ONLY); `WebViews.glossary` feeds `/w/[id]/glossary` and `/c/[id]/glossary` (player view applied). Importers (`src/import/`): `bundleWorld` turns `ForeignPage`s into a world bundle whose pages are `source: canon`, `status: proposed`, then the normal `importWorld` runs; `convertObsidian` reads a zipped vault (type from front matter, tags or folder; folder notes become parents; `[[links]]` kept). `convertLegendKeeper` reads a LegendKeeper project .json (resources nest by `parentId`; the first page document is the body, other page documents become sections, maps and images are left out; mentions and atlas links become `[[links]]`; Secret blocks, hidden documents and hidden resources become secret; types from tags, priority order in `typeFromWords`). The home page Import takes a .zip or .json and opens the new world's review queue. World Anvil and Kanka converters wait for sample exports from Parker.

- **Coherence phase 1 (2026-11-29, Parker asked for all seven coherence ideas; SPEC updated):** `get_context` returns `recap` (campaign as-of plus the last `RECAP_SCENES` (2) logged scenes), `threads` (named ones, matched by id, title or a few words of one via `findThread`, plus open threads tagged with a present entity or the place; unknown names warn) and `lastWithPc` (per entity: last logged scene shared with the PC; a place's last scene there). Continuity checks (`rules/checks.ts`, SPEC "Continuity checks") come back as `checks` from `get_context` (`presenceChecks`: dead or missing character present, item holder absent) and `log_scene` (plus `updateChecks`: death with status fact not dead, a second death, item or faction-shift updates the facts don't match); warnings only, never refusals; secret-fact ones render in GM ONLY. `RulesEngine.whoKnows` (MCP `who_knows`: `subject`, `character?`, `about?`) lists a page's secret sections, secret facts and live updates with knowers, `pcKnows` and `known`; it records a read. Tests: `test/coherence-phase1.test.ts`, `apps/mcp/test/coherence.test.ts`.

- **Coherence phase 2 (2026-11-29; SPEC updated):** `get_context` assembles entities with `{ digest: true }` (`digestUpdates` in `precedence.ts`: on a character's list the newest location and faction-shift update, on an item's list the newest item update, fold the older ones; then majors, conflicts and the newest `DIGEST_MINOR` (4) minor updates of each type stay; `EntityContext.folded` lists the rest by seq; `read_entity` is unchanged). A confirmed AI update with `supersedes` marks the old one `superseded` in `logScene`. Story clock: `scenes.story_time` (migrations `drizzle/0008`, `drizzle-pg/0007`), set by `log_scene` `story_time`, which also fills updates with none; `RulesEngine.storyNow` (latest logged scene's time, else the campaign as-of) feeds `recap.now` and `open_campaign` `storyNow`; campaign export writes `story_time` in scene headings. `RulesEngine.staleThreads` (open threads with `STALE_THREAD_SCENES` (6) or more logged scenes after their newest `versions` row; a thread change in `log_scene` has reason `log_scene ch-NN-sN`, so the count is by scene order) shows in `open_campaign` and `close_chapter`. Tests: `test/coherence-phase2.test.ts`.

- **Coherence phase 3, long-campaign eval (2026-11-30):** `eval/long/` (see its README): `history.mjs` (27 more scenes after `seed.mjs`'s chapter 1, `seedLong`, `longSaveBlock`), `facts.md` (L01 to L12), probe scenes P01 to P06, and `context-check.mjs` (no API key: what `get_context` hands the GM at each probe, written to `eval/long/CONTEXT.md`). `run.mjs --suite long` and `score.mjs` (which reads the suite from the run) play and score it; results go to `eval/long/RESULTS.md`.

- **Coherence round A (2026-11-30, Parker asked for all eight "help Claude" ideas; SPEC updated):** `log_scene` no longer refuses updates or `secrets_learned` about unread pages: the cast and place count as read, other unread pages are stored, recorded as read and returned as `unread_page` checks (`unreadChecks`: summary and public quick facts, secret facts in GM ONLY); `edit_entity` keeps the read rule. `log_scene` `next` (`present`, `place`, `threads`) appends the next scene's `get_context` after `---`. NPC voice cards: a character's public `voice` section (`findVoiceSection`, a few variant keys) renders first as "Speaks like" and sits in the character outline after Personality; `RulesEngine.missingVoice` (characters other than the PC in `VOICE_CARD_SCENES` (3) or more logged scenes with no card) shows in `open_campaign`. `RulesEngine.amendLog` (MCP `amend_log`): retracts AI updates logged this session (status `retconned`; the update it superseded goes back to confirmed) and corrects the last scene if logged this session; refuses user updates and earlier sessions. Tests: `test/coherence-round-a.test.ts`, round A block in `apps/mcp/test/coherence.test.ts`.

- **Coherence round B (2026-11-30; SPEC updated):** leak check: `log_scene` returns `possible_leak` checks (GM ONLY) when the scene summary or an update the PC knows repeats `LEAK_WORDS` (4) words in a row, two not stopwords (`sharedPhrase`), from a secret section or update the PC doesn't know about a page in the scene, or a secret quick fact's whole value (`containsPhrase`); the secrets come from `RulesEngine.secretItems`, shared with `who_knows`. NPC agendas: GM note kind `agenda` keyed by the character's slug; `get_context` returns `agendas` for characters present (GM ONLY), `close_chapter` returns `agendas` and `missingAgendas` (characters other than the PC in `AGENDA_SCENES` (3) or more logged scenes with none, GM ONLY); the web GM screen lists them as Off-screen agendas. Pacing: `get_context` `pacing` (chapter, scene, `avgChapterScenes` of closed chapters, `sinceMajor`, `samePlace`, the campaign's `pacing` setting), rendered as one line under "## Pacing". Tests: `test/coherence-round-b.test.ts`, round B block in `apps/mcp/test/coherence.test.ts`.

- **Coherence round C (2026-11-30; SPEC updated):** GM health page `/c/[id]/health` (nav "GM health", GM view only): `RulesEngine.health` (`GmHealth`: standing checks from `updateChecks` on every live death and the newest item and faction-shift update per page plus `presenceChecks` on the last logged scene, deduped by kind and page; unlogged scene; scenes and updates missing story time; quiet threads; `missingVoice`, `missingAgendas`, `missingToPc`; update counts; voice audit count) via `WebViews.gmHealth`. CI: `.github/workflows/ci.yml` runs typecheck, `pnpm test`, core `test:pglite`, the MCP build and `eval/long/context-check.mjs --strict` (exits 1 if any probe fact is missing, leaked or stale). Tests: `test/coherence-round-c.test.ts`.

- **Drift reduction round 1, re-anchor every scene (2026-12-01, Parker's OK; SPEC "Re-anchoring"):** `get_context` ends, just before GM ONLY, with a **Before you write** block (`SceneContext.beforeYouWrite`, `rules/anchor.ts`): the voice sample, interior level and voice rulings, the voice cards of the characters present (not the PC; no longer in each page block), up to `FACTS_TO_HONOR` (8) facts to honor (`factsToHonor`: per page, PC first then others then the place, the newest status-change or death update, the newest other major one, a status fact other than alive, an item's holder; ones the PC doesn't know go in GM ONLY), and the phrases and habits to avoid (`voiceReminder`: the anchor's avoid list plus the built-in tells in `rules/tells.json`, unless campaign setting `tells` is `off`). `log_scene` without `next` ends with "Before the next scene" (`SceneLogged.voice`); MCP `refresh_voice` (`RulesEngine.refreshVoice`: the open scene's cast and place, or the last logged scene's; writes nothing, no reads) returns the block mid-scene, called before every third reply in a long scene (Parker's scenes run 3 to 5 turns); `open_campaign` puts the load guide early and ends with chapters, this chapter's scenes and the voice anchor (`CampaignOpened.voice`). `eval/drift/measure.mjs` counts tells and style numbers in pasted narration (no API key); the long context check also checks the block is there and last. Rounds 2 to 4 (approved recaps and fresh chats, favorite passages, prose check, drift test) are planned, not built.

Acceptance checks:

- [x] The core test suite passes on both SQLite and Postgres
- [x] Claude on claude.ai adds the server as a custom connector, signs in, and can open a campaign, get context and log a scene (confirmed 2026-11-24: Parker's claude.ai chat logged 9 scenes on the hosted server)
- [x] A second account can't see or change the first account's worlds, through the connector or the web app
- [x] The hosted web app needs sign-in
- [x] The local setup (Claude Desktop plus SQLite) still works unchanged
