import { describe, expect, it } from "vitest";
import { PgStorage } from "../src";
import { pgConnection } from "../src/db-pg";
import { USER } from "./helpers";
import { startTransactionPooler } from "./transaction-pooler";

describe("pgConnection", () => {
  const POOLER = "aws-1-us-east-1.pooler.supabase.com";

  it("moves a Supabase session pooler URL to transaction mode, with the same login", () => {
    for (const port of [":5432", ""]) {
      const c = pgConnection(`postgresql://app.ref:p%40ss@${POOLER}${port}/postgres`);
      expect(c.connectionString).toBe(`postgresql://app.ref:p%40ss@${POOLER}:6543/postgres`);
      expect(c.ssl).toEqual({ rejectUnauthorized: false });
    }
  });

  it("leaves a transaction pooler URL and any other server's port alone", () => {
    expect(pgConnection(`postgres://a:b@${POOLER}:6543/postgres`).connectionString).toContain(":6543/");
    expect(pgConnection("postgres://a:b@localhost:5432/x")).toEqual({ connectionString: "postgres://a:b@localhost:5432/x", ssl: false });
    expect(pgConnection("postgres://a:b@db.ref.supabase.co:5432/x").connectionString).toContain(":5432/");
  });

  it("reads sslmode itself and drops the old driver's prepare switch", () => {
    expect(pgConnection("postgres://a:b@h/x?sslmode=require&prepare=false")).toEqual({ connectionString: "postgres://a:b@h/x", ssl: { rejectUnauthorized: false } });
    expect(pgConnection("postgres://a:b@h/x?sslmode=verify-full").ssl).toEqual({ rejectUnauthorized: true });
  });
});

it("20 app instances share one pooled connection: no pipelining, rows and transactions stay straight", async () => {
  const pooler = await startTransactionPooler();
  const instances: PgStorage[] = [];
  try {
    for (let i = 0; i < 20; i++) instances.push(await PgStorage.open(pooler.url)); // the first runs the migrations
    const user = await instances[0]!.createUser({ name: "Parker" }, USER);
    const world = await instances[0]!.createWorld({ ownerId: user.id, name: "W", pitch: "", depth: "compact", defaultApprovalMode: "batch" }, USER);
    // 200 writes (transactions), 40 of them after the same slug, mixed with reads on every instance.
    const made = await Promise.all(
      Array.from({ length: 200 }, async (_, i) => {
        const s = instances[i % instances.length]!;
        const slug = i % 5 === 4 ? "taken" : `page-${i}`;
        const write = s.createEntity({ worldId: world.id, type: "character", name: `Page ${i}`, slug, aliases: [], source: "canon", summary: `Summary ${i}` }, USER);
        const [w, u] = await Promise.allSettled([write, s.getUser(user.id), s.getWorld(world.id)]);
        expect(u.status === "fulfilled" && u.value?.id).toBe(user.id);
        return w.status === "fulfilled" ? { i, id: w.value.id } : null;
      }),
    );
    const ok = made.filter((m) => m !== null);
    expect(ok).toHaveLength(161); // 160 of their own, and one of the 40
    const read = await Promise.all(ok.map(async (m) => ({ ...m, e: await instances[(m.i + 7) % instances.length]!.getEntity(m.id) })));
    for (const { i, id, e } of read) expect(e).toMatchObject({ id, name: `Page ${i}`, summary: `Summary ${i}` });
    // A refused write left nothing behind: one versions row for each write that went through (user, world, pages).
    const dump = await instances[0]!.dump();
    expect(dump.versions).toHaveLength(ok.length + 2);
    expect(dump.entities).toHaveLength(ok.length);
    expect(pooler.stats).toMatchObject({ pipelined: 0, namedStatements: 0 });
    expect(pooler.stats.maxClients).toBeGreaterThan(15); // more than session mode allows in all
  } finally {
    await Promise.all(instances.map((s) => s.close()));
    await pooler.close();
  }
}, 60_000);
