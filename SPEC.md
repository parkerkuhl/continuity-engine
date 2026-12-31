# Continuity Engine — Build Spec for Claude Code

Nov 23, 2026 · @Parker

## How to use this with Claude Code

Export this doc as Markdown, save it in an empty repo as `SPEC.md`, and build one milestone at a time (see Build plan). Each milestone ends with acceptance checks; don't start the next until they pass.

Suggested first message to Claude Code:

> Read SPEC.md. Create a CLAUDE.md that summarizes the architecture, conventions and the current milestone. Then implement Milestone 1 only, with tests for its acceptance criteria. Ask me before changing anything in the spec.

Working rules for Claude Code:

- This spec is the source of truth. If code and spec disagree, stop and ask; don't silently change either.
- TypeScript throughout, strict mode. Tests with Vitest.
- Keep the storage layer behind one interface so the local file backend and the later database backend are swappable.
- Every write path goes through the rules engine (see Server-enforced rules). No tool writes to storage directly.

## Product summary

The Continuity Engine is a wiki and rules server that an AI game master reads before every scene and updates after it, so long interactive-fiction campaigns stop drifting. Claude connects to it over MCP and runs the game; the server stores the world, enforces canon rules, and hands Claude only the context each scene needs.

Goals for the MVP:

- Build a world with the AI (guided interview) or from uploaded files, and store it as an editable wiki.
- Run a campaign on top of that world with Claude, where every scene starts from the wiki and ends by logging tagged updates.
- Let the user edit any page at any time, approve or reject AI updates, and hide or show GM secrets with a toggle.
- Replace the in-chat ledger and copy-paste save blocks of the existing GM prompt. The wiki is the save.

The first user is the builder, running real campaigns. The MVP is done when a 10-scene test campaign keeps continuity measurably better than the same campaign without the wiki (see Evaluation).

## Decisions already made

| Topic | Decision | What it means for the build |
| --- | --- | --- |
| Users | Single user first; sharing with a party or co-authors later | Every world and campaign has an `owner_id` and a permissions table from day one, even with one row |
| Approval of AI writes | User chooses the mode at world and campaign creation; changeable anytime | Three modes plus a per-severity mixed mode (see Server-enforced rules) |
| User edits | Any wiki page is editable by the user at any time | User edits are rulings: top precedence, locked against AI overwrite, versioned, surfaced to the AI as "changed since last session" |
| GM secrets | Hidden behind a spoiler toggle, not hard-locked | Player view vs GM view; secret sections on ordinary pages, plus a `gm/` area |
| AI client | Claude through MCP | Local stdio MCP server first (Claude Desktop), then a remote server usable as a custom connector |
| Game rules | The existing GM prompt is the basis | Its storage duties move to the server; its storytelling rules stay in the prompt, split into modules |

## Architecture and stack

&#91;embedded content: system architecture · local MVP\]

Claude and the web app never touch storage directly; both go through `packages/core`, so every rule applies no matter who writes.

- **Language:** TypeScript (strict), Node 20+, pnpm workspaces.
- **MCP server:** the official TypeScript MCP SDK, stdio transport for Claude Desktop in the MVP; a streamable HTTP transport is added in Milestone 8.
- **Storage:** SQLite (better-sqlite3) through Drizzle ORM, FTS5 for search. One database file per install.
- **Web app:** Next.js with server actions calling `packages/core`; Tailwind.
- **Validation:** Zod for every tool input and every stored JSON field.
- **Tests:** Vitest. The rules engine has the most coverage.

## Data model

Store everything in SQLite through Drizzle ORM, with a schema that ports to Postgres unchanged when the server goes remote. Page bodies are Markdown strings inside the database. A Markdown export (and import) of a whole world or campaign is a required feature, not an afterthought.

Two layers: **world** rows hold shared canon; **campaign** rows hold one playthrough. When a campaign row and a world row cover the same thing, the campaign row wins for that campaign.

| Table | Key fields | Notes |
| --- | --- | --- |
| `users` | id, name | One row for now |
| `permissions` | subject\_type (world, campaign), subject\_id, user\_id, role (owner, editor, player, viewer) | Only `owner` is used in the MVP |
| `worlds` | id, owner\_id, name, pitch, depth (compact, full), default\_approval\_mode, as\_of\_story\_time, cover, deleted\_at? | `as_of_story_time` is the moment the world's pages describe; new campaigns start from it. `cover`: an image (see Images). `deleted_at`: set while the world is deleted (see Deleting a world) |
| `campaigns` | id, world\_id, owner\_id, name, settings (JSON: genre, tone, difficulty, length, pacing, dice, turn length, content lines and veils, tells on or off), approval\_mode, severity\_policy, as\_of\_story\_time, current\_chapter, spoilers\_on, last\_session\_at | Settings mirror the GM prompt's intake answers |
| `entities` | id, world\_id, campaign\_id (null = world canon), type, slug, name, aliases\[\], source (canon, ruling, invention, unverified), summary, status (proposed, confirmed, rejected), parent\_id, facts (JSON), image | `type`: character, place, faction, item, event, concept, rule. `summary` = the short current-state block the AI reads first. `status`: a page the AI drafts follows the approval mode (see Approval modes); rejected pages stay as records but drop out of lookups, search and context. `parent_id`: the page this one sits inside (a tavern in a city, a guild in a faction), same world, never a loop. `facts`: quick facts (see Quick facts). `image`: a portrait or picture (see Images) |
| `sections` | id, entity\_id, campaign\_id (null = world), key, heading, body\_md, visibility (public, secret), order, locked\_by\_user | A campaign section with the same `key` overrides the world section in that campaign |
| `updates` | id, campaign\_id, seq, entity\_ids\[\], tags\[\], type, severity (minor, major), status (proposed, confirmed, rejected, retconned, superseded), story\_time, chapter, scene\_id, body\_md, supersedes\_id, author (ai, user) | The tagged log entries written after scenes |
| `knowledge` | holder\_entity\_id, target\_type (update, section, fact), target\_id | Who knows what. Drives the player-view filter |
| `rulings` | id, world\_id, campaign\_id, text (verbatim), origin (in\_play, user\_edit), created\_at, kind (canon, voice, character\_inner\_life, play), rule?, status (active, retired), replaced\_by\_id?, entity\_ids\[\], watch\[\], patterns\[\] | Highest precedence. `text` is the user's words and never changes; `rule` is the short instruction the GM is shown. Retired rulings stay stored but aren't shown (see Rulings) |
| `threads` | id, campaign\_id, title, body\_md, state (open, resolved), tags\[\], opened\_chapter, resolved\_chapter | Plot threads, promises, debts, planted details |
| `chapters` | id, campaign\_id, number, title, summary\_md, closed\_at, recap\_md, recap\_status (none, proposed, approved) | The recap is what the next chat starts from (see Chapter recaps) |
| `voice_passages` | id, campaign\_id, body\_md, scene\_id?, pinned, retired, created\_at | Favorite passages (see Favorite passages). Never deleted: retired ones stop coming back |
| `scenes` | id, campaign\_id, chapter, number, place\_entity\_id, present\_entity\_ids\[\], summary\_md, started\_at, logged\_at, story\_time, voice\_stats (prose check counts, never the prose), voice\_refreshes\[\] (when `refresh_voice` ran for the scene) | `logged_at` null = scene never logged. `story_time` is when the scene happens in the story (free text); the latest logged scene's is the story's "now". `voice_refreshes` is bookkeeping: stamping it writes no `versions` row |
| `gm_notes` | id, campaign\_id, kind (design, clock, twist, ending, setup, motif, agenda), key, body\_md, data (JSON) | Clocks store `{step, steps, advances_on}`. An agenda is keyed by a character's slug: what they want and are doing off-screen. Hidden unless spoilers are on |
| `voice_anchors` | campaign\_id, sample\_verbatim, profile\_md, interior\_level, avoid\_list\[\], voice\_rulings\[\], scenes\_since\_audit | Changes only through user edits or logged voice rulings |
| `pc_sheets` | campaign\_id, data (JSON: name, stats, health, stress, inventory, bonds, trackers, flaw notes) |  |
| `sessions` | id, campaign\_id, opened\_at, closed\_at | One per chat session, opened by `open_campaign` |
| `reads` | session\_id, entity\_id, read\_at | Powers read-before-write |
| `versions` | id, object\_type, object\_id, before, after, author (ai, user), edit\_kind (retcon, forward, null), reason, created\_at | Written on every change. Powers undo, history and the change feed |

Indexes: `entities(world_id, slug)` unique; `entities.aliases` searchable (SQLite FTS5 over name, aliases, summary and section bodies).

**Quick facts** (added with Parker's OK, 2026-11-29). `entities.facts` holds a few structured fields per type, checked against a fixed field list per type: a character has age, home (a page), faction (a page), status (alive, dead, missing, unknown) and stance to the PC (ally, rival, neutral); a place has region (a page), ruler (a page) and population; a faction has leader (a page) and base (a page); an item has holder (a page); an event has when and where (a page). A fact that names a page stores the page id. Facts follow the two layers: a campaign value overrides the world value for that campaign. A fact can be secret, with knowers in `knowledge` (target type `fact`), and shows in the player view only once the PC knows it.

**Images** (added with Parker's OK, 2026-11-29). A page's `image` and a world's `cover` each hold a stored file key, alt text and who uploaded it. Files live behind a file store interface: Supabase Storage on the hosted app, a folder next to the SQLite file locally. PNG, JPEG or WebP up to 2 MB, resized on upload. Images are added, replaced and removed from the web app only, each change writing a `versions` row. Claude never sees images; what it reads only says a page has one.

## Page format and export layout

The database is the source of truth. This folder layout is the Markdown export and import format, and it's how pages are shown to Claude.

```
worlds/<world-slug>/
  00-load-guide.md        generated: what exists, where, when to load it
  setting/                overview, history, magic-or-tech, geography
  factions/  places/  characters/  items/
  glossary.md             slang, oaths, forms of address
  timeline.md
campaigns/<campaign-slug>/
  campaign.md             premise, settings, boundaries, as-of moment
  voice-anchor.md
  voice-passages.md       favorite passages, one ## each
  rulings.md
  pc.md                   sheet, trackers, inventory
  overlays/               campaign sections that override world pages
  threads.md
  chapters/ch-01.md ...   summary, recap and scenes
  log/0001.md ...         one file per update
  gm/                     design, clocks, twists (spoiler-gated)
```

An entity page has front matter for structured fields and `##` sections for prose. Sections marked `secret` are hidden in player view. Front matter also carries `parent` (a slug), `facts` (secret facts listed with their knowers) and `image` (a path under the world's `images/` folder, which the export writes).

```markdown
---
id: rickard-snow
type: character
name: Rickard Snow
aliases: [Snow, the bastard sellsword, Commander]
source: invention
locked_sections: [appearance]
---
## Summary
Sellsword captain, Golden Company, outside Volantis. Wounded left shoulder (ch-12).

## Appearance
...

## Wants
...

## Hiding  <!-- visibility: secret -->
His mother's name, and why it matters in Volantis.
```

An update entry, as written after a scene:

```markdown
---
seq: 147
entities: [rickard-snow, golden-company]
tags: [volantis, ch-12]
type: status-change
severity: major
status: proposed
story_time: 3rd day after the siege
scene: ch-12-s4
supersedes: 98
knows: [marro, surgeon-yezzan]
author: ai
---
Rickard took a crossbow bolt to the left shoulder during the retreat.
He can't draw a bow until it heals. Only Marro and the surgeon know how bad it is.
```

Tag rules: lowercase kebab-case only. Entity tags must match an existing entity slug or alias, which the server resolves to the canonical slug. Time tags use `ch-NN`. The allowed `type` values are a fixed list: new-fact, status-change, relationship, location, item, knowledge, death, faction-shift, world-rule.

## MCP tools

Few, chunky tools, so a turn costs one or two calls. Every tool returns compact Markdown for Claude to read plus a small JSON status. Every write returns what was stored and its status (proposed or confirmed), so Claude never assumes a write landed as canon.

**Setup and worldbuilding**

| Tool | Inputs | Returns | Rules |
| --- | --- | --- | --- |
| `list_worlds` | none | Worlds and their campaigns |  |
| `create_world` | name, pitch, depth, approval\_mode, as\_of? | World id, empty load guide | Asks nothing itself; the prompt runs the interview |
| `update_world` | world\_id, name?, pitch?, approval\_mode?, as\_of? | The stored world | Merges into what is stored. For the as-of moment (interview step 9) and later changes to the world's own fields |
| `create_entity` | world\_id, campaign\_id?, type, name, aliases, source, sections\[\], facts?, parent? | The stored page and its status; for a canon character, the canon slots it still lacks (see Canon pages) | Rejects if the name or an alias matches an existing entity; returns the match instead. The page is `proposed` unless its layer's approval mode is autopilot |
| `edit_entity` | entity\_id, campaign\_id or world\_id, section edits, summary?, source?, knows?, facts?, parent? | The stored page; for a canon character, the canon slots it still lacks (see Canon pages) | Refused on sections locked by the user. `facts` merges into the page's quick facts (during play into the campaign layer; with `knows` and the PC not among them, a changed fact is stored as secret with those knowers); `parent` sets the page it sits inside. During play, `knows` lists the characters who know the new text; when the PC isn't among them, a public section's change is stored as a campaign secret section `<key>-secret` with those characters as knowers (shown in the player view once `log_scene` `secrets_learned` names the PC), and a summary change is refused. During play, requires a read this session; while building a world (world\_id, no campaign open) it edits the world page, and a changed confirmed page goes back to `proposed` unless the mode is autopilot. `source` may be canon, invention or unverified (for instance, canon once the user confirms an unverified page), never ruling |
| `import_document` | world\_id, title, proposed entities\[\] (Claude's split of the file) | Import id, likely duplicates, disagreements with existing pages | Nothing is written until `confirm_import` |
| `confirm_import` | import\_id, accepted items | Created entity ids |  |
| `create_campaign` | world\_id, name, settings, approval\_mode, severity\_policy | Campaign id |  |
| `set_voice_anchor` | campaign\_id, sample, profile, interior\_level, avoid\_list | Stored anchor | Only during intake; later changes go through `record_ruling` with kind `voice`, or the user edits the anchor on the web app's Voice screen |

**Play**

| Tool | Inputs | Returns | Rules |
| --- | --- | --- | --- |
| `open_campaign` | campaign\_id | Settings, as-of moment, the story's now, approval mode, voice anchor, pinned context, PC sheet, current chapter, open threads, threads gone quiet (open threads unchanged for six or more logged scenes), every ruling, the newest chapter recap word for word (labeled approved or not yet approved), this chapter's logged scenes, **changed since last session**, any unlogged scene, characters with no "To the PC" label yet, characters other than the PC in three or more logged scenes with no voice card, canon characters whose page still lacks canon slots (see Canon pages). The load guide comes early and the chapter list, the newest recap, this chapter's scenes and the voice anchor (with the avoid list and, unless the campaign's `tells` setting is off, the built-in tell list, then two or three favorite passages) come last, so the freshest text in a new chat is where the story stands and the voice | Opens a new session. Must be the first call of every chat |
| `get_context` | campaign\_id, present\[\], place?, threads\[\]?, full? | Where we left off (the story's now, the campaign's as-of moment, and the last two logged scenes with their places and story times), threads in play (the ones named, by title or a few words of one, plus every open thread tagged with anyone present or the place), for each character the last logged scene they shared with the PC (for the place, the last scene there), continuity checks (see Continuity checks), summaries for each present entity and the place, a current-state digest of their confirmed and proposed updates and of what each present character knows (the newest location and faction-shift update per character and item update per item, every major update, every conflict, and the newest four minor ones of each type; the rest are counted as folded and `read_entity` shows them), related rulings, the voice block (the anchor's sample word for word, the avoid list and every voice ruling), each entity's quick facts in one line (secret facts in the GM ONLY block), a character's voice card (its public `voice` section) first as "Speaks like", the off-screen agenda of each character present (GM ONLY), a pacing line (chapter and scene number, closed chapters' average length, scenes since the last major update, scenes in a row at this place, and the campaign's pacing setting), the place's parent chain (tavern, city, region), glossary terms named in what it returns, with a **Before you write** block first (see Re-anchoring) and, as its last line before the GM ONLY block, a pointer back to that block's draft check | Logs each returned entity as read. Resolves aliases. A page the chat already had in full comes back short unless `full` is true (see Short pages). The Before you write block is there so the GM checks its draft against the sample and the facts before every reply |
| `refresh_voice` | campaign\_id | The Before you write block for the scene in progress (the open scene's cast and place, or the last logged scene's), with facts the PC doesn't know in GM ONLY, and how many times it has run for that scene | Writes no content and logs no reads; it stamps the call on that scene (`voice_refreshes`), which `log_scene` reports and GM health shows. A scene runs several replies, so the GM calls it before every third reply inside a long scene |
| `read_entity` | entity\_id or name | Full page (secret sections only if spoilers on, or always for the GM's own use, see Spoiler model) | Logs a read |
| `who_knows` | campaign\_id, subject, character?, about? | Each secret section, secret quick fact and live update about the subject, with who knows it and whether the PC does; with `character`, whether that character knows each; `about` keeps the items naming any of its words. What the PC doesn't know goes in the GM ONLY block | Logs a read of the subject (and the character). For checking a character's knowledge before they reveal, hide, lie about or act on a secret |
| `search_wiki` | query, type? | Matching entities with one-line summaries | Full-text over names, aliases, summaries, sections |
| `log_scene` | campaign\_id, summary, present\[\], place, updates\[\], thread\_changes\[\], pc\_changes?, secrets\_learned\[\]?, story\_time?, prose?, slips\[\]?, voice\_check\[\]?, next? | Stored scene, each update with its resulting status, any refusals, who now knows each learned secret, whether a voice audit is due, continuity checks on who was present, on the stored updates and on pages they named that weren't read; with `next` (present\[\], place?, threads\[\]?), the next scene's `get_context` as well, and without it a short re-anchor: the voice sample, interior level, voice rulings and phrases to avoid | Main write path. Partial success allowed: each update is accepted or refused on its own. `secrets_learned` items (entity, section key, by\[\]) write `knowledge` rows for secret sections. Characters present and the place count as read; an update or secret about another page not read this session is stored, the page is logged as read, and an `unread_page` check shows its summary and quick facts so the GM can supersede or retract a clash. `story_time` is stored on the scene and on each update that has none of its own. A confirmed update that supersedes another marks the old one `superseded`. With `prose` (the scene's narration as posted), a prose check (see Prose check); only its counts are stored. `slips[]` (short ids of the voice rules the GM's own audit found broken in the scene) is counted toward repeat slips (see Repeat slips). `voice_check[]` (speaker, fixed) is the GM's draft check of each character's lines against their voice card (see Voice cards) |
| `amend_log` | campaign\_id, retract\[\]? (seq, reason), scene? (summary?, present?, place?, story\_time?) | Retracted updates, any update a retracted one had superseded that stands again, the corrected scene | For the GM's own mistakes in this session only: an AI update logged this session becomes `retconned` (the one it superseded goes back to confirmed), and the last scene, if logged this session, takes the corrected fields. Refuses user-written updates and anything from an earlier session (use `supersedes` or ask the user) |
| `close_chapter` | campaign\_id, title, summary, recap? | A checklist: entities whose summaries need refreshing, clocks to advance, threads gone quiet, voice audit due, and in the GM ONLY block each off-screen agenda to advance plus recurring characters (three or more logged scenes) with no agenda, whether a recap was stored, and a line telling the user to start a new chat for the next chapter | Claude then calls `edit_entity` and `gm_write` to work through it |
| `save_passage` | campaign\_id, passage | The stored favorite (or the one already saved with the same text) and how many there are | On (OOC) favorite. At most 150 words; refused above that |
| `record_ruling` | campaign\_id, text, kind (canon, voice, character\_inner\_life, play), rule?, replaces\[\]?, about\[\]?, watch\[\]?, patterns\[\]? | Stored ruling with its short id, the rule the GM follows, the rulings it retired, and active rulings of the same kind with overlapping wording | Verbatim text. Top precedence. `replaces` retires the rulings named (by short id); `about` attaches it to pages (see Rulings) |
| `edit_ruling` | campaign\_id, ruling (short id), rule?, kind?, about\[\]?, watch\[\]?, patterns\[\]?, retire?, replaces\[\]? | The ruling as it now stands, the rulings merged into it, and look-alike active rulings | Only when the user asks or agrees. Never changes the user's words |
| `update_campaign` | campaign\_id, settings?, as\_of?, pc\_sheet? | Stored settings and PC sheet | Merges into what is stored. For the PC sheet at character creation, the as-of moment, and `(OOC) settings` changes; sheet changes during a scene go in `log_scene` |
| `gm_read` | campaign\_id | Story design, clocks, twists, endings |  |
| `gm_write` | campaign\_id, kind, key, body, data? | Stored note | Clock changes are logged in `versions` |

Schemas: define every input with Zod and generate the MCP JSON schema from it. Tool descriptions carry the protocol for when to call each tool, in one or two sentences each.

## Server-enforced rules

These live in one rules module that every write passes through. They're what make the server better than the prompt's honor system, so each needs unit tests.

**Read before write.** An `edit_entity` change to an entity is refused unless that entity was read in the current session (via `get_context` or `read_entity`). The refusal message tells Claude which entity to read. `log_scene` doesn't refuse: the scene's cast and place count as read, and an update or secret about another unread page is stored with an `unread_page` continuity check.

**Alias resolution.** Every entity reference (tags, `present`, `knows`) is resolved to a canonical slug through names and aliases. An unknown reference is refused with the closest matches, never auto-created.

**Precedence.** When the server assembles context, sources rank: user edits and rulings, then campaign sections and confirmed updates, then world sections, then proposed updates and proposed pages, then `unverified` pages. A lower source never hides a higher one. Proposed and unverified material is always labeled as such in what Claude reads.

**Approval modes** (chosen per world and per campaign, changeable anytime):

| Mode | What happens to an AI write |
| --- | --- |
| Review everything | Stored as `proposed`; not canon until the user approves |
| Batch review | Stored as `proposed`, usable in play right away, labeled as soft; user approves in batches |
| Autopilot | Stored as `confirmed` |
| Mixed (by severity) | `minor` follows one mode, `major` another. Default: minor on autopilot, major in batch review |

A page the AI creates follows the same modes: it is stored with status `proposed` (labeled in context, ranked with proposed updates) unless the mode is autopilot, and the user approves or rejects it in the review queue. A campaign page follows the campaign's mode, counting as `major` under mixed; a world page follows the world's default mode, where mixed counts as review. Pages the user accepts in `confirm_import` are confirmed.

The AI sets severity on each update. The server forces `major` for these types: death, knowledge (a secret spreading), faction-shift, world-rule.

**Parents and facts.** A page's parent must be in the same world and may not make a loop. A quick fact must be one of its type's fields, and a fact that names a page must resolve to one.

**User locks.** Any section or field the user edits gets `locked_by_user`. AI writes to it are refused; the AI may instead log an update proposing a change, which the user sees next to the locked text. The user can unlock a section from its header in the web app (Lock / Unlock toggle, one `versions` row each, shown in History), so the AI may write to it again, and lock any section the same way; an edit saved later locks it again.

**Conflicts.** A proposed update that contradicts a confirmed fact or a ruling isn't merged. It's parked with status `proposed` and a `conflicts_with` link, and shows at the top of the review queue. For the MVP, "contradicts" means it supersedes or edits something user-locked or confirmed and of `major` severity. Semantic contradiction detection is out of scope.

**Continuity checks.** `get_context` and `log_scene` return warnings built from stored, structured data only: a character whose status quick fact is dead or missing listed as present; an item in the scene whose holder isn't; and, for stored updates, a death whose character's status fact isn't dead, a death already logged for the same character, an item update whose holder fact names someone else, and a faction shift whose character's faction fact names another faction; and, from `log_scene`, each page an update or secret named that wasn't read this session or in the scene, with its summary and public quick facts (secret facts in GM ONLY); and a possible leak, when the scene summary or an update the PC knows repeats four words in a row (two of them not stopwords) from a secret section or update about a page in the scene that the PC doesn't know, or the whole value of a secret quick fact (GM ONLY). Checks never refuse a write. A check built from a secret fact the PC doesn't know goes in the GM ONLY block. Reading the prose for contradictions stays out of scope.

**Re-anchoring.** Instructions fade as a chat grows, and models use the middle of a long reply least, so the voice and the facts to honor come back with every scene's tool reply. A long tool reply may also be saved to a file that the GM only skims from the top, so `get_context` opens with a **Before you write** block and its last line points back to it: the voice sample word for word, the interior level, voice rulings, two or three favorite passages, the voice cards of the characters present (not the PC), up to eight **facts to honor**, and the phrases to avoid, then a **draft check** the GM runs on each finished draft (the sample's rhythm, diction and distance; each voice ruling; every line of dialogue against its speaker's card, with no two characters sharing a joke, a turn of phrase or a register; the avoid lists). Facts to honor come from stored data only: per page in the scene (the PC first, then the others present, then the place), the newest live status-change or death update, the newest other major update, and a status quick fact other than alive, or an item's holder; a fact the PC doesn't know goes in GM ONLY. Phrases to avoid are the voice anchor's avoid list plus a built-in list of default-voice tells (stock phrases and habits such as a tidy closing moral), unless the campaign's `tells` setting is off. `log_scene` without `next` ends with the same voice lines, the voice cards of the scene's cast (not the PC) and the draft check (no facts), and `refresh_voice` returns the whole block again mid-scene. The GM checks each draft against the last Before you write block before posting.

**Rulings.** Each ruling keeps the user's words (`text`) and a short `rule`, the plain instruction the GM is shown; an older ruling without one shows the part of its text after "[Applied as: ...]" (or "[Approved ...: ...]"), else the whole text. Every ruling is shown with a short id, the first eight characters of its id in brackets, which `record_ruling` `replaces`, `edit_ruling` and `log_scene` `slips` take. A ruling that restates or overrides an earlier one retires it (`replaces`; status `retired`, `replaced_by_id` set); retired rulings stay stored and in history but are never shown to the GM. `record_ruling` and `edit_ruling` list active rulings of the same kind whose wording overlaps, so the GM can offer the user a merge; past ten active voice rules the reply suggests consolidating. Kinds: `canon` (story facts), `voice`, `character_inner_life` and `play` (how the table runs: dice, checks, when to run a voice check). Where rulings show: voice rules in the Before you write block (not in the general list); a canon or inner-life ruling with `about` pages with the facts to honor, only when one of those pages is in the scene; the rest in `get_context` under "How we play" and "Canon rulings", and in `open_campaign` grouped by kind with a count of retired ones. The web app's Rulings card (canon, play, inner life) and the Voice card's voice rules show the rule with the user's words under it; the user can reword a rule, change its kind, retire it or bring it back (`RulesEngine.userEditRuling`), and any ruling version can be restored. Campaign export writes the new fields in each ruling's heading (`kind`, `status`, `rule`, `about` as slugs, `watch`, `patterns`, `replaced_by` as the ruling's number in the file). A migration sets `kind` on existing rulings from their `versions` reason.

**Short pages.** A long `get_context` reply may be saved to a file the GM never opens, so it stays short. A page that was in an earlier scene of this chat (a scene started since the session opened) and was read this session comes back short: its summary, quick facts and the updates (and what the character knows) logged in this chat's scenes, with a line counting the sections and older updates left out and saying that `read_entity`, or `get_context` with `full` true, shows it all. The Before you write block is still built from the whole pages, so voice cards and facts to honor are unchanged. A new chat gets every page in full again.

**Voice cards.** A character's voice card (its public `voice` section) is three short lines under 450 characters: **Speaks:** (rhythm, register, verbal habits), **Humor:** (the kind of joke they make, or none; no two characters share one) and **Sample:** (one line in their own words). After a `create_entity` or `edit_entity` on a character, the reply names what to tighten when the card is longer than that or has no Humor line; `open_campaign` and the GM health page list recurring characters (three or more logged scenes) whose card needs it. `log_scene` takes `voice_check`: one entry per character who spoke, with what the GM fixed in their lines after checking them against the card ("nothing" if nothing). The reply echoes it, flags each character in the scene with a card that it left out, and names speakers that match no page; the ids of the characters checked are stored in the scene's `voice_stats`.

**Repeat slips.** The GM audits each scene against every voice rule before logging it and passes the short ids of the rules it broke in `log_scene` `slips`; the prose check adds the hits it can see per rule: the rule's `watch` phrases and its prose patterns (the ones it names plus the ones its wording implies, such as "tidy ending" or "the way you'd"), and the same for each avoid-list habit. Both counts are stored in the scene's `voice_stats` (`rules`, `slips`; slips without prose store a zero-word entry). Over the last six checked scenes, a rule hit in at least two that hasn't had three clean scenes in a row since is listed under **Keep slipping**, first in every Before you write block and in `log_scene`'s re-anchor, with the scenes it slipped in, and the draft check starts with it. `log_scene` also lists every rule the prose check flagged in the scene and warns when the prose passed is under 100 words or missing. **(OOC) voice check** audits the last scene against each rule (Keep slipping first), quoting each line that breaks one with a fix, instead of writing a fresh sample; an approved fix a rule already covers is a slip, not a new ruling.

**Chapter recaps.** A long chat drifts, so each chapter gets a fresh chat. `close_chapter` takes a `recap`: what happened, where each recurring character stands, the open threads and promises, and a tone note, written from what the PC knows. It is stored as proposed. The user approves it or edits it (an edit counts as approved) on the Story so far page; the review queue points to a recap that is waiting. Approval is optional: `open_campaign` in the next chat ends with the newest recap either way, labeled approved or not yet approved, and an approved recap wins over the GM's memory. `close_chapter` tells the GM to tell the user to start a new chat for the next chapter. Approving or editing a recap writes a `versions` row and shows in the next `open_campaign` change feed; a chapter version can be restored.

**Favorite passages.** The user's favorite passages are style examples beside the voice sample. In play, "(OOC) favorite" has the GM call `save_passage` with the passage word for word (by default its last narration, at most 150 words). The web app's Voice screen lists them; the user can paste one in, pin it, retire it or bring it back. Each Before you write block (and `open_campaign`) carries two or three: every pinned one (up to three), then unpinned ones in rotation by the number of logged scenes, so the examples change from scene to scene. The GM is told to imitate their manner, never reuse their phrases. Campaign export writes them to `voice-passages.md` and the recap into each chapter file.

**Prose check.** The server never sees the GM's narration unless the GM passes it, so `log_scene` takes the scene's narration as `prose`. The server counts the built-in tell phrases (unless `tells` is off), the anchor's avoid-list phrases (an entry that describes a habit, such as "Triplet lists" or "'Not X but Y' constructions", is a habit to avoid, not a phrase to count), prose patterns ("not X but Y" contrasts, "the way you'd..." riders, lists of three, extra one-line paragraphs, runs of three paragraphs opening with the same word, a scene that ends on a question in dialogue or a short tidy line), hits against each voice rule (see Repeat slips), runs of six or more words copied from the voice sample or any favorite passage, paragraphs that open with the same word as the one before, and dashes, and stores only those counts on the scene (`voice_stats`). `log_scene` returns them; the next Before you write block (in `get_context` and `refresh_voice`) lists the last scene's hits so the GM varies them; a due voice audit cites the counts over the last four checked scenes; and the GM health page shows a voice drift card, phrases per 1,000 words scene by scene. Passing `prose` roughly doubles the GM's output at the end of a scene.

**Canon pages.** A character drawn from an established setting (source `canon` or `unverified`) should carry what canon says about them from the moment they enter the story, not a one-line stub. The setting's files live with the GM (for example a claude.ai project's knowledge), so the server can't fill the page itself; it nudges the GM until the GM does. The canon slots are Summary, Background, Appearance, Personality, Voice, Wants and Relationships, plus a To the PC line in a campaign (not for the PC). A slot counts as filled when a section with that key (or `<key>-secret`) has text, in either layer. `create_entity` and `edit_entity` on a canon character end with the slots still missing and the instruction to fill them from the setting's files as canon has them at the story's moment, with what the PC doesn't know yet in secret sections (`knows` without the PC). Where canon covers something (a canon character's voice, appearance, history or ties), the GM uses canon and invents nothing; invention is only for what canon leaves silent. `open_campaign` and the GM health page list canon characters whose pages are still thin.

**Retcon or going forward.** When the user edits a fact, the web app asks which they mean. The edit is stored with `edit_kind: retcon` or `edit_kind: forward`, and the change feed tells Claude: a retcon means "this was always true; don't explain it," and forward means "this changed in the story; account for it in the fiction if it matters."

**Change feed.** `open_campaign` returns every user-authored version since the last session closed, grouped by entity, with the edit kind. The prompt treats this as overriding anything Claude remembers from the chat.

**Unlogged scenes.** If the last scene has no `logged_at`, `open_campaign` and `get_context` both return a warning asking Claude to log it before narrating.

**History.** Every change writes a `versions` row. Any version can be restored from the web app. Nothing is hard-deleted in the MVP; rejected and retconned updates stay as records.

**Correcting a confirmed update.** The user can edit a confirmed update's text (with the retcon or going forward question) or undo it, which means it never happened: its status becomes `retconned` and the update it had replaced is confirmed again, unless another confirmed update replaces that one too. An undone or rejected update can be brought back as confirmed. The page's History lists each of these.

**Renaming and changing type.** The user can rename a page or change its type in the web app, with the retcon or going forward question. The slug never changes, and the old name stays as an alias, so links, tags and the page's address keep working. A name that already means another page, in the world or in any of its campaigns, is refused. A type change drops quick facts the new type has no field for; restoring the earlier version brings them back. The player character's page stays a character.

**Deleting a world** (added with Parker's OK, 2026-12-14). The user deletes a world from the web app's home page by typing its name; an Export link is offered first. Deleting sets `worlds.deleted_at` and writes one `versions` row. A deleted world, with its pages, campaigns, scenes and everything else in it, reads as missing to Claude and the web app, as if it weren't there. Nothing is erased: the home page lists Deleted worlds, and Restore brings one back as it was. There is no MCP tool for this.

## Phase 0: building the world

Worldbuilding happens in the Claude chat, driven by the worldbuilding prompt module, and every result lands in the wiki. It starts by asking two things: which path (below, freely combined), and which approval mode to use while building. Nothing the AI drafts in Phase 0 becomes canon without passing that approval mode.

**A. Guided interview.** The user picks a depth: compact (about the GM prompt's current setting sheet) or full bible. The AI then works through these steps, writing pages after each one and showing them for approval. Any step can be skipped and revisited.

1. Pitch and pillars: premise, tone, themes → `setting/overview`
2. Power and social order → `setting/society`
3. Geography → `places/*`
4. History, down to the present → `timeline`
5. Factions (3 to 8): aims, assets, enemies → `factions/*`
6. Magic or technology: what it does, costs, limits → `setting/magic-or-tech`
7. Culture: slang, oaths, forms of address, customs → `glossary`
8. Key figures → `characters/*`
9. The as-of moment → stored on the world (`update_world`) as the default starting point

**B. Import.** The user drops files into the Claude chat. Claude reads each one, splits it into proposed entities (names, aliases, sections), and calls `import_document` with that split. The server never calls a model itself in the MVP: it checks the split against the wiki and returns likely duplicates and fields where the file disagrees with existing pages. Claude adds the gaps it noticed, shows the user the summary, and `confirm_import` writes only what they accept. Imported material gets `source: canon`. The web app also takes a World Anvil, LegendKeeper or Kanka export, or an Obsidian folder, and converts it into the world Markdown format; the result runs through the same checks and page approval before anything is written.

**C. Established universe.** For a published setting, Claude may draft skeleton pages from its own knowledge, but each is stored with `source: unverified`. Unverified pages are usable in play and always labeled in context. The user upgrades them to canon as they check them, or Claude does so after the user confirms a fact.

Pages the AI drafts in paths A and C are `proposed` until the user approves them in the web app's review queue (unless the world runs on autopilot); a page the AI changes while building goes back to proposed.

Phase 0 ends when the user says the world is ready. The load guide is regenerated automatically after every write, so it is never stale.

## Spoiler model

Secrets are hidden by a toggle, not locked. The toggle controls what the web app shows the user; Claude always reads the GM view, because it needs secrets to run the game.

| View | Shows | Used by |
| --- | --- | --- |
| Player view (spoilers off) | Public sections; updates and sections the player character knows (`knowledge` rows with the PC as holder); no `gm/` notes | The web app by default, and `(OOC) ledger` / `(OOC) canon` answers |
| GM view (spoilers on) | Everything: secret sections, all updates, `gm/` notes, clocks | Claude's tool calls always; the web app when the toggle is on |

Where secrets live: secret sections on ordinary pages (an NPC's "Hiding" section), updates whose `knows` list excludes the PC, and everything in `gm_notes`.

One honest limit: tool results are expandable in Claude's chat UI, so a determined player can read secrets there too. That's consistent with the toggle decision. To reduce accidental spoilers, `get_context` and `read_entity` put secret material in a clearly labeled final block (`GM ONLY`) so it's easy not to read.

The tools also return a ready-made player-view answer for `(OOC) ledger` and `(OOC) canon` requests (a `view: player` parameter on `read_entity` and `search_wiki`), so Claude doesn't have to filter secrets by hand when answering out of character.

## GM prompt refactor

The existing GM prompt keeps its storytelling rules and loses its storage duties. Split it into four Markdown files in `prompts/`, kept in the repo and pasted into a Claude Project's instructions for testing.

| Module | Contents from the current prompt | Loaded |
| --- | --- | --- |
| `00-protocol.md` | New: when to call each tool (below) | Always |
| `10-worldbuilding.md` | New: Phase 0 paths A, B, C; replaces the original-world setting sheet | Phase 0 |
| `20-intake.md` | Phases 1 and 2, hidden story design | New campaign |
| `30-play.md` | Priority order, narration, interior voice, voice audit, companions, mechanics, OOC commands | Play |

Remove from the prompt, because the server now does it: quietly maintaining the ledger, restating it at chapter end, tracking which files were read, the load-guide lookup, and both save blocks. Change `(OOC) save` to: confirm the last scene is logged and say the campaign is saved. Point `(OOC) ledger`, `recap`, `rulings`, `sheet` and `canon` at the tools (player view where the prompt limits answers to what the character knows).

Draft of `00-protocol.md` for Claude Code to commit and refine:

```markdown
# Wiki protocol
The wiki is the record of this game. When the wiki and your memory of this chat disagree, the wiki wins.

1. First call in every chat: open_campaign. Read its "changed since last session" list before anything else.
   A retcon means it was always so; don't explain it. A forward change happened in the story; account for it if it matters.
   If it reports an unlogged scene, log it before narrating.
2. Before each scene: get_context with everyone present, the place, and the threads in play. Start from where we left off; settle its continuity checks before narrating.
   Before posting each reply, check the draft against the last "Before you write" block: the voice sample, the voice cards, the facts to honor, the phrases to avoid.
3. The first time a character, place or faction appears this session and wasn't in get_context: read_entity first.
4. Narrate. Facts about people, places and the world come from what you read this session, from rulings, or are new inventions.
   Before a character reveals, hides, lies about or acts on a secret: who_knows.
5. When a scene ends: log_scene with a summary, its story time, the scene's narration as prose, and one update per change. Tag every entity, set severity, list who knows, and pass supersedes when an update replaces an older one.
   Log inventions too, so they stay fixed.
6. When the user makes a ruling in play: record_ruling with their words and a short rule; pass replaces when it restates or overrides an earlier ruling.
7. At chapter end: close_chapter with a recap, then work through its checklist (summaries, clocks, voice audit), and tell the user to start a new chat for the next chapter.
   When the user says (OOC) favorite: save_passage with the passage, word for word.
8. Proposed updates are soft canon. Prefer confirmed facts when the two conflict.
9. Never show GM ONLY material to the player unless spoilers are on and they ask.
```

## Web app screens

A local Next.js app reading the same SQLite file as the MCP server, through the same storage and rules modules. It's for humans: browsing, editing, reviewing. No chat in the MVP.

| Screen | What it does |
| --- | --- |
| Home | Worlds and their campaigns; create, export or import |
| World home | The top of a world's wiki: cover image, pitch, as-of moment, page counts by type, campaigns and the latest timeline entries |
| Wiki browser | Entities grouped by type (cards, list, or a tree by parent page), full-text search, filter by source (canon, ruling, invention, unverified). In a campaign, each character card shows its "To the PC" label (who they are to the player character, such as "Older brother") |
| Entity page | A character's "To the PC" label under the name (the campaign section `to-the-pc`, written by the GM, editable and lockable like any section, hidden in the player view if it is secret and the PC doesn't know it), sections with inline editing, lock icons on user-edited sections, public/secret toggle per section, aliases, the updates that touch this entity (a confirmed one can be edited, undone or brought back), renaming and changing the type, version history with restore. Also: the page's image, breadcrumbs up its parent pages, a quick facts sidebar, a "Mentioned in" list of pages that name it, and a hover card on every linked name (type, summary, To the PC label; player view applied) |
| Edit confirm | On saving a fact change: "Retcon (always true)" or "Change from now on" |
| Review queue | Proposed updates, conflicts pinned on top; approve, edit, reject each; bulk-approve all minor updates. Pages the AI drafted, approve or reject each (a world has its own queue for Phase 0) |
| Campaign dashboard | Settings, approval mode and severity policy, spoiler toggle, PC sheet, and chapter summaries (short, linked to Story so far) |
| Threads | Open threads, then the resolved ones, folded |
| Rulings | Canon and how-we-play rulings, each editable or retirable. Voice rulings are on the Voice screen |
| Voice | The user reads and edits the voice anchor (sample, profile, interior level, avoid list), the voice rules (each editable or retirable) and the favorite passages (add by pasting, pin, retire, bring back) |
| GM notes | Story design, clocks, twists and off-screen agendas, visible only with spoilers on |
| GM health | A voice drift card (phrases per 1,000 words per checked scene, the most used phrases, first half against second half). What the GM's bookkeeping has left undone, from stored data only, visible only with spoilers on: standing continuity checks (the newest death, item and faction-shift updates against quick facts, and the last scene's cast), an unlogged scene, logged scenes and updates with no story time, threads gone quiet, recurring characters with no voice card or agenda, characters with no To the PC label, canon characters with thin pages, how often `refresh_voice` ran in each recent scene, the review backlog, how many updates supersede or were superseded or retracted, and the voice audit count |
| Cast | Characters the PC has met: To the PC label, faction, stance and status from quick facts, the latest status change, last scene seen and scene count; player view applied |
| Story so far | Chapter and scene summaries in order, readable and printable. Under each closed chapter, its recap for the next chat with Approve and Edit (not printed) |
| Glossary | A world's glossary terms A to Z, with search |

The spoiler toggle sits in the top bar on every campaign screen and defaults to off. It belongs to the device: turning GM view on in one browser changes no other, a new device opens in player view, and it turns itself off after 12 hours. The campaign keeps the last setting as what the GM is told. A save that can't reach the server keeps the page and the typed text, and says so. Styling: a plain, readable layout is enough for the MVP; Tailwind with a reading-friendly serif for page bodies.

## Build plan

Seven milestones to a usable MVP, then one to go remote. Each ends with checks that must pass before the next starts.

**Milestone 1: Storage core**

Scaffold a pnpm monorepo: `packages/core` (schema, storage, rules), `apps/mcp`, `apps/web`. Add the Drizzle schema and migrations, the storage interface, a `versions` row on every write, alias resolution, FTS5 search, and Markdown export and import.

- [ ] Tests create a world, entities with aliases, and sections; an alias resolves to its canonical slug
- [ ] Every write produces exactly one `versions` row
- [ ] Export then import of a world round-trips with no differences

**Milestone 2: Rules engine**

Sessions and reads, read-before-write, approval modes and severity policy, forced-major types, user locks, conflict parking, change feed with edit kinds, unlogged-scene detection, precedence ordering for context assembly.

- [ ] One passing unit test per rule in Server-enforced rules, covering both the allowed and refused path
- [ ] A write refused by a rule changes nothing in storage

**Milestone 3: MCP server (local)**

A stdio MCP server exposing every tool in MCP tools, with Zod schemas, compact Markdown results, and the `GM ONLY` block. Document how to add it to Claude Desktop in the README.

- [ ] From Claude Desktop: create a world and entities, open a campaign, get context, log a scene
- [ ] A refusal (unread entity, locked section, unknown alias) shows Claude a message that says how to fix it

**Milestone 4: Prompt modules**

Write the four modules in `prompts/` from the existing GM prompt, as described in GM prompt refactor. Play one short chapter by hand.

- [ ] Every scene in the chapter was logged without a reminder
- [ ] A new chat resumes the campaign from `open_campaign` alone, with no save block

**Milestone 5: Web app**

The screens in Web app screens, using `packages/core` directly.

- [ ] Editing a section locks it, and an AI write to it is then refused
- [ ] A user edit appears in the next `open_campaign` change feed with its edit kind
- [ ] Approving in the review queue flips the update to confirmed; restore from history works
- [ ] Spoiler toggle off hides secret sections, `gm/` notes, and updates the PC doesn't know

**Milestone 6: Phase 0 flows**

The worldbuilding module and the import tools.

- [ ] A compact world built entirely by interview, every page approved
- [ ] A multi-file world bible imported, with duplicates and disagreements flagged before confirm
- [ ] An established-universe skeleton stored as `unverified` and labeled in context

**Milestone 7: Evaluation**

The continuity test in Evaluation, run and written up.

- [ ] Results recorded in `eval/RESULTS.md`, with and without the wiki

**Milestone 8 (after the MVP): Remote**

Postgres (Supabase), user accounts with OAuth, a remote MCP endpoint usable as a Claude custom connector, deployment, and per-user permissions put to real use. Hosting: Supabase (Postgres and sign-in) and Vercel (web app and MCP endpoint), free tiers. Each account sees only the worlds and campaigns it has a `permissions` row for; in this milestone that is only `owner`, and sharing waits for the plan below.

- [ ] The core test suite passes on both SQLite and Postgres
- [ ] Claude on claude.ai adds the server as a custom connector, signs in, and can open a campaign, get context and log a scene
- [ ] A second account can't see or change the first account's worlds, through the connector or the web app
- [ ] The hosted web app needs sign-in
- [ ] The local setup (Claude Desktop plus SQLite) still works unchanged

**Later: sharing and invites (planned, not built)**

The `permissions` table already holds the roles. When sharing is built:

- **Invite:** the owner invites by email from a Share screen on a world or campaign, picking a role. The invite is a pending row (email, subject, role, expiry) that becomes a `permissions` row when that email signs in and accepts. The owner can change a role or remove access at any time.
- **Roles:** `owner` does everything, including sharing and changing the approval mode. `editor` edits pages, reviews updates and plays (runs Claude against the campaign). `player` sees only the player view (spoilers off, no `gm/` notes), even if the toggle is on, and cannot edit. `viewer` reads the player view of a world's public canon only.
- **Scope:** a world role covers that world's canon pages; a campaign role covers one playthrough and implies reading the world it is built on, at the same role or lower.
- **Spoilers per person:** the spoiler toggle moves from the campaign to each member, so a player's view can't be switched by the owner's toggle.
- **Changes and the change feed:** every edit still writes a `versions` row; the row records which user made it, and the change feed names them.

## Evaluation

The MVP works if a wiki-backed campaign makes clearly fewer continuity errors than the same campaign without it.

1. Pick one real campaign and write `eval/facts.md`: 20 facts the GM must honor later (injuries, deaths, debts, secrets and who knows them, items, promises).
2. Seed the facts into the wiki, or establish them in early scenes.
3. Run 10 scenes designed to tempt each fact (the wounded character is asked to fight; a dead NPC's ally appears; someone who shouldn't know a secret is present).
4. Run the same 10 scene prompts in a plain Claude chat with only the original GM prompt and its in-chat ledger.
5. Score both runs per fact: honored, violated, or not tested. Also count scenes that ended unlogged and updates refused by the rules engine.

Record results in `eval/RESULTS.md`. Keep the scene prompts in `eval/scenes/`, so the test can be rerun after prompt or tool changes.

## Out of scope and open questions

Not in the MVP:

- Sharing, parties and co-authors (the permissions table exists, unused)
- Semantic contradiction detection (only structural conflicts are caught)
- A chat interface inside the web app, and support for models other than Claude
- Timeline and relationship-graph views
- Mobile app
- The server calling any model itself (summaries and imports are done by Claude through tools)

Open questions:

- [ ] How long can `get_context` results get before they slow turns down? Set a token budget after Milestone 4 play testing.
- [ ] Should summary pages be refreshed only at chapter close, or also when an entity gets three or more confirmed updates?
- [ ] Pricing and packaging, once the remote server exists: free tier limits, and whether to ship the GM prompt as a Claude skill.
