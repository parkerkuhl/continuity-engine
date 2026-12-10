/** Validation of a ruling's changeable fields, shared by both storage backends. */
import { ProsePattern, RulingKind, RulingStatus } from "../enums";
import { StorageError, type RulingPatch } from "./types";

const phrases = (xs: string[]) => [...new Set(xs.map((x) => x.trim()).filter(Boolean))];

export function rulingPatch(input: RulingPatch): RulingPatch {
  const out: RulingPatch = {};
  const bad = (what: string): never => {
    throw new StorageError("invalid", `invalid ruling ${what}`);
  };
  if (input.kind !== undefined) out.kind = RulingKind.safeParse(input.kind).success ? input.kind : bad("kind");
  if (input.status !== undefined) out.status = RulingStatus.safeParse(input.status).success ? input.status : bad("status");
  if (input.rule !== undefined) out.rule = input.rule === null ? null : input.rule.trim() || null;
  if (input.replacedById !== undefined) out.replacedById = input.replacedById;
  if (input.entityIds !== undefined) out.entityIds = [...new Set(input.entityIds)];
  if (input.watch !== undefined) out.watch = phrases(input.watch);
  if (input.patterns !== undefined) out.patterns = [...new Set(input.patterns)].map((p) => (ProsePattern.safeParse(p).success ? p : bad("pattern")));
  return out;
}
