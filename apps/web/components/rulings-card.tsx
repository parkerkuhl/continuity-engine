import type { Ruling } from "@continuity/core";
import { RULE_CHARS, rulingText, shortId } from "@continuity/core";
import { editRuling } from "@/app/actions";
import { ActionForm } from "@/components/action-form";

const KINDS: [Ruling["kind"], string][] = [
  ["voice", "Voice"],
  ["play", "How we play"],
  ["canon", "Canon"],
  ["character_inner_life", "PC's inner life"],
];

/**
 * The campaign's rulings (SPEC "Rulings"), grouped by kind. Each shows the rule the GM follows, with your own words
 * under it; you can reword the rule, move it to another kind, retire it or bring it back. Retiring keeps it in history.
 */
export function RulingsCard({ campaignId, path, rulings, only }: { campaignId: string; path: string; rulings: Ruling[]; only?: Ruling["kind"][] }) {
  const mine = rulings.filter((r) => !only || only.includes(r.kind));
  const live = mine.filter((r) => r.status === "active");
  const retired = mine.filter((r) => r.status === "retired");
  const byId = new Map(rulings.map((r) => [r.id, r]));
  const hidden = (r: Ruling) => (
    <>
      <input type="hidden" name="campaignId" value={campaignId} />
      <input type="hidden" name="rulingId" value={r.id} />
      <input type="hidden" name="path" value={path} />
    </>
  );
  const item = (r: Ruling) => {
    const rule = rulingText(r);
    const words = r.text.trim() !== rule ? r.text.trim() : null;
    return (
      <li key={r.id} className="flex flex-col gap-1">
        <p className="font-serif text-[15px] text-ink">{rule}</p>
        {words && <p className="text-[12px] text-muted">Your words: &ldquo;{words}&rdquo;</p>}
        <div className="flex flex-wrap items-center gap-3 text-[12px] text-faint">
          <span title="The id the GM uses for this ruling">[{shortId(r.id)}]</span>
          <details>
            <summary className="link cursor-pointer list-none text-[13px]">Edit</summary>
            <ActionForm action={editRuling} className="mt-2 flex flex-col gap-2">
              {hidden(r)}
              <label className="grid gap-1 text-[13px] text-muted">
                Rule the GM follows
                <textarea name="rule" rows={2} maxLength={RULE_CHARS} defaultValue={rule} className="input font-serif text-[15px] text-ink" />
              </label>
              <label className="grid w-fit gap-1 text-[13px] text-muted">
                Kind
                <select name="kind" defaultValue={r.kind} className="input">
                  {KINDS.map(([k, label]) => (
                    <option key={k} value={k}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              <button className="btn btn-sm w-fit">Save rule</button>
            </ActionForm>
          </details>
          <ActionForm action={editRuling}>
            {hidden(r)}
            <input type="hidden" name="retire" value="1" />
            <button className="link text-[13px]">Retire</button>
          </ActionForm>
        </div>
      </li>
    );
  };
  return (
    <div className="flex flex-col gap-3" aria-label="Rulings">
      {live.length === 0 && <p className="text-muted">None yet.</p>}
      {KINDS.filter(([k]) => !only || only.includes(k)).map(([k, label]) => {
        const xs = live.filter((r) => r.kind === k);
        if (!xs.length) return null;
        return (
          <div key={k} className="flex flex-col gap-2">
            {(!only || only.length > 1) && <h3 className="text-[13px] font-semibold tracking-[0.6px] text-muted uppercase">{label}</h3>}
            <ul className="flex flex-col gap-3">{xs.map(item)}</ul>
          </div>
        );
      })}
      {retired.length > 0 && (
        <details>
          <summary className="link w-fit cursor-pointer list-none text-[13px]">Retired ({retired.length})</summary>
          <ul className="mt-2 flex flex-col gap-2">
            {retired.map((r) => (
              <li key={r.id} className="flex flex-col gap-1">
                <p className="text-[14px] text-muted">{rulingText(r)}</p>
                <div className="flex flex-wrap items-center gap-3 text-[12px] text-faint">
                  {r.replacedById && byId.get(r.replacedById) && <span>Replaced by [{shortId(r.replacedById)}]</span>}
                  <ActionForm action={editRuling}>
                    {hidden(r)}
                    <input type="hidden" name="retire" value="0" />
                    <button className="link text-[13px]">Bring back</button>
                  </ActionForm>
                </div>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
