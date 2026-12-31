/**
 * The hosted app's daily backup: every world and campaign as its Markdown export, committed to a private GitHub
 * repository when something changed. Reads only; the one thing it writes is a commit in that repository.
 */
import type { RulesEngine } from "./rules/engine";
import { slugify } from "./slug";
import type { Files } from "./markdown/world";

const README = `# Continuity Engine backup

Written by the hosted app once a day, when something changed. Every commit replaces all the files, so don't edit them here.

- \`<world>/world\`: the world on its own.
- \`<world>/campaigns/<campaign>\`: a campaign with its world.

To restore one, zip what's inside its folder and use Import on the app's home page. These files include GM secrets, so keep this
repository private.
`;

/** Every world and campaign the engine's account can see. Each folder holds one export, which Import can read back. */
export async function backupFiles(engine: RulesEngine): Promise<Files> {
  const out: Files = new Map([["README.md", README]]);
  const add = (folder: string, files: Files) => {
    for (const [path, text] of files) out.set(`${folder}/${path}`, text);
  };
  // The short id keeps two worlds with the same name apart.
  const folder = (x: { id: string; name: string }) => `${slugify(x.name)}-${x.id.slice(0, 8)}`;
  for (const w of await engine.storage.listWorlds()) {
    const world = await engine.exportWorld(w.id);
    if (!world.ok) throw new Error(`Export of world ${w.id} failed: ${world.refusal.message}`);
    add(`${folder(w)}/world`, world.value);
    for (const c of await engine.storage.listCampaigns(w.id)) {
      const campaign = await engine.exportCampaign(c.id);
      if (!campaign.ok) throw new Error(`Export of campaign ${c.id} failed: ${campaign.refusal.message}`);
      add(`${folder(w)}/campaigns/${folder(c)}`, campaign.value);
    }
  }
  return out;
}

export type BackupResult = { changed: boolean; files: number; commit: string };

/** Makes the repository's default branch hold exactly `files`, as one commit. Refuses a repository that isn't private. */
export async function pushBackup(files: Files, opts: { repo: string; token: string; fetch?: typeof fetch; now?: Date }): Promise<BackupResult> {
  const send = opts.fetch ?? fetch;
  if (!/^[\w.-]+\/[\w.-]+$/.test(opts.repo)) throw new Error("BACKUP_GITHUB_REPO must look like owner/name.");
  const api = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
    const res = await send(`https://api.github.com/repos/${opts.repo}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${opts.token}`,
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
        "user-agent": "continuity-engine-backup",
        ...(body !== undefined && { "content-type": "application/json" }),
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok) throw new Error(`GitHub answered ${res.status} to ${method} ${path || "/"}`);
    return (await res.json()) as T;
  };

  const repo = await api<{ private: boolean; default_branch: string }>("GET", "");
  if (repo.private !== true) throw new Error("The backup repository is public. Backups hold GM secrets, so nothing was sent. Make it private.");
  const ref = `heads/${repo.default_branch}`;
  const head = (await api<{ object: { sha: string } }>("GET", `/git/ref/${ref}`)).object.sha;
  const before = (await api<{ tree: { sha: string } }>("GET", `/git/commits/${head}`)).tree.sha;
  // No base_tree: the new tree is the whole backup, so a deleted world leaves the latest files (its history stays).
  const tree = await api<{ sha: string }>("POST", "/git/trees", {
    tree: [...files].map(([path, content]) => ({ path, mode: "100644", type: "blob", content })),
  });
  if (tree.sha === before) return { changed: false, files: files.size, commit: head };
  const day = (opts.now ?? new Date()).toISOString().slice(0, 10);
  const commit = await api<{ sha: string }>("POST", "/git/commits", { message: `Backup ${day}`, tree: tree.sha, parents: [head] });
  await api("PATCH", `/git/refs/${ref}`, { sha: commit.sha });
  return { changed: true, files: files.size, commit: commit.sha };
}
