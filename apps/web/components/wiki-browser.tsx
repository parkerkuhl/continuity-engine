import Link from "next/link";
import { imageUrl } from "./image-card";
import { levenshtein, slugify, type Entity, type Scope } from "@continuity/core";
import { app, basePath, wikiView, reviewQueue } from "@/lib/server";
import { setWorldAsOf } from "@/app/actions";
import { ActionForm } from "./action-form";
import { CopyButton } from "./copy-button";
import { Fold, FoldControls } from "./fold";
import { QuickJumpInput } from "./quick-jump";
import { SearchGlyph } from "./nav-link";

export const TYPE_LABEL: Record<Entity["type"], string> = {
  character: "Character",
  place: "Place",
  faction: "Faction",
  item: "Item",
  event: "Event",
  concept: "Setting",
  rule: "Rule",
};
export const TYPE_PLURAL: Record<Entity["type"], string> = {
  character: "Characters",
  place: "Places",
  faction: "Factions",
  item: "Items",
  event: "Events",
  concept: "Setting",
  rule: "Rules",
};
const SOURCES: Entity["source"][] = ["canon", "ruling", "invention", "unverified"];
const SOURCE_LABEL: Record<Entity["source"], string> = { canon: "Canon", ruling: "Ruling", invention: "Invention", unverified: "Unverified" };
const SOURCE_TEXT: Record<Entity["source"], string> = { canon: "text-accent-ink", ruling: "text-accent-ink", invention: "text-secret", unverified: "text-warn font-semibold" };

export function SourcePill({ source, prefix }: { source: Entity["source"]; prefix?: boolean }) {
  const style: Record<Entity["source"], string> = {
    canon: "bg-accent-soft text-accent-ink",
    ruling: "bg-accent-soft text-accent-ink",
    invention: "bg-secret-soft text-secret",
    unverified: "border border-dashed border-warn-dash bg-warn-tint text-warn",
  };
  return <span className={`pill py-[3px] ${style[source]}`}>{prefix ? `Source: ${source}` : SOURCE_LABEL[source]}</span>;
}

export async function WikiBrowser({ scope, query, source, type, view }: { scope: Scope; query?: string; source?: string; type?: string; view?: string }) {
  const layout: Layout = view === "list" || view === "tree" ? view : "cards";
  const list = layout === "list";
  const src = SOURCES.includes(source as Entity["source"]) ? (source as Entity["source"]) : undefined;
  const all = (await wikiView(scope, query)).flatMap((g) => g.entities);
  const typed = all.filter((r) => !type || r.entity.type === type);
  const shown = typed.filter((r) => !src || r.entity.source === src);
  const base = basePath(scope);
  const wiki = scope.campaign ? `${base}/wiki` : base;
  const jumpIndex = (await wikiView(scope)).flatMap((g) => g.entities.map(({ entity: e }) => ({ slug: e.slug, name: e.name, aliases: e.aliases, type: e.type })));
  const href = (p: { type?: string | undefined; source?: string | undefined; layout?: Layout }) => {
    const q = new URLSearchParams();
    const l = p.layout ?? layout;
    if (l !== "cards") q.set("view", l);
    if (query) q.set("q", query);
    if (p.type) q.set("type", p.type);
    if (p.source) q.set("source", p.source);
    const s = q.toString();
    return `${wiki}${s ? `?${s}` : ""}`;
  };

  const pending = new Map<string, { proposed: number; conflict: boolean }>();
  for (const i of (await reviewQueue(scope)).items) {
    for (const e of i.entities) {
      const p = pending.get(e.id) ?? { proposed: 0, conflict: false };
      p.proposed++;
      if (i.update.conflictsWith) p.conflict = true;
      pending.set(e.id, p);
    }
  }
  const types = (Object.keys(TYPE_LABEL) as Entity["type"][]).map((t) => [t, all.filter((r) => r.entity.type === t).length] as const).filter(([, n]) => n > 0);
  const pc = scope.pc?.id;
  const npcs = scope.campaign ? all.filter((r) => r.entity.type === "character" && r.entity.id !== pc) : [];
  const characters = npcs.length;
  const unlabeled = npcs.filter((r) => !r.toPc).length;
  const sorted = [...shown].sort((a, b) => a.entity.name.localeCompare(b.entity.name));
  // Nothing found: offer the visible pages whose name, alias or any word of them is a near miss ("wrenn", "herron").
  const suggestions = query?.trim() && shown.length === 0 ? nearMisses(query, (await wikiView(scope)).flatMap((g) => g.entities.map((r) => r.entity))) : [];
  // When most pages are drafts, a Draft pill on every card says nothing: sum them up in one line instead.
  const draftCount = all.filter((r) => r.entity.status === "proposed").length;
  const draftPills = draftCount * 2 <= all.length;
  const reviewHref = scope.campaign ? `${base}/review?filter=pages` : `${base}/review`;
  const groups = (Object.keys(TYPE_LABEL) as Entity["type"][]).map((t) => [t, sorted.filter((r) => r.entity.type === t)] as const).filter(([, rows]) => rows.length > 0);

  // UX review #25: an empty world gets a next step instead of a search box and zero-count filters.
  if (all.length === 0 && !query) {
    const prompt = `Let's build ${scope.world.name} together`;
    return (
      <div className="card flex flex-col gap-3">
        <h2 className="card-title">No pages yet</h2>
        <p className="text-muted">Write the first page yourself, or ask Claude in the chat to interview you and draft the world.</p>
        <div className="flex flex-wrap items-center gap-2">
          <Link href={`${base}/new`} className="btn-primary">
            New page
          </Link>
          <span className="text-faint">or ask Claude:</span>
          <code className="rounded-md bg-sunken px-2 py-1 text-[13px]">{prompt}</code>
          <CopyButton text={prompt} label="Copy" />
        </div>
      </div>
    );
  }

  return (
    <>
      <form role="search" action={wiki} className="flex h-11 items-center gap-2 rounded-lg border border-line-strong bg-surface px-3 focus-within:border-accent focus-within:ring-1 focus-within:ring-accent">
        <SearchGlyph />
        <QuickJumpInput index={jumpIndex} base={base} {...(query && { defaultValue: query })} />
        {type && <input type="hidden" name="type" value={type} />}
        {src && <input type="hidden" name="source" value={src} />}
        {layout !== "cards" && <input type="hidden" name="view" value={layout} />}
        {query && (
          <Link href={href({ type, source: src })} className="link text-[13px]">
            Clear
          </Link>
        )}
      </form>

      <div className="flex flex-wrap items-center justify-between gap-4">
        <div role="tablist" aria-label="Type" className="flex max-w-full gap-1 overflow-x-auto border-b border-line whitespace-nowrap">
          <Tab href={href({ source: src })} on={!type}>
            All
          </Tab>
          {types.map(([t, n]) => (
            <Tab key={t} href={href({ type: t, source: src })} on={type === t}>
              {TYPE_PLURAL[t]} {n}
            </Tab>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <div role="group" aria-label="Source" className="flex flex-wrap gap-1.5 text-[13px]">
            {SOURCES.map((s) => {
              const n = typed.filter((r) => r.entity.source === s).length;
              const on = src === s;
              const cls = on
                ? "bg-ink text-canvas font-semibold border-ink"
                : s === "unverified"
                  ? "border-dashed border-warn-dash bg-warn-tint text-warn font-semibold"
                  : "border-line-strong bg-surface text-ink";
              return (
                <Link key={s} href={href({ type, source: on ? undefined : s })} aria-pressed={on} className={`inline-flex h-8 items-center rounded-full border px-2.5 ${cls}`}>
                  {SOURCE_LABEL[s]} {n}
                </Link>
              );
            })}
          </div>
          <div role="group" aria-label="Layout" className="flex items-center gap-0.5 rounded-lg bg-sunken p-0.5 text-[13px]">
            {LAYOUTS.map(([l, label]) => (
              <Link
                key={l}
                href={href({ type, source: src, layout: l })}
                aria-pressed={layout === l}
                className={`flex h-7 items-center rounded-md px-2.5 ${layout === l ? "bg-surface font-semibold text-ink shadow-sm" : "text-muted hover:text-ink"}`}
              >
                {label}
              </Link>
            ))}
          </div>
        </div>
      </div>

      {!scope.spoilers && query && <p className="-mt-2 text-xs text-faint">Player view: search covers only what the PC knows.</p>}
      {unlabeled > 0 && (!type || type === "character") && (
        <p className="-mt-2 text-[13px] text-faint">
          {unlabeled} of {characters} characters have no “To the PC” label yet. The GM fills them in when the next chat opens the campaign.
        </p>
      )}

      {!draftPills && shown.length > 0 && (
        <p className="-mt-2 text-[13px] text-muted">
          {draftCount} of {all.length} pages are drafts waiting for approval.{" "}
          <Link href={reviewHref} className="link font-semibold">
            Review
          </Link>
        </p>
      )}

      {shown.length === 0 ? (
        <div className="py-6 text-muted">
          <p>{query || src || type ? `Nothing matches${query ? ` “${query}”` : ""}.` : "No pages yet. The GM creates them during worldbuilding, or import a world from the home page."}</p>
          {!query && !src && !type && (
            <p className="mt-3">
              <Link href={`${base}/new`} className="btn-primary">
                Write the first page
              </Link>
            </p>
          )}
          {suggestions.length > 0 && (
            <p className="mt-2">
              Did you mean{" "}
              {suggestions.map((e, i) => (
                <span key={e.id}>
                  {i > 0 && (i === suggestions.length - 1 ? " or " : ", ")}
                  <Link href={`${base}/e/${e.slug}`} className="link font-semibold">
                    {e.name}
                  </Link>
                  {e.aliases.length > 0 && <span className="text-faint"> ({e.aliases.slice(0, 2).join(", ")})</span>}
                </span>
              ))}
              ?
            </p>
          )}
        </div>
      ) : layout === "tree" ? (
        <PageTree rows={sorted} base={base} pc={pc} />
      ) : (
        <>
          {groups.length > 1 && (
            <div className="-mb-2 flex flex-wrap gap-2">
              <FoldControls />
            </div>
          )}
          {groups.map(([t, rows]) => {
            const pages = list ? (
              <ul className="divide-y divide-line-soft overflow-hidden rounded-xl border border-line bg-surface">
                {rows.map((r) => (
                  <li key={r.entity.id}>
                    <Row r={r} href={`${base}/e/${r.entity.slug}`} pending={pending.get(r.entity.id)} pc={pc} drafts={draftPills} />
                  </li>
                ))}
              </ul>
            ) : (
              <div className="grid grid-cols-[repeat(auto-fill,minmax(260px,1fr))] gap-2.5 sm:gap-3.5">
                {rows.map((r) => (
                  <WikiCard key={r.entity.id} r={r} href={`${base}/e/${r.entity.slug}`} pending={pending.get(r.entity.id)} pc={pc} grouped={groups.length > 1} drafts={draftPills} />
                ))}
              </div>
            );
            if (groups.length === 1) return <section key={t}>{pages}</section>;
            return (
              <section key={t} aria-labelledby={`g-${t}`}>
                {/* The search is part of the key, so a type folded while browsing opens again when a search finds pages in it. */}
                <Fold
                  key={query ?? ""}
                  foldKey={`wiki:${base}:${t}:${query ?? ""}`}
                  defaultOpen
                  summaryClassName="border-b border-line pb-1.5"
                  heading={
                    <h2 id={`g-${t}`} className="flex items-baseline gap-2 font-serif text-[24px] font-semibold">
                      {TYPE_PLURAL[t]} <span className="font-sans text-[13px] font-normal text-faint">{rows.length}</span>
                    </h2>
                  }
                >
                  <div className="mt-3 flex flex-col gap-3">
                    {pages}
                    <Link href={`${base}/new?type=${t}`} className="link w-fit text-[13px]" aria-label={`New ${TYPE_LABEL[t].toLowerCase()} page`}>
                      + New {TYPE_LABEL[t].toLowerCase()}
                    </Link>
                  </div>
                </Fold>
              </section>
            );
          })}
        </>
      )}
    </>
  );
}

/** Up to three pages within a typo or two of the query, by whole name or alias, or by any word in them. */
function nearMisses(query: string, pages: Entity[]): Entity[] {
  const q = slugify(query);
  if (q.length < 3) return [];
  const allowed = q.length <= 4 ? 1 : 2;
  return pages
    .map((e) => {
      const keys = [slugify(e.name), ...e.aliases.map(slugify)];
      const words = keys.flatMap((k) => k.split("-")).filter((w) => w.length >= 3);
      return { e, d: Math.min(...keys.map((k) => levenshtein(q, k)), ...words.map((w) => levenshtein(q, w))) };
    })
    .filter((x) => x.d <= allowed)
    .sort((a, b) => a.d - b.d || a.e.name.localeCompare(b.e.name))
    .slice(0, 3)
    .map((x) => x.e);
}

type Layout = "cards" | "list" | "tree";
const LAYOUTS: [Layout, string][] = [
  ["cards", "Cards"],
  ["list", "List"],
  ["tree", "Tree"],
];

/**
 * Nested pages (SPEC "Nested pages"): every shown page under its parent, so a city lists its districts and
 * taverns. A page whose parent isn't shown (filtered out, or none) starts at the top level.
 */
function PageTree({ rows, base, pc }: { rows: WikiRow[]; base: string; pc: string | undefined }) {
  const ids = new Set(rows.map((r) => r.entity.id));
  const kids = new Map<string | null, WikiRow[]>();
  for (const r of rows) {
    const key = r.entity.parentId && ids.has(r.entity.parentId) ? r.entity.parentId : null;
    kids.set(key, [...(kids.get(key) ?? []), r]);
  }
  const branch = (parent: string | null, depth: number, seen: Set<string>): React.ReactNode => {
    const list = (kids.get(parent) ?? []).filter((r) => !seen.has(r.entity.id));
    if (!list.length) return null;
    return (
      <ul className={depth ? "ml-4 border-l border-line-soft pl-3" : "flex flex-col"} aria-label={depth ? undefined : "Page tree"}>
        {list.map((r) => {
          const n = (kids.get(r.entity.id) ?? []).length;
          return (
            <li key={r.entity.id} className="py-0.5">
              <Link href={`${base}/e/${r.entity.slug}`} className="group flex flex-wrap items-baseline gap-x-2 rounded-md px-2 py-1 hover:bg-subtle">
                <b className="font-serif text-[16px] font-semibold text-ink group-hover:text-accent-ink">{r.entity.name}</b>
                <span className="text-xs text-faint">
                  {TYPE_LABEL[r.entity.type]}
                  {n > 0 && ` · ${n} inside`}
                  {r.entity.id === pc && " · player character"}
                </span>
                {r.line && <span className="w-full truncate text-[13px] text-muted sm:w-auto sm:flex-1">{r.line}</span>}
              </Link>
              {branch(r.entity.id, depth + 1, new Set([...seen, r.entity.id]))}
            </li>
          );
        })}
      </ul>
    );
  };
  return <div className="rounded-xl border border-line bg-surface px-2 py-2">{branch(null, 0, new Set())}</div>;
}

type WikiRow = { entity: Entity; line: string; toPc: string | null; match?: { alias: string } | { section: string; snippet: string } | null };

/** Why a search hit matched, when its name doesn't show it (UX review #11). */
function Why({ m }: { m: WikiRow["match"] }) {
  if (!m) return null;
  return "alias" in m ? (
    <span className="text-xs text-faint">matched alias: {m.alias}</span>
  ) : (
    <span className="line-clamp-2 text-xs text-faint">
      in {m.section}: {m.snippet}
    </span>
  );
}
type Pending = { proposed: number; conflict: boolean } | undefined;

/** The one flag a card shows: a conflict first, then pending updates, then Draft (unless drafts are summed up above the grid). */
function Flag({ e, p, drafts }: { e: Entity; p: Pending; drafts: boolean }) {
  if (p?.conflict) return <span className="rounded-full bg-danger-soft px-2 text-xs font-bold text-danger">Conflict</span>;
  if (p) return <span className="rounded-full bg-pending px-2 text-xs font-bold text-[#1c1e21]">{p.proposed} proposed</span>;
  if (e.status === "proposed" && drafts) return <span className="rounded-full bg-pending px-2 text-xs font-bold text-[#1c1e21]">Draft</span>;
  return null;
}

function SourceLine({ e, pc }: { e: Entity; pc: string | undefined }) {
  return (
    <span className={`text-xs ${SOURCE_TEXT[e.source]}`}>
      {SOURCE_LABEL[e.source]}
      {e.source === "unverified" && " · confirm or correct"}
      {e.id === pc && " · player character"}
      {e.campaignId && " · this campaign"}
    </span>
  );
}

function ToPc({ label }: { label: string }) {
  return (
    <span className="caps self-start normal-case tracking-[0.04em] text-[12.5px]" title="Who they are to the player character">
      {label}
    </span>
  );
}

/** The plate at the top of a wiki card (at its left on a phone, to keep the card short): the page's image, or its initial on a tinted ground. */
function Plate({ e }: { e: Entity }) {
  if (e.image)
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={imageUrl(e.image)} alt="" className="w-20 shrink-0 object-cover sm:h-28 sm:w-full" loading="lazy" />;
  return (
    <span aria-hidden className="flex w-14 shrink-0 items-center justify-center bg-accent-tint font-serif text-[24px] sm:h-20 sm:w-full sm:text-[34px] font-semibold text-accent-ink/70">
      {e.name.replace(/^(the|a|an)\s+/i, "").charAt(0).toUpperCase()}
    </span>
  );
}

function WikiCard({ r, href, pending, pc, grouped, drafts }: { r: WikiRow; href: string; pending: Pending; pc: string | undefined; grouped: boolean; drafts: boolean }) {
  const { entity: e, line, toPc } = r;
  const unverified = e.source === "unverified";
  const flagged = (drafts && e.status === "proposed") || !!pending;
  return (
    <Link
      href={href}
      className={`flex overflow-hidden rounded-md border text-ink sm:flex-col hover:border-accent ${unverified ? "border-dashed border-warn-dash bg-warn-tint" : "border-line bg-surface"}`}
    >
      <Plate e={e} />
      <span className="flex min-w-0 flex-1 flex-col gap-1 border-l border-line-soft px-3.5 py-2.5 sm:gap-1.5 sm:border-t sm:border-l-0 sm:px-[18px] sm:pt-3 sm:pb-4">
        {(!grouped || flagged) && (
          <span className="flex justify-between gap-2 text-xs">
            <span className="caps text-[11px]">{grouped ? "" : TYPE_LABEL[e.type]}</span>
            <Flag e={e} p={pending} drafts={drafts} />
          </span>
        )}
        <b className="font-serif text-[18px] leading-snug sm:text-[21px] font-semibold">{e.name}</b>
        {toPc && <ToPc label={toPc} />}
        {line && <span className="line-clamp-2 text-muted">{line}</span>}
        <Why m={r.match} />
        <span className="mt-auto pt-0.5">
          <SourceLine e={e} pc={pc} />
        </span>
      </span>
    </Link>
  );
}

function Row({ r, href, pending, pc, drafts }: { r: WikiRow; href: string; pending: Pending; pc: string | undefined; drafts: boolean }) {
  const { entity: e, line, toPc } = r;
  return (
    <Link
      href={href}
      className={`grid gap-x-4 gap-y-0.5 px-4 py-2.5 hover:bg-subtle sm:grid-cols-[minmax(180px,240px)_1fr_auto] sm:items-baseline ${e.source === "unverified" ? "bg-warn-tint" : ""}`}
    >
      <span className="flex flex-wrap items-baseline gap-2">
        <b className="font-serif text-[16px] font-semibold text-ink">{e.name}</b>
        {toPc && <span className="text-[12px] text-accent-ink">{toPc}</span>}
      </span>
      <span className="flex min-w-0 flex-col">
        <span className="truncate text-muted">{line}</span>
        <Why m={r.match} />
      </span>
      <span className="flex items-center gap-2 sm:justify-end">
        <Flag e={e} p={pending} drafts={drafts} />
        <SourceLine e={e} pc={pc} />
      </span>
    </Link>
  );
}

function Tab({ href, on, children }: { href: string; on: boolean; children: React.ReactNode }) {
  return (
    <Link
      href={href}
      role="tab"
      aria-selected={on}
      className={`-mb-px flex h-10 items-center px-3 ${on ? "border-b-2 border-accent font-semibold text-ink" : "text-muted hover:text-ink"}`}
    >
      {children}
    </Link>
  );
}

/** Header for a wiki screen: title, page count, and the world's export. */
export async function WikiHeader({ scope, title }: { scope: Scope; title: string }) {
  const n = (await wikiView(scope)).reduce((sum, g) => sum + g.entities.length, 0);
  const w = scope.world;
  return (
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div className="flex flex-col gap-1.5">
        <span className="caps">
          {scope.campaign ? `${w.name} · ${scope.campaign.name}` : "World wiki"} · {n} page{n === 1 ? "" : "s"}
        </span>
        <h1 className="page-title">{title}</h1>
        <p className="font-serif text-lg text-body italic">{scope.campaign ? "World canon plus this campaign's changes" : w.pitch || "World canon"}</p>
        {!scope.campaign && (
          <details className="mt-1 text-[13px] text-muted">
            <summary className="cursor-pointer">
              As of: <span className="text-ink">{w.asOfStoryTime ?? "not set"}</span> <span className="link">Change</span>
            </summary>
            <ActionForm action={setWorldAsOf} className="mt-2 flex flex-wrap gap-2">
              <input type="hidden" name="worldId" value={w.id} />
              <input type="hidden" name="path" value={`/w/${w.id}`} />
              <input name="asOf" defaultValue={w.asOfStoryTime ?? ""} className="input max-w-md" placeholder="When the story starts" aria-label="As-of moment" />
              <button className="btn btn-sm">Save as-of moment</button>
            </ActionForm>
            <p className="mt-1">New campaigns start at this moment.</p>
          </details>
        )}
      </div>
      <div className="flex gap-2">
        <a href={scope.campaign ? `/c/${scope.campaign.id}/export` : `/w/${scope.world.id}/export`} className="btn hidden sm:inline-flex">
          {scope.campaign ? "Export campaign" : "Export as Markdown"}
        </a>
        <Link href={`${basePath(scope)}/new`} className="btn-primary">
          New page
        </Link>
      </div>
    </div>
  );
}
