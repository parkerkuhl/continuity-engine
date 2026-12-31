import type { ReactNode } from "react";
import { Fold, FoldControls } from "./fold";

/** A list this short stays whole. */
const FLAT = 8;

/** Rows grouped by chapter, newest chapter first, each group in the order the rows came; rows with no chapter go last. */
export function chapterGroups<T>(rows: T[], chapterOf: (row: T) => number | null): [number | null, T[]][] {
  const groups = new Map<number | null, T[]>();
  for (const r of rows) {
    const ch = chapterOf(r);
    groups.set(ch, [...(groups.get(ch) ?? []), r]);
  }
  return [...groups].sort(([a], [b]) => (b ?? -1) - (a ?? -1));
}

export const chapterLabel = (ch: number | null) => (ch === null ? "No chapter" : `Chapter ${ch}`);

/** An entity page's updates (or what a character knows), folded by chapter. The newest chapter and any with something waiting start open. */
export function ByChapter({
  rows,
  foldKey,
  noun,
  listClassName,
}: {
  rows: { chapter: number | null; waiting: boolean; node: ReactNode }[];
  foldKey: string;
  noun: string;
  listClassName: string;
}) {
  const groups = chapterGroups(rows, (r) => r.chapter);
  if (rows.length <= FLAT || groups.length < 2) return <ul className={listClassName}>{rows.map((r) => r.node)}</ul>;
  return (
    <>
      <div className="flex flex-wrap gap-2">
        <FoldControls />
      </div>
      {groups.map(([ch, list], i) => {
        const waiting = list.filter((r) => r.waiting).length;
        return (
          <Fold
            key={ch}
            foldKey={`${foldKey}:${ch}`}
            defaultOpen={i === 0 || waiting > 0}
            className="border-t border-line-soft pt-3"
            heading={
              <>
                <h3 className="font-serif text-lg font-semibold">{chapterLabel(ch)}</h3>
                <span className="text-[13px] text-muted">
                  {list.length} {noun}
                  {list.length === 1 ? "" : "s"}
                </span>
                {waiting > 0 && <span className="pill bg-warn-soft text-warn">{waiting} waiting</span>}
              </>
            }
          >
            <ul className={`mt-3 ${listClassName}`}>{list.map((r) => r.node)}</ul>
          </Fold>
        );
      })}
    </>
  );
}
