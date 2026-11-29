import Link from "next/link";
import type { FactField, FactView, Scope } from "@continuity/core";
import { setFacts } from "@/app/actions";
import type { PageLink } from "@/lib/server";
import { ActionForm } from "./action-form";
import { LockIcon } from "./icons";

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * Gap list Phase 3 (SPEC "Quick facts"): a few structured fields at the top of the page's sidebar, with an
 * Edit form. The player view leaves out secret facts the PC doesn't know (and their fields from the form).
 */
export function QuickFacts({
  scope,
  entityId,
  path,
  facts,
  pages,
}: {
  scope: Scope;
  entityId: string;
  path: string;
  facts: {
    fields: readonly FactField[];
    shown: FactView[];
    hidden: number;
    hiddenFields: string[];
  };
  pages: PageLink[];
}) {
  if (!facts.fields.length) return null;
  const base = path.slice(0, path.lastIndexOf("/e/"));
  const byField = new Map(facts.shown.map((f) => [f.fact.field, f]));
  const editable = facts.fields.filter(
    (f) => !facts.hiddenFields.includes(f.key),
  );
  const listId = `fact-pages-${entityId}`;
  return (
    <section
      aria-labelledby="facts-h"
      className="card-sm flex flex-col gap-2.5"
    >
      <h2 id="facts-h" className="text-[15px] font-semibold">
        Quick facts
      </h2>
      {facts.shown.length === 0 ? (
        <p className="text-[13px] text-faint">None set yet.</p>
      ) : (
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-[13px]">
          {facts.shown.map((f) => (
            <div key={f.fact.field} className="contents">
              <dt className="text-muted">{f.label}</dt>
              <dd className="flex min-w-0 flex-wrap items-center gap-1.5">
                {f.page ? (
                  <Link
                    href={`${base}/e/${f.page.slug}`}
                    className="link font-semibold"
                  >
                    {f.text}
                  </Link>
                ) : (
                  <b>
                    {f.fact.field === "status" || f.fact.field === "stance"
                      ? cap(f.text)
                      : f.text}
                  </b>
                )}
                {f.fact.visibility === "secret" && (
                  <span
                    className="flex items-center gap-1 text-xs text-muted"
                    title={
                      f.knowers.length
                        ? `Secret. Known to ${f.knowers.join(", ")}.`
                        : "Secret. Nobody in the story knows it yet."
                    }
                  >
                    <LockIcon className="h-[12px] w-[12px]" />
                    {f.secret
                      ? f.knowers.length
                        ? `known to ${f.knowers.join(", ")}`
                        : "secret"
                      : "the PC knows"}
                  </span>
                )}
              </dd>
            </div>
          ))}
        </dl>
      )}
      {facts.hidden > 0 && (
        <p className="text-xs text-faint">
          {facts.hidden === 1
            ? "1 secret fact is"
            : `${facts.hidden} secret facts are`}{" "}
          hidden in player view.
        </p>
      )}
      <details className="text-[13px]">
        <summary className="link cursor-pointer list-none [&::-webkit-details-marker]:hidden">
          Edit quick facts
        </summary>
        <ActionForm action={setFacts} className="mt-2 flex flex-col gap-2">
          <input type="hidden" name="entityId" value={entityId} />
          <input
            type="hidden"
            name="campaignId"
            value={scope.campaign?.id ?? ""}
          />
          <input type="hidden" name="path" value={path} />
          <datalist id={listId}>
            {pages.map((p) => (
              <option key={p.slug} value={p.name} />
            ))}
          </datalist>
          {/* Keyed on the stored values so the inputs show what was saved (defaultValue alone keeps the old choice). */}
          <div
            key={facts.shown
              .map(
                (f) => `${f.fact.field}=${f.fact.value}:${f.fact.visibility}`,
              )
              .join("|")}
            className="flex flex-col gap-2"
          >
            {editable.map((field) => {
              const cur = byField.get(field.key);
              const was = cur?.text ?? "";
              const wasSecret = cur?.fact.visibility === "secret";
              const id = `fact-${entityId}-${field.key}`;
              return (
                <div key={field.key} className="flex flex-col gap-1">
                  <input type="hidden" name="field" value={field.key} />
                  <input type="hidden" name={`was-${field.key}`} value={was} />
                  <input
                    type="hidden"
                    name={`wassecret-${field.key}`}
                    value={wasSecret ? "1" : ""}
                  />
                  <label
                    htmlFor={id}
                    className="text-xs font-semibold text-muted"
                  >
                    {field.label}
                  </label>
                  {field.kind === "choice" ? (
                    <select
                      id={id}
                      name={`fact-${field.key}`}
                      defaultValue={was}
                      className="input"
                    >
                      <option value="">Not set</option>
                      {field.choices!.map((c) => (
                        <option key={c} value={c}>
                          {cap(c)}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      id={id}
                      name={`fact-${field.key}`}
                      defaultValue={was}
                      maxLength={200}
                      list={field.kind === "page" ? listId : undefined}
                      placeholder={
                        field.kind === "page" ? "A page name" : "Not set"
                      }
                      className="input"
                    />
                  )}
                  <label className="flex items-center gap-1.5 text-xs text-muted">
                    <input
                      type="checkbox"
                      name={`secret-${field.key}`}
                      value="1"
                      defaultChecked={wasSecret}
                      className="accent-accent"
                    />{" "}
                    Secret
                  </label>
                </div>
              );
            })}
          </div>
          <p className="text-xs text-faint">
            {scope.campaign
              ? "Changes apply to this campaign only; the world page keeps its own values. Leave a field empty to clear this campaign's value."
              : "Changes apply to the world page and every campaign that hasn't set its own. Leave a field empty to clear it."}
          </p>
          <button className="btn btn-sm self-start">Save quick facts</button>
        </ActionForm>
      </details>
    </section>
  );
}
