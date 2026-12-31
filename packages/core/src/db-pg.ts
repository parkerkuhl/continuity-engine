/**
 * Opens a Postgres database for `PgStorage` (Milestone 8) and brings it to the latest migration.
 *
 * - `postgres://…` / `postgresql://…`: a real server (Supabase in production) through node-postgres (`pg`).
 *   A Supabase shared pooler URL always uses transaction mode (`pgConnection`): session mode allows 15 clients
 *   in all, which a few warm serverless instances fill. Transaction mode hands each transaction any server
 *   connection, so nothing here may rely on session state (SET, LISTEN, session advisory locks, temp tables,
 *   named prepared statements). It also breaks query pipelining, which is why the driver is not postgres-js:
 *   that one pipelines, can't turn it off, and can then hang or return another query's rows
 *   (https://supabase.com/docs/guides/database/postgres-js).
 * The migrations name no schema (generated `"public".` prefixes are stripped), so tables land in the
 * connection's search_path; the hosted app's role defaults to the `continuity` schema.
 * - `pglite:` (in memory) or `pglite:<dir>`: embedded Postgres, for tests and local runs with no server.
 */
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import { fileURLToPath } from "node:url";
import * as schema from "./schema-pg";

export type PgDb = PgDatabase<PgQueryResultHKT, typeof schema>;

const MIGRATIONS_DIR = "../drizzle-pg"; // a variable, so bundlers don't try to pull the folder in as an asset
const migrationsFolder = () => process.env.CONTINUITY_PG_MIGRATIONS || fileURLToPath(new URL(MIGRATIONS_DIR, import.meta.url));

/**
 * Where and how to connect for a `postgres://` URL. The Supabase shared pooler serves session mode on port 5432
 * and transaction mode on 6543 with the same host and login, so a session URL is moved to 6543.
 * `sslmode` is read here because `pg` would treat `require` as `verify-full`, and Supabase's certificate is
 * signed by its own CA: `require` encrypts without checking the certificate, as in libpq.
 */
export function pgConnection(url: string): { connectionString: string; ssl?: false | { rejectUnauthorized: boolean } } {
  const parsed = new URL(url);
  const supabasePooler = parsed.hostname.endsWith(".pooler.supabase.com");
  if (supabasePooler && (parsed.port === "" || parsed.port === "5432")) parsed.port = "6543";
  const sslmode = parsed.searchParams.get("sslmode") ?? (supabasePooler ? "require" : "disable");
  // `prepare` was a switch for the old driver; pg would send it to the server as a setting.
  for (const key of ["sslmode", "prepare"]) parsed.searchParams.delete(key);
  const connectionString = parsed.toString();
  if (sslmode === "disable") return { connectionString, ssl: false };
  return { connectionString, ssl: { rejectUnauthorized: sslmode === "verify-ca" || sslmode === "verify-full" } };
}

export async function openPgDb(url: string): Promise<{ db: PgDb; close: () => Promise<void> }> {
  if (url === "pglite:" || url.startsWith("pglite:")) {
    const { PGlite } = await import("@electric-sql/pglite");
    const { drizzle } = await import("drizzle-orm/pglite");
    const { migrate } = await import("drizzle-orm/pglite/migrator");
    const dir = url.slice("pglite:".length);
    const client = dir ? new PGlite(dir) : new PGlite();
    const db = drizzle({ client, schema });
    await migrate(db, { migrationsFolder: migrationsFolder() });
    return { db: db as unknown as PgDb, close: () => client.close() };
  }
  const { default: pg } = await import("pg");
  const { drizzle } = await import("drizzle-orm/node-postgres");
  const { migrate } = await import("drizzle-orm/node-postgres/migrator");
  const client = new pg.Pool({ ...pgConnection(url), max: Number(process.env.CONTINUITY_PG_POOL ?? 5), connectionTimeoutMillis: 30_000 });
  // The pool drops an idle connection the server closed; without a listener that would crash the process.
  client.on("error", (e) => console.error("postgres: idle connection lost:", e.message));
  const db = drizzle({ client, schema });
  try {
    await migrate(db, { migrationsFolder: migrationsFolder() });
  } catch (e) {
    await client.end(); // the caller retries with a new pool
    throw e;
  }
  return { db: db as unknown as PgDb, close: () => client.end() };
}
