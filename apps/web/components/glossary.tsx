import Link from "next/link";
import type { GlossaryTerm, Scope } from "@continuity/core";
import { app, basePath } from "@/lib/server";
import { Markdown } from "./markdown";

const letterOf = (t: string) => {
  const c = t.replace(/^(the|an?)\s+/i, "").charAt(0).toUpperCase();
  return /[A-Z]/.test(c) ? c : "#";
};

/**
 * Gap list Phase 6 (SPEC "Web app screens"): the world's glossary terms A to Z, with search. Terms come from the
 * Glossary page; editing happens there.
 */
export async function GlossaryScreen({ scope, query }: { scope: Scope; query?: string }) {
  const { page, terms, hidden } = await (await app()).views.glossary(scope);
  const base = basePath(scope);
  const q = query?.trim().toLowerCase() ?? "";
  const shown = q ? terms.filter((t) => `${t.term} ${t.definition} ${t.category}`.toLowerCase().includes(q)) : terms;
  const groups = new Map<string, GlossaryTerm[]>();
  for (const t of shown) groups.set(letterOf(t.term), [...(groups.get(letterOf(t.term)) ?? []), t]);
  const path = `${base}/glossary`;
  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="page-title">Glossary</h1>
          <p className="mt-1.5 max-w-[70ch] text-muted">
            Slang, oaths, forms of address and other words of {scope.world.name}, A to Z.
            {page && (
              <>
                {" "}
                They come from the <Link href={`${base}/e/${page.slug}`} className="link">{page.name}</Link> page, where you edit them. The GM gets the ones a scene names with its context.
              </>
            )}
          </p>
        </div>
      </div>
      {!page ? (
        <div className="card flex flex-col gap-2">
          <h2 className="card-title">No glossary page yet</h2>
          <p className="text-muted">
            Make a Setting page named Glossary, with a section per kind of word (Oaths, Forms of address) and a line per term, written like <code>- **Term**: what it means</code>. The GM fills it in during worldbuilding too.
          </p>
          <p>
            <Link href={`${base}/new?type=concept`} className="btn-primary">
              New glossary page
            </Link>
          </p>
        </div>
      ) : (
        <>
          <form role="search" action={path} className="flex h-11 items-center gap-2 rounded-lg border border-line-strong bg-surface px-3 focus-within:border-accent">
            <input name="q" defaultValue={query ?? ""} placeholder="Search the glossary" aria-label="Search the glossary" className="h-full flex-1 bg-transparent outline-none" />
            {q && (
              <Link href={path} className="link text-[13px]">
                Clear
              </Link>
            )}
          </form>
          {groups.size > 1 && (
            <nav aria-label="Letters" className="-mt-2 flex flex-wrap gap-1 text-[13px]">
              {[...groups.keys()].map((l) => (
                <a key={l} href={`#letter-${l}`} className="link rounded px-1.5 py-0.5 font-semibold">
                  {l}
                </a>
              ))}
            </nav>
          )}
          {!scope.spoilers && hidden > 0 && <p className="-mt-2 text-xs text-faint">Player view: {hidden} secret term{hidden === 1 ? "" : "s"} the PC doesn&apos;t know left out.</p>}
          {shown.length === 0 ? (
            <p className="text-muted">{q ? `Nothing matches “${query}”.` : "The glossary page has no terms yet. Write each as a line like - **Term**: what it means."}</p>
          ) : (
            <div className="flex flex-col gap-5" aria-label="Glossary terms">
              {[...groups].map(([letter, list]) => (
                <section key={letter} id={`letter-${letter}`} aria-labelledby={`h-${letter}`} className="flex flex-col gap-2">
                  <h2 id={`h-${letter}`} className="border-b border-line pb-1 font-serif text-xl font-semibold">
                    {letter}
                  </h2>
                  <dl className="flex flex-col divide-y divide-line-soft overflow-hidden rounded-xl border border-line bg-surface">
                    {list.map((t) => (
                      <div key={`${t.sectionId}-${t.term}`} className="flex flex-col gap-0.5 px-4 py-2.5 sm:flex-row sm:gap-4">
                        <dt className="flex flex-col sm:w-56 sm:shrink-0">
                          <b className="font-serif text-[16px] font-semibold text-ink">{t.term}</b>
                          <span className="text-xs text-faint">
                            {t.category}
                            {t.secret && " · secret"}
                          </span>
                        </dt>
                        <dd className="min-w-0 flex-1 text-[15px]">
                          <Markdown>{t.definition}</Markdown>
                        </dd>
                      </div>
                    ))}
                  </dl>
                </section>
              ))}
            </div>
          )}
        </>
      )}
    </>
  );
}
