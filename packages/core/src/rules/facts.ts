/**
 * Quick facts (SPEC "Quick facts"): a few structured fields per page type, stored on `entities.facts`.
 * World facts have `campaignId` null; a campaign's fact for the same field overrides the world's in that campaign.
 * A fact that names a page stores the page id. A secret fact has knowers (`knowledge`, target type `fact`).
 */
import { randomUUID } from "node:crypto";
import { FACT_FIELDS, type EntityType, type Fact, type FactField } from "../enums";
import type { Entity, Storage } from "../storage/types";
import { ok, refuse, type Result } from "./result";

export const factFields = (type: EntityType): readonly FactField[] => FACT_FIELDS[type];

/** Whether a stored fact still makes sense on a page of `type`: the field exists there, and a choice is one of its choices. */
export function factFits(type: EntityType, fact: Pick<Fact, "field" | "value">): boolean {
  const field = FACT_FIELDS[type].find((f) => f.key === fact.field);
  return !!field && (field.kind !== "choice" || field.choices!.includes(fact.value));
}

/** The facts that apply in a campaign (or the world, with null): campaign values win over world values. */
export function effectiveFacts(entity: Pick<Entity, "facts" | "type">, campaignId: string | null): Fact[] {
  const out: Fact[] = [];
  for (const field of FACT_FIELDS[entity.type]) {
    const mine = campaignId ? entity.facts.find((f) => f.field === field.key && f.campaignId === campaignId) : undefined;
    const world = entity.facts.find((f) => f.field === field.key && f.campaignId === null);
    const f = mine ?? world;
    if (f) out.push(f);
  }
  return out;
}

/**
 * Merges `changes` (field key → value, or null / "" to clear) into one layer of a page's facts. Page fields are
 * resolved with `resolvePage`; choice fields must be one of their choices. Returns the new full list and the facts
 * this call set (for knowers). Nothing is written here.
 */
export async function mergeFacts(
  entity: Pick<Entity, "facts" | "type" | "slug">,
  changes: Record<string, string | null>,
  layer: string | null,
  visibility: Fact["visibility"],
  resolvePage: (ref: string) => Promise<Result<Entity>>,
): Promise<Result<{ facts: Fact[]; set: Fact[] }>> {
  const fields = FACT_FIELDS[entity.type];
  let facts = [...entity.facts];
  const set: Fact[] = [];
  for (const [key, raw] of Object.entries(changes)) {
    const field = fields.find((f) => f.key === key);
    if (!field) {
      const allowed = fields.map((f) => f.key).join(", ");
      return refuse("invalid", allowed ? `${entity.slug} is a ${entity.type}; its quick facts are ${allowed}. "${key}" isn't one.` : `A ${entity.type} page has no quick facts.`);
    }
    const existing = facts.find((f) => f.field === key && f.campaignId === layer);
    const text = (raw ?? "").trim();
    if (!text) {
      facts = facts.filter((f) => f !== existing);
      continue;
    }
    let value = text;
    if (field.kind === "choice") {
      value = text.toLowerCase();
      if (!field.choices!.includes(value)) return refuse("invalid", `Quick fact "${key}" must be one of ${field.choices!.join(", ")}.`);
    } else if (field.kind === "page") {
      const r = await resolvePage(text);
      if (!r.ok) {
        const { rule, message, ...extra } = r.refusal;
        return refuse(rule, `Quick fact "${key}": ${message}`, extra);
      }
      value = r.value.id;
    } else if (text.length > 200) {
      return refuse("invalid", `Quick fact "${key}" is a short line (200 characters at most).`);
    }
    const fact: Fact = { id: existing?.id ?? randomUUID(), field: key, value, campaignId: layer, visibility };
    facts = existing ? facts.map((f) => (f === existing ? fact : f)) : [...facts, fact];
    set.push(fact);
  }
  return ok({ facts, set });
}

/** A quick fact ready to show: its label, its value as text (a page's name), the page it names, and who knows it. */
export interface FactView {
  fact: Fact;
  label: string;
  text: string;
  page: Pick<Entity, "id" | "slug" | "name" | "type"> | null;
  /** Secret and the PC doesn't know it (always false with no PC on the sheet and the fact public). */
  secret: boolean;
  /** For a secret fact: who knows it (entity names). */
  knowers: string[];
}

/** The facts that apply in this campaign (or the world), with page names filled in and secrets marked against the PC. */
export async function describeFacts(storage: Storage, entity: Entity, campaignId: string | null, pcId: string | null): Promise<FactView[]> {
  const out: FactView[] = [];
  for (const fact of effectiveFacts(entity, campaignId)) {
    const field = FACT_FIELDS[entity.type].find((f) => f.key === fact.field)!;
    let page: FactView["page"] = null;
    let text = fact.value;
    if (field.kind === "page") {
      const e = await storage.getEntity(fact.value);
      if (!e || e.status === "rejected") continue;
      page = { id: e.id, slug: e.slug, name: e.name, type: e.type };
      text = e.name;
    }
    let knowers: string[] = [];
    let secret = false;
    if (fact.visibility === "secret") {
      const ids = await storage.listKnowers("fact", fact.id);
      secret = !pcId || !ids.includes(pcId);
      for (const id of ids) {
        const k = await storage.getEntity(id);
        if (k) knowers.push(k.name);
      }
    }
    out.push({ fact, label: field.label, text, page, secret, knowers });
  }
  return out;
}

/** One compact line: "Age 40 · Home: Volantis · Status: alive". */
export const factsLine = (facts: FactView[]): string => facts.map((f) => `${f.label}: ${f.text}`).join(" · ");
