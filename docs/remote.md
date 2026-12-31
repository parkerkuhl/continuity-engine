# Hosted version (Milestone 8)

One Next.js app (`apps/web`) serves the web app, the remote MCP endpoint for Claude's custom connector,
and the OAuth server the connector signs in through. It runs on Vercel against Postgres on Supabase.
The local setup (stdio MCP server plus SQLite, web app without sign-in) is unchanged: remote mode turns
on only when `CONTINUITY_DATABASE_URL` is set.

```
claude.ai custom connector ──OAuth 2.1──> /oauth/*  ─┐
                           ──Bearer────> /mcp        ├─> packages/core (scopeStorage per account) ──> Postgres (Supabase)
browser ──Supabase sign-in────────────> web screens ─┘
```

## Pieces

| Path | What it does |
| --- | --- |
| `packages/core/src/storage/pg.ts` | `PgStorage`: the `Storage` interface on Postgres (tsvector search instead of FTS5) |
| `packages/core/src/schema-pg.ts`, `drizzle-pg/` | Postgres schema (mirrors `schema.ts`; a test checks it) and migrations, run on first connect |
| `packages/core/src/storage/access.ts` | `scopeStorage(storage, userId)`: an account sees only worlds and campaigns it has a `permissions` row for |
| `packages/core/src/remote/store.ts` | OAuth clients, PKCE codes, rotating refresh tokens, and pending imports (`schema-remote.ts`) |
| `apps/web/app/mcp/route.ts` | Streamable HTTP MCP endpoint, stateless: open sessions are looked up in the database |
| `apps/web/app/.well-known/*`, `app/oauth/*` | Discovery (RFC 9728, RFC 8414), registration (RFC 7591), consent screen, token endpoint |
| `apps/web/proxy.ts`, `lib/auth.ts`, `app/login` | Supabase sign-in (email link; GitHub optional) |

## Environment (Vercel)

| Variable | Value |
| --- | --- |
| `CONTINUITY_DATABASE_URL` | Supabase shared pooler URL for the `continuity_app` role (secret). A session URL (port 5432) works too: the app moves it to transaction mode, see below |
| `NEXT_PUBLIC_SUPABASE_URL` | `https://<project-ref>.supabase.co` |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | The project's publishable key |
| `CONTINUITY_PUBLIC_URL` | The production URL, e.g. `https://continuity-engine-pkuhl.vercel.app` |
| `CONTINUITY_PG_POOL` | `2` (connections per function instance) |
| `CONTINUITY_AUTH_GITHUB` | `1` to show "Sign in with GitHub" (turn the provider on in Supabase first) |

Vercel project settings: root directory `apps/web`, framework Next.js, "include files outside the root
directory" on. pnpm installs the workspace from the repo root.

## Database connections

The app always uses Supabase's shared pooler in **transaction mode** (port 6543). Session mode (port 5432) allows 15
clients in all, each holding its connection until it closes, so a few warm Vercel instances could fill it and pages
failed with `EMAXCONNSESSION`. `pgConnection` in `packages/core/src/db-pg.ts` moves a session pooler URL to port 6543
(same host and login), so the secret never needs re-entering.

Transaction mode gives each transaction whichever connection is free. So:

- **No session state:** no `SET`, `LISTEN`, session advisory locks, temp tables or named prepared statements outside one transaction.
- **No query pipelining:** use `pg`, not `postgres` (postgres.js). That one pipelines, can't turn it off, and can then
  hang or return another query's rows ([Supabase's warning](https://supabase.com/docs/guides/database/postgres-js)).

`test/pg-pooler.test.ts` checks both against a stand-in for the pooler, and `test:pooled` runs the whole core suite through it.

## Database role

The app connects as its own role, with its tables in a `continuity` schema that Supabase's public API
doesn't expose:

```sql
CREATE ROLE continuity_app LOGIN PASSWORD '...';
GRANT continuity_app TO postgres;
CREATE SCHEMA continuity AUTHORIZATION continuity_app;
CREATE SCHEMA drizzle AUTHORIZATION continuity_app;
ALTER ROLE continuity_app SET search_path = continuity;
REVOKE ALL ON SCHEMA continuity FROM anon, authenticated, public;
```

## Supabase Auth settings

Authentication, URL Configuration: set **Site URL** to the production URL and add
`<production URL>/auth/callback` to **Redirect URLs**. Without this the sign-in email links to localhost.

Email sign-in uses Supabase's implicit flow, so a link works in any browser or device with the default
Magic Link template: Supabase puts the session in the URL fragment and `/auth/callback` posts it back to
itself. (A custom template may instead link to `{{ .RedirectTo }}&token_hash={{ .TokenHash }}&type=email`;
the callback accepts that too. Supabase only lets you edit templates once custom SMTP is set up.)

## Image storage (Supabase Storage)

Page images and world covers (SPEC "Images") live in a private Storage bucket named `images`. The web app reaches it
with the signed-in user's session, so these policies keep each account to its own folder (every key starts with
the owner's user id). Run once in the Supabase SQL editor:

```sql
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('images', 'images', false, 2097152, array['image/png', 'image/jpeg', 'image/webp'])
on conflict (id) do nothing;

create policy "images: read own" on storage.objects for select to authenticated
  using (bucket_id = 'images' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "images: add own" on storage.objects for insert to authenticated
  with check (bucket_id = 'images' and (storage.foldername(name))[1] = auth.uid()::text);
```

Files are never updated or deleted (an older page version can point at an older image), so no update or delete policy.

## Backups

Once a day (`apps/web/vercel.json`), Vercel calls `/cron/backup`, which exports every world and campaign as Markdown and
commits the files to a **private** GitHub repository when something changed. The free Supabase plan has no backups to
download, and it pauses a project after a quiet week; the daily export also counts as activity.

Off until these are set in Vercel (Production). Redeploy after adding them.

| Variable | Value |
| --- | --- |
| `BACKUP_GITHUB_REPO` | `owner/name` of a private repository made with a README. A public one is refused: the files hold GM secrets |
| `BACKUP_GITHUB_TOKEN` | A fine-grained GitHub token for that repository only, with Contents: Read and write (secret) |
| `CRON_SECRET` | A long random string. Vercel sends it with each scheduled call (secret) |

- **Restore:** in the backup repository, open `<world>/world` or `<world>/campaigns/<campaign>`, zip what's inside, and use Import
  on the home page. A campaign's folder includes its world.
- **Older days:** each change is a commit, so any earlier day can be downloaded from the repository's history.
- **Not included:** page history (`versions`), image files, accounts and connector sign-ins.
- **Check it:** `curl -H "Authorization: Bearer $CRON_SECRET" <production URL>/cron/backup` runs one now and answers with the
  number of files, or 500 and the reason. Scheduled runs show in Vercel's logs. Nothing alerts you when a run fails.

## Adding the connector in Claude

Settings, Connectors, Add custom connector, URL `<production URL>/mcp`. Claude registers itself, opens the
consent screen (sign in first if asked), and then lists the tools. Load the prompt modules from `prompts/`
the same way as for Claude Desktop.

## Tests

```
pnpm --filter @continuity/core test:pglite                     # core suite on embedded Postgres
pnpm --filter @continuity/core test:pooled                     # the same through the production driver and a stand-in pooler
CONTINUITY_TEST_PG_URL=postgres://... pnpm --filter @continuity/core test:pg
pnpm --filter @continuity/web build
CONTINUITY_TEST_PG_URL=postgres://... pnpm --filter @continuity/web e2e:remote   # OAuth + /mcp + isolation, end to end
```
