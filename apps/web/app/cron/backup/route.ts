/**
 * The daily backup (docs/remote.md "Backups"), called by Vercel's scheduler with CRON_SECRET as a bearer token.
 * Exports every account's worlds and campaigns to a private GitHub repository. Answers counts only, never content.
 */
import { backupFiles, pushBackup, RulesEngine } from "@continuity/core";
import { createHash, timingSafeEqual } from "node:crypto";
import { isRemote, remoteDb } from "@/lib/server";

export const dynamic = "force-dynamic";
export const maxDuration = 240; // reads every world and campaign

const hash = (s: string) => createHash("sha256").update(s).digest();

export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET?.trim();
  if (!isRemote() || !secret) return Response.json({ error: "Backups aren't set up." }, { status: 404 });
  if (!timingSafeEqual(hash(req.headers.get("authorization") ?? ""), hash(`Bearer ${secret}`))) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const repo = process.env.BACKUP_GITHUB_REPO?.trim();
  const token = process.env.BACKUP_GITHUB_TOKEN?.trim();
  try {
    if (!repo || !token) throw new Error("Set BACKUP_GITHUB_REPO and BACKUP_GITHUB_TOKEN.");
    const files = await backupFiles(new RulesEngine((await remoteDb()).storage));
    return Response.json(await pushBackup(files, { repo, token }));
  } catch (e) {
    const message = e instanceof Error ? e.message : "unknown error";
    console.error("backup failed:", message);
    return Response.json({ error: message.replace(/postgres(ql)?:\/\/[^\s]+/g, "<url>").slice(0, 300) }, { status: 500 });
  }
}
