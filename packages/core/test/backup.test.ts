// The hosted app's daily backup (docs/remote.md "Backups"): what it exports, that it imports back, and what it sends to GitHub.
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { RulesEngine, backupFiles, pushBackup } from "../src";
import { USER, seed, setup } from "./helpers";

/** Enough of GitHub's git API to hold one branch. */
function github(isPrivate = true) {
  const commits = new Map([["c0", { tree: "t0" }]]);
  const state = { head: "c0", tree: [] as { path: string; content: string }[], calls: [] as string[], commits };
  const send = (async (url: string, init: RequestInit) => {
    const path = url.replace("https://api.github.com/repos/me/backup", "");
    const body = init.body ? JSON.parse(init.body as string) : null;
    state.calls.push(`${init.method} ${path}`);
    const json = (x: unknown) => new Response(JSON.stringify(x));
    if (path === "") return json({ private: isPrivate, default_branch: "main" });
    if (path === "/git/ref/heads/main") return json({ object: { sha: state.head } });
    if (init.method === "GET") return json({ tree: { sha: commits.get(state.head)!.tree } });
    if (path === "/git/trees") {
      state.tree = body.tree;
      return json({ sha: createHash("sha1").update(JSON.stringify(body.tree)).digest("hex") });
    }
    if (path === "/git/commits") {
      expect(body.parents).toEqual([state.head]);
      commits.set(`c${commits.size}`, { tree: body.tree });
      return json({ sha: `c${commits.size - 1}` });
    }
    state.head = body.sha;
    return json({});
  }) as unknown as typeof fetch;
  return { state, send };
}

async function game() {
  const base = await setup();
  await seed(base.storage, base.world.id);
  const campaign = await base.storage.createCampaign({ worldId: base.world.id, ownerId: base.user.id, name: "Run 1", approvalMode: "autopilot" }, USER);
  return { ...base, campaign, engine: new RulesEngine(base.storage) };
}

describe("daily backup", () => {
  it("exports every world and campaign, each folder importable", async () => {
    const g = await game();
    const files = await backupFiles(g.engine);
    const part = (marker: string) => new Map([...files].filter(([p]) => p.includes(marker)).map(([p, t]) => [p.slice(p.indexOf(marker) + marker.length), t]));
    const world = part("/world/");
    const campaign = part(`/campaigns/run-1-${g.campaign.id.slice(0, 8)}/`);
    expect(world.size).toBeGreaterThan(1);

    const fresh = await setup();
    const engine = new RulesEngine(fresh.storage, { ownerId: fresh.user.id });
    const back = await engine.importCampaign(campaign);
    expect(back.ok).toBe(true);
    const pages = async (s: typeof g.storage, id: string) => (await s.listEntities(id)).map((e) => e.slug).sort();
    const restored = (await fresh.storage.listWorlds()).find((w) => w.id !== fresh.world.id)!;
    expect(await pages(fresh.storage, restored.id)).toEqual(await pages(g.storage, g.world.id));
  }, 30_000); // two databases, which PGlite is slow to start

  it("commits once, then only when something changed", async () => {
    const g = await game();
    const gh = github();
    const run = async () => pushBackup(await backupFiles(g.engine), { repo: "me/backup", token: "x", fetch: gh.send });
    expect(await run()).toMatchObject({ changed: true, commit: "c1" });
    expect(await run()).toMatchObject({ changed: false, commit: "c1" });
    await g.storage.createEntity({ worldId: g.world.id, type: "place", name: "New Harbor", source: "invention" }, USER);
    expect(await run()).toMatchObject({ changed: true, commit: "c2" });
    expect(gh.state.tree.some((f) => f.path.endsWith("places/new-harbor.md"))).toBe(true);
  });

  it("sends nothing to a public repository", async () => {
    const gh = github(false);
    await expect(pushBackup(new Map([["a.md", "secret"]]), { repo: "me/backup", token: "x", fetch: gh.send })).rejects.toThrow("public");
    expect(gh.state.calls).toEqual(["GET "]);
  });
});
