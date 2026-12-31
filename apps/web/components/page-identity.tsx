import type { Entity } from "@continuity/core";
import { editIdentity } from "@/app/actions";
import { ConfirmedForm } from "./section-editor";
import { TYPE_LABEL } from "./wiki-browser";

/** Rename a page or change what kind of page it is. The old name stays as an alias, so links to it go on working. */
export function PageIdentity({ page, hidden }: { page: Pick<Entity, "name" | "type">; hidden: Record<string, string> }) {
  return (
    <details className="w-full min-w-0 text-[13px] text-muted sm:w-auto">
      <summary className="link w-fit cursor-pointer list-none [&::-webkit-details-marker]:hidden">Rename or change type</summary>
      <ConfirmedForm
        action={editIdentity}
        hidden={hidden}
        className="mt-2 flex flex-wrap items-end gap-2"
        trigger="Save"
        triggerClass="btn btn-sm"
        submit="Save"
        context={page.name}
        note="The GM sees the change at the start of the next session."
      >
        <label className="grid gap-1 text-xs font-semibold">
          Name
          <input key={page.name} name="name" defaultValue={page.name} required maxLength={200} className="input font-normal" />
        </label>
        <label className="grid gap-1 text-xs font-semibold">
          Kind of page
          <select key={page.type} name="type" defaultValue={page.type} className="input font-normal">
            {(Object.keys(TYPE_LABEL) as Entity["type"][]).map((t) => (
              <option key={t} value={t}>
                {TYPE_LABEL[t]}
              </option>
            ))}
          </select>
        </label>
        <p className="basis-full text-xs text-faint">The old name stays under Also called, so links to it keep working. Quick facts the new kind of page has no field for are taken off; History can bring them back.</p>
      </ConfirmedForm>
    </details>
  );
}
