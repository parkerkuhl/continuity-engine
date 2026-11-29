import Link from "next/link";
import type { PageRef } from "@continuity/core";
import { setParent } from "@/app/actions";
import { ActionForm } from "./action-form";
import { TYPE_LABEL } from "./wiki-browser";

/**
 * Nested pages (SPEC "Nested pages"): the pages directly inside this one, and the form that moves this page
 * inside another page of the world (or takes it out). Loops are refused by the rules engine.
 */
export function PagePlace({
  entityId,
  campaignId,
  path,
  base,
  name,
  parent,
  children,
  pages,
}: {
  entityId: string;
  campaignId: string;
  path: string;
  base: string;
  name: string;
  parent: PageRef | null;
  children: PageRef[];
  pages: { name: string; slug: string }[];
}) {
  const listId = `parents-${entityId}`;
  return (
    <section aria-label="Pages inside" className="card-sm flex flex-col gap-2.5">
      <h2 className="text-[15px] font-semibold">Inside {name}</h2>
      {children.length === 0 ? (
        <p className="text-[13px] text-faint">No pages sit inside this one yet.</p>
      ) : (
        <ul className="flex flex-col gap-1 text-[13px]">
          {children.map((c) => (
            <li key={c.id} className="flex items-baseline justify-between gap-2">
              <Link href={`${base}/e/${c.slug}`} className="link font-semibold">
                {c.name}
              </Link>
              <span className="text-xs text-faint">{TYPE_LABEL[c.type]}</span>
            </li>
          ))}
        </ul>
      )}
      <details className="text-[13px]">
        <summary className="link cursor-pointer list-none [&::-webkit-details-marker]:hidden">{parent ? `Sits inside ${parent.name} · Move` : "Put this page inside another"}</summary>
        <ActionForm action={setParent} className="mt-2 flex flex-col gap-2">
          <input type="hidden" name="entityId" value={entityId} />
          <input type="hidden" name="campaignId" value={campaignId} />
          <input type="hidden" name="path" value={path} />
          <label className="flex flex-col gap-1 text-xs font-semibold text-muted">
            Inside
            <input name="parent" list={listId} defaultValue={parent?.name ?? ""} key={parent?.id ?? "none"} placeholder="A page name, or empty for none" className="input font-normal" />
          </label>
          <datalist id={listId}>
            {pages.map((p) => (
              <option key={p.slug} value={p.name} />
            ))}
          </datalist>
          <p className="text-xs text-faint">A tavern sits inside its city, a city inside its region. Leave it empty to take the page out.</p>
          <button className="btn btn-sm self-start">Save</button>
        </ActionForm>
      </details>
    </section>
  );
}
