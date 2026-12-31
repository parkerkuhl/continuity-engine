import Link from "next/link";
import type { Scope } from "@continuity/core";
import { approvePage, approvePages, rejectPage } from "@/app/actions";
import { app, basePath, pageQueue } from "@/lib/server";
import { ActionForm } from "./action-form";
import { Fold } from "./fold";
import { TYPE_LABEL, TYPE_PLURAL } from "./wiki-browser";

/** With more pages than this, of more than one type, the queue folds by type. */
const FLAT = 5;

function ApproveMany({ ids, path, label, primary }: { ids: string[]; path: string; label: string; primary?: boolean }) {
  return (
    <ActionForm action={approvePages} className="flex flex-col items-end">
      {ids.map((id) => (
        <input key={id} type="hidden" name="entityId" value={id} />
      ))}
      <input type="hidden" name="path" value={path} />
      <button className={primary ? "btn-primary btn-sm" : "btn btn-sm"}>{label}</button>
    </ActionForm>
  );
}

/** Pages the GM drafted that wait for approval (SPEC Phase 0: nothing drafted becomes canon without it). */
export async function PageQueue({ scope, path, collapse = false }: { scope: Scope; path: string; collapse?: boolean }) {
  const pages = await pageQueue(scope);
  if (!pages.length) return null;
  const base = basePath(scope);
  const types = (Object.keys(TYPE_LABEL) as (keyof typeof TYPE_LABEL)[]).map((t) => [t, pages.filter((p) => p.entity.type === t)] as const).filter(([, rows]) => rows.length > 0);
  const list = (rows: typeof pages) => (
    <ul>
      {rows.map(({ entity: e, line, sections }) => (
        <li key={e.id} className="flex flex-wrap items-start justify-between gap-3 border-b border-line-soft px-5 py-4 last:border-b-0">
          <div className="min-w-0 flex-[1_1_320px]">
            <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
              <span className="pill bg-pending font-bold text-[#1c1e21]">Draft</span>
              <span>{TYPE_LABEL[e.type]}</span>
              <span>
                {sections} section{sections === 1 ? "" : "s"}
              </span>
              {e.source === "unverified" && <span className="font-semibold text-warn">Unverified</span>}
              {e.campaignId && <span>This campaign</span>}
            </div>
            <Link href={`${base}/e/${e.slug}`} className="mt-1 block font-serif text-[19px] font-semibold text-ink hover:text-accent">
              {e.name}
            </Link>
            {line && <p className="line-clamp-2 text-muted">{line}</p>}
          </div>
          <div className="flex gap-2">
            <ActionForm action={approvePage}>
              <input type="hidden" name="entityId" value={e.id} />
              <input type="hidden" name="path" value={path} />
              <button className="btn-primary btn-sm" aria-label={`Approve ${e.name}`}>
                Approve
              </button>
            </ActionForm>
            <ActionForm action={rejectPage}>
              <input type="hidden" name="entityId" value={e.id} />
              <input type="hidden" name="path" value={path} />
              <button className="btn btn-sm" aria-label={`Reject ${e.name}`}>
                Reject
              </button>
            </ActionForm>
          </div>
        </li>
      ))}
    </ul>
  );
  return (
    <section aria-label="New pages" className="overflow-hidden rounded-xl border border-line bg-surface">
      <div className="flex items-center justify-between gap-3 border-b border-line bg-subtle px-5 py-3 text-[13px] text-muted">
        <span>New pages the GM drafted</span>
        <span className="flex items-center gap-3">
          {pages.length} waiting
          <ApproveMany ids={pages.map((p) => p.entity.id)} path={path} label={`Approve all pages (${pages.length})`} primary />
        </span>
      </div>
      {types.length > 1 && pages.length > FLAT ? (
        types.map(([t, rows], i) => {
          const one = rows.length === 1;
          const name = t === "concept" ? `setting page${one ? "" : "s"}` : (one ? TYPE_LABEL[t] : TYPE_PLURAL[t]).toLowerCase();
          return (
            <Fold
              key={t}
              foldKey={`pages:${path}:${t}`}
              defaultOpen={i === 0 && !collapse}
              className="border-b border-line last:border-b-0"
              summaryClassName="px-5 py-3"
              heading={
                <h3 className="flex items-baseline gap-2 font-serif text-lg font-semibold">
                  {TYPE_PLURAL[t]} <span className="font-sans text-[13px] font-normal text-muted">{rows.length}</span>
                </h3>
              }
            >
              <div className="flex justify-start px-5 pb-3">
                <ApproveMany ids={rows.map((p) => p.entity.id)} path={path} label={`Approve ${one ? "this" : `these ${rows.length}`} ${name}`} />
              </div>
              <div className="border-t border-line-soft">{list(rows)}</div>
            </Fold>
          );
        })
      ) : collapse ? (
        <details className="group">
          <summary className="cursor-pointer list-none px-5 py-3 text-[13px] font-medium text-accent hover:text-accent-hover [&::-webkit-details-marker]:hidden">
            <span className="group-open:hidden">Show the {pages.length} pages</span>
            <span className="hidden group-open:inline">Hide the list</span>
          </summary>
          {list(pages)}
        </details>
      ) : (
        list(pages)
      )}
    </section>
  );
}
