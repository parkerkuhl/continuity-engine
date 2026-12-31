/**
 * Continuity checks (SPEC "Continuity checks"): warnings built from stored, structured data only (quick facts and
 * update types), never from reading the prose. They don't refuse anything; they tell the GM where the scene and the
 * wiki disagree so it can fix one of them in the same turn.
 */
import type { Campaign, Entity, Storage, Update } from "../storage/types";
import { describeFacts, effectiveFacts } from "./facts";

export interface ContinuityCheck {
  /** What the check is about, so tests and the renderer can group them. */
  kind: "absent_status" | "item_holder" | "already_dead" | "fact_not_updated" | "unread_page" | "possible_leak";
  entity: Pick<Entity, "id" | "slug" | "name">;
  text: string;
  /** Built from a secret fact the PC doesn't know: shown in the GM ONLY block. */
  secret: boolean;
}

const brief = (e: Entity) => ({ id: e.id, slug: e.slug, name: e.name });

async function factValue(storage: Storage, e: Entity, campaign: Campaign, field: string, pcId: string | null) {
  const fact = effectiveFacts(e, campaign.id).find((f) => f.field === field);
  if (!fact) return null;
  let secret = false;
  if (fact.visibility === "secret") secret = !pcId || !(await storage.listKnowers("fact", fact.id)).includes(pcId);
  return { fact, secret };
}

/**
 * Checks on who and what is in a scene: a character whose status is dead or missing, and an item whose holder
 * isn't there. Used by `get_context` (before narrating) and `log_scene` (after).
 */
export async function presenceChecks(storage: Storage, campaign: Campaign, present: Entity[], place: Entity | null, pcId: string | null): Promise<ContinuityCheck[]> {
  const out: ContinuityCheck[] = [];
  const here = new Set([...present.map((e) => e.id), ...(place ? [place.id] : [])]);
  for (const e of present) {
    if (e.type === "character") {
      const s = await factValue(storage, e, campaign, "status", pcId);
      if (s && (s.fact.value === "dead" || s.fact.value === "missing")) {
        out.push({
          kind: "absent_status",
          entity: brief(e),
          secret: s.secret,
          text: `${e.name} is marked ${s.fact.value} (quick fact) but is listed as present. If that's still true, they can only appear as a body, a memory or a rumour; if it changed, set the status with edit_entity facts.`,
        });
      }
    }
    if (e.type === "item") {
      const h = await factValue(storage, e, campaign, "holder", pcId);
      if (h && !here.has(h.fact.value)) {
        const holder = await storage.getEntity(h.fact.value);
        if (holder && holder.status !== "rejected") {
          out.push({
            kind: "item_holder",
            entity: brief(e),
            secret: h.secret,
            text: `${e.name} is held by ${holder.name} (quick fact), who isn't in this scene. If it changed hands, set its holder with edit_entity facts.`,
          });
        }
      }
    }
  }
  return out;
}

/** The earlier death update that was about this character: one naming only them, or any naming them once they are marked dead. */
async function earlierDeath(storage: Storage, campaign: Campaign, c: Entity, before: number, dead: boolean): Promise<Update | null> {
  const updates = await storage.listUpdates(campaign.id, { entityId: c.id, status: ["confirmed", "proposed"] });
  for (const u of updates) {
    if (u.type !== "death" || u.seq >= before) continue;
    if (dead) return u;
    let characters = 0;
    for (const id of u.entityIds) if ((await storage.getEntity(id))?.type === "character") characters++;
    if (characters === 1) return u;
  }
  return null;
}

/**
 * Checks on one stored update against quick facts: a death logged for someone already dead, and a death,
 * item hand-over or faction shift whose quick fact still says otherwise.
 */
export async function updateChecks(
  storage: Storage,
  campaign: Campaign,
  update: { type: string; entityIds: string[]; seq: number },
  pcId: string | null,
): Promise<ContinuityCheck[]> {
  const out: ContinuityCheck[] = [];
  const entities: Entity[] = [];
  for (const id of update.entityIds) {
    const e = await storage.getEntity(id);
    if (e) entities.push(e);
  }
  const characters = entities.filter((e) => e.type === "character");
  if (update.type === "death") {
    // A death update also tags whoever was involved (the killer, a witness), and nothing stored says who died. So with
    // several characters, only the status facts tell them apart, and the living ones are never told to be dead.
    const rows = [];
    for (const c of characters) {
      const status = await factValue(storage, c, campaign, "status", pcId);
      const dead = status?.fact.value === "dead";
      const earlier = await earlierDeath(storage, campaign, c, update.seq, dead);
      rows.push({ c, dead, earlier, secret: !!status?.secret });
    }
    const fresh = rows.filter((r) => !r.earlier);
    if (!fresh.some((r) => r.dead)) {
      for (const { c, earlier, secret } of rows) {
        if (earlier) out.push({ kind: "already_dead", entity: brief(c), secret, text: `Update #${update.seq} logs a death for ${c.name}, whose death was already logged in #${earlier.seq}. If this is someone else, tag them instead; if #${earlier.seq} was wrong, pass supersedes.` });
      }
      if (rows.length === 1 && fresh.length === 1) {
        const { c, secret } = fresh[0]!;
        out.push({ kind: "fact_not_updated", entity: brief(c), secret, text: `Update #${update.seq} logs a death, but ${c.name}'s status quick fact isn't dead. Set it with edit_entity facts {"status": "dead"}.` });
      } else if (fresh.length === rows.length && rows.length > 1) {
        const about = rows.find((r) => r.c.id !== pcId) ?? rows[0]!;
        out.push({
          kind: "fact_not_updated",
          entity: brief(about.c),
          secret: rows.some((r) => r.secret),
          text: `Update #${update.seq} logs a death and names ${rows.map((r) => r.c.name).join(", ")}, but none of them has a status quick fact of dead. Set it with edit_entity facts {"status": "dead"} on the one who died only.`,
        });
      }
    }
  }
  if (update.type === "item") {
    for (const item of entities.filter((e) => e.type === "item")) {
      const h = await factValue(storage, item, campaign, "holder", pcId);
      if (!h || characters.length === 0) continue;
      if (!characters.some((c) => c.id === h.fact.value)) {
        const holder = await storage.getEntity(h.fact.value);
        out.push({
          kind: "fact_not_updated",
          entity: brief(item),
          secret: h.secret,
          text: `Update #${update.seq} is about ${item.name}, whose holder quick fact is still ${holder?.name ?? "someone else"}. If it changed hands, set its holder with edit_entity facts.`,
        });
      }
    }
  }
  if (update.type === "faction-shift") {
    const factions = entities.filter((e) => e.type === "faction");
    for (const c of characters) {
      const f = await factValue(storage, c, campaign, "faction", pcId);
      if (factions.length && f && !factions.some((x) => x.id === f.fact.value)) {
        const current = await storage.getEntity(f.fact.value);
        out.push({
          kind: "fact_not_updated",
          entity: brief(c),
          secret: f.secret,
          text: `Update #${update.seq} logs a faction shift, but ${c.name}'s faction quick fact is still ${current?.name ?? "the old one"}. Set it with edit_entity facts if they changed sides.`,
        });
      }
    }
  }
  return out;
}

/**
 * A page an update or secret named that the GM hadn't read this session and that wasn't in the scene. The write is
 * kept; the check shows what the page says now (summary and public quick facts, secret facts in GM ONLY) so the GM
 * can confirm the update fits it, and fix it if not.
 */
export async function unreadChecks(storage: Storage, campaign: Campaign, pages: Entity[], pcId: string | null): Promise<ContinuityCheck[]> {
  const out: ContinuityCheck[] = [];
  for (const e of pages) {
    const facts = await describeFacts(storage, e, campaign.id, pcId);
    const line = (fs: typeof facts) => (fs.length ? ` Quick facts: ${fs.map((f) => `${f.label}: ${f.text}`).join(" · ")}.` : "");
    out.push({
      kind: "unread_page",
      entity: brief(e),
      secret: false,
      text: `${e.name} wasn't read this session, so check your update against its page now: ${e.summary.trim() || "(no summary)"}${line(facts.filter((f) => !f.secret))} If it clashes, supersede or retract the update.`,
    });
    const hidden = facts.filter((f) => f.secret);
    if (hidden.length) out.push({ kind: "unread_page", entity: brief(e), secret: true, text: `${e.name}, secret quick facts:${line(hidden).replace(" Quick facts:", "")}` });
  }
  return out;
}

const STOP = new Set(
  "a an and are as at be but by for from had has have he her his i in is it its me my no not of on or our she so that the their them then there they this to was we were what when who will with you your".split(" "),
);
const words = (t: string) => t.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
/** Shingles this long count as shared wording. */
export const LEAK_WORDS = 4;

/**
 * The first run of LEAK_WORDS words that `shown` and `secret` share, if any, ignoring runs with fewer than two
 * words that aren't stopwords (so "he was in the" never counts).
 */
export function sharedPhrase(shown: string, secret: string, n = LEAK_WORDS): string | null {
  const s = words(secret);
  const runs = new Set<string>();
  for (let i = 0; i + n <= s.length; i++) {
    const run = s.slice(i, i + n);
    if (run.filter((w) => !STOP.has(w)).length >= 2) runs.add(run.join(" "));
  }
  const a = words(shown);
  for (let i = 0; i + n <= a.length; i++) {
    const run = a.slice(i, i + n).join(" ");
    if (runs.has(run)) return run;
  }
  return null;
}

/**
 * Every run of `n` words that `shown` shares with any of `sources` (each with two or more words that aren't
 * stopwords), in the order they appear in `shown`; a match skips ahead so overlapping runs count once.
 */
export function sharedPhrases(shown: string, sources: string[], n: number): string[] {
  const runs = new Set<string>();
  for (const src of sources) {
    const s = words(src);
    for (let i = 0; i + n <= s.length; i++) {
      const run = s.slice(i, i + n);
      if (run.filter((w) => !STOP.has(w)).length >= 2) runs.add(run.join(" "));
    }
  }
  const a = words(shown);
  const out: string[] = [];
  for (let i = 0; i + n <= a.length; i++) {
    const run = a.slice(i, i + n).join(" ");
    if (runs.has(run)) {
      out.push(run);
      i += n - 1;
    }
  }
  return out;
}

/** A quick fact's value (two or more words that aren't all stopwords) said word for word in `shown`. */
export function containsPhrase(shown: string, value: string): string | null {
  const v = words(value);
  if (v.length < 2 || v.filter((w) => !STOP.has(w)).length < 2) return null;
  return ` ${words(shown).join(" ")} `.includes(` ${v.join(" ")} `) ? v.join(" ") : null;
}
