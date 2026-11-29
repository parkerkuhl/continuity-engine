/**
 * Quick facts in page front matter (SPEC "Page format and export layout"): `facts` maps each field to its value,
 * a page slug for page fields. A secret fact is written as `{value, secret: true, knows: [slugs]}`.
 *
 *   facts: {age: "41", home: volantis, faction: {value: golden-company, secret: true, knows: [rickard-snow]}}
 */
import { randomUUID } from "node:crypto";
import { FACT_FIELDS, type EntityType, type Fact } from "../enums";
import type { Entity, Storage, WriteMeta } from "../storage/types";
import { PageFormatError, type FactsFrontMatter } from "./entity-page";

export type { FactsFrontMatter };


/** One layer's facts as front matter, or undefined when there are none. */
export async function exportFacts(storage: Storage, entity: Entity, layer: (f: Fact) => boolean, slugOf: Map<string, string>): Promise<FactsFrontMatter | undefined> {
  const out: FactsFrontMatter = {};
  const kinds = new Map(FACT_FIELDS[entity.type].map((f) => [f.key, f.kind]));
  for (const f of entity.facts.filter(layer)) {
    const value = kinds.get(f.field) === "page" ? slugOf.get(f.value) : f.value;
    if (!value) continue;
    if (f.visibility === "secret") {
      const knows = (await storage.listKnowers("fact", f.id)).map((id) => slugOf.get(id)).filter((s): s is string => !!s).sort();
      out[f.field] = { value, secret: true, knows };
    } else out[f.field] = value;
  }
  return Object.keys(out).length ? out : undefined;
}

/** Check a page's front matter facts against its type and the pages the import knows. Writes nothing. */
export function checkFacts(facts: FactsFrontMatter, type: EntityType, known: Set<string>, file: string): void {
  const fields = FACT_FIELDS[type];
  for (const [key, raw] of Object.entries(facts)) {
    const field = fields.find((f) => f.key === key);
    if (!field) throw new PageFormatError(file, `"${key}" is not a quick fact of a ${type}`);
    const value = typeof raw === "string" ? raw : raw.value;
    if (field.kind === "choice" && !field.choices!.includes(value)) throw new PageFormatError(file, `quick fact "${key}" must be one of ${field.choices!.join(", ")}`);
    if (field.kind === "page" && !known.has(value)) throw new PageFormatError(file, `quick fact "${key}" names "${value}", which is not a page here`);
    for (const k of typeof raw === "string" ? [] : raw.knows) if (!known.has(k)) throw new PageFormatError(file, `quick fact "${key}": knower "${k}" is not a page here`);
  }
}

/** Write checked front matter facts into one layer of a page (one entity write, plus one per secret fact's knowers). */
export async function applyFacts(
  storage: Storage,
  entityId: string,
  facts: FactsFrontMatter,
  layer: string | null,
  idOf: Map<string, string>,
  meta: WriteMeta,
): Promise<void> {
  if (!Object.keys(facts).length) return;
  const entity = (await storage.getEntity(entityId))!;
  const kinds = new Map(FACT_FIELDS[entity.type].map((f) => [f.key, f.kind]));
  const knowers: { id: string; holders: string[] }[] = [];
  const added: Fact[] = Object.entries(facts).map(([field, raw]) => {
    const value = typeof raw === "string" ? raw : raw.value;
    const fact: Fact = {
      id: randomUUID(),
      field,
      value: kinds.get(field) === "page" ? idOf.get(value)! : value,
      campaignId: layer,
      visibility: typeof raw === "string" ? "public" : "secret",
    };
    if (typeof raw !== "string" && raw.knows.length) knowers.push({ id: fact.id, holders: raw.knows.map((k) => idOf.get(k)!) });
    return fact;
  });
  const keep = entity.facts.filter((f) => f.campaignId !== layer || !(f.field in facts));
  await storage.updateEntity(entityId, { facts: [...keep, ...added] }, meta);
  for (const k of knowers) await storage.addFactKnowers(entityId, k.id, k.holders, meta);
}
