import Link from "next/link";
import type { ReactNode } from "react";
import { findToPcSection, findVoiceSection, toPcLabel, type Entity, type Provenance, type Scope, type Version } from "@continuity/core";
import { redirect } from "next/navigation";
import { addSection, approvePage, setSectionLock, editAliases, editSection, editSummary, markCanon, rejectPage, restoreVersion } from "@/app/actions";
import { ago, sceneLabel } from "@/lib/format";
import { app, basePath, pageChanges, pageLinks } from "@/lib/server";
import { ActionForm, TapForm } from "./action-form";
import { LockIcon } from "./icons";
import { Markdown } from "./markdown";
import { ConfirmedForm, InlineEditor } from "./section-editor";
import { EmptySlots, type Slot } from "./empty-slots";
import { ByChapter, chapterGroups, chapterLabel } from "./by-chapter";
import { Fold } from "./fold";
import { ApproveButton, BringBackButton, Knows, RejectButton, UndoButton, Severity, StatusPill, TagChips, chapterTag, correctProps, editProps, extraTags } from "./update-card";
import { PcSheetBody, text } from "./pc-sheet";
import { QuickFacts } from "./quick-facts";
import { ImageCard } from "./image-card";
import { PageIdentity } from "./page-identity";
import { PagePlace } from "./page-place";
import { UpdateItem } from "./update-item";
import { VisibilityButton } from "./visibility-button";
import { SourcePill, TYPE_LABEL, TYPE_PLURAL } from "./wiki-browser";
import { WordDiff } from "./word-diff";

function stateText(v: unknown): string {
  if (!v || typeof v !== "object") return "";
  const o = v as Record<string, unknown>;
  const md = typeof o.bodyMd === "string" ? o.bodyMd : typeof o.summary === "string" ? o.summary : "";
  return md
    .replace(/^#+\s*/gm, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * UX review #3: who last wrote a section, in which scene, and when, linked to that row in History. A GM edit
 * from play that waits in the review queue's Page changes shows a dot and the accent color until it's kept.
 */
function ProvenanceLine({ p, locked, unreviewed, history }: { p: Provenance | null; locked?: boolean; unreviewed?: boolean; history: string }) {
  if (!p && !locked) return null;
  const who = p?.author === "user" ? "You" : "GM";
  return (
    <span className={`flex items-center gap-1.5 text-xs ${unreviewed ? "font-semibold text-accent-ink" : "text-muted"}`}>
      {unreviewed && <span aria-hidden className="h-2 w-2 shrink-0 rounded-full bg-accent" />}
      {p && (
        <a href={`${history}#v-${p.versionId}`} className="hover:underline" title={unreviewed ? "The GM changed this during play. It waits in the review queue under Page changes." : "Open this change in History"}>
          {unreviewed && <span className="sr-only">Not reviewed yet: </span>}
          {who}
          {sceneLabel(p.scene) && <> · {sceneLabel(p.scene)}</>} · <time dateTime={p.at}>{ago(p.at)}</time>
        </a>
      )}
      {locked && (
        <span className="flex items-center gap-1" title="You edited this section, so GM writes to it are refused.">
          {p && <span aria-hidden>·</span>}
          <LockIcon className="h-[13px] w-[13px]" />
          locked
        </span>
      )}
    </span>
  );
}

/** Lock or unlock a section against GM writes. Saves at once; the change is in History and can be toggled back. */
function LockToggle({ hidden, locked, heading }: { hidden: Record<string, string>; locked: boolean; heading: string }) {
  return (
    <TapForm action={setSectionLock}>
      {Object.entries(hidden).map(([k, v]) => (
        <input key={k} type="hidden" name={k} value={v} />
      ))}
      <input type="hidden" name="locked" value={locked ? "false" : "true"} />
      <button
        className="btn-ghost whitespace-nowrap text-muted"
        aria-label={`${locked ? "Unlock" : "Lock"} ${heading}`}
        title={locked ? "Let the GM edit this section again" : "Stop the GM from editing this section"}
      >
        {locked ? "Unlock" : "Lock"}
      </button>
    </TapForm>
  );
}

/** "edited the Wants section", "created the page", "restored an earlier version of the Wants section". */
function historyLine(v: Version & { label: string }) {
  if (v.objectType === "update") {
    const what = v.label.toLowerCase();
    if (v.reason === "approved") return `approved ${what}`;
    if (v.reason === "rejected") return `rejected ${what}`;
    if (v.reason === "undone by the user") return `undid ${what}`;
    if (v.reason === "brought back by the user" || v.reason?.endsWith("stands again")) return `brought back ${what}`;
    if (v.reason?.startsWith("superseded by")) return `replaced ${what}`;
    return `edited ${what}`;
  }
  const what = v.label === "Page" ? "the page" : `the ${v.label.replace(/^Section "(.*)"$/, "$1")} section`;
  if (v.reason?.startsWith("restored version")) return `restored an earlier version of ${what}`;
  if (v.reason === "section unlocked") return `unlocked ${what}`;
  if (v.reason === "section locked") return `locked ${what}`;
  if (v.before === null) return `created ${what}`;
  if (v.objectType === "entity") {
    const [a, b] = [v.before, v.after] as Record<string, unknown>[];
    const did = [];
    if (a && b && "name" in a && "name" in b && a.name !== b.name) did.push(`renamed the page from ${a.name} to ${b.name}`);
    if (a && b && "type" in a && "type" in b && a.type !== b.type) did.push(`changed the page from ${TYPE_LABEL[a.type as Entity["type"]]} to ${TYPE_LABEL[b.type as Entity["type"]]}`);
    if (did.length) return did.join(" and ");
  }
  return `edited ${what}`;
}

const TITLE = "section-title";

/** Appearances shows this many scenes; the older ones fold by chapter. */
const RECENT_SCENES = 5;

/** A block of facts drawn from play (updates, scenes, the PC sheet), set apart from the written prose. */
function FromPlay({ children }: { children: ReactNode }) {
  return (
    <div className="mt-3 flex flex-col gap-2 rounded-[10px] bg-canvas px-4 py-3 text-[15px]">
      <div className="text-xs font-semibold tracking-[0.6px] text-muted uppercase">From play</div>
      {children}
    </div>
  );
}

export async function EntityView({ scope, slug, tab: tabParam }: { scope: Scope; slug: string; tab?: string }) {
  const view = await (await app()).views.entity(scope, slug);
  if (!view) {
    // UX review #26: an alias URL goes to its page; anything else gets a not-found screen inside the app.
    const found = await (await app()).views.lookup(scope, decodeURIComponent(slug));
    if ("slug" in found && found.slug !== slug) redirect(`${basePath(scope)}/e/${found.slug}${tabParam ? `?tab=${tabParam}` : ""}`);
    return <PageNotFound scope={scope} slug={decodeURIComponent(slug)} suggestions={"suggestions" in found ? found.suggestions : []} />;
  }
  const { page } = view;
  const unreviewed = (await pageChanges(scope)).filter((c) => c.entity.id === page.id);
  // Pages this screen may show, for links from names in the text (UX review #14).
  const links = await pageLinks(scope);
  // Gap list Phase 1: other pages that name this one in text the view may show.
  const mentioned = await (await app()).views.mentionedIn(scope, page);
  const unreviewedSections = new Set(unreviewed.map((c) => c.sectionId));
  const base = basePath(scope);
  const wiki = scope.campaign ? `${base}/wiki` : base;
  const path = `${base}/e/${page.slug}`;
  const campaignId = scope.campaign?.id ?? "";
  const hidden = { entityId: page.id, campaignId, path };
  const { profile } = view;
  const outlineKeys = new Set(profile.outline.map((o) => o.key));
  // Sections an outline slot already shows (a slot can hold an older key, such as "to-pc" in the To the PC slot).
  const inOutline = (x: { id: string; key: string }) => outlineKeys.has(x.key) || profile.outline.some((o) => o.sectionId === x.id);
  // Who this character is to the PC, from the campaign's "To the PC" section (already filtered by the view).
  const toPcSection = scope.campaign && page.type === "character" ? findToPcSection(page.sections) : undefined;
  const toPc = toPcSection ? toPcLabel(toPcSection.bodyMd) : null;
  // Direction D: a character's voice card shows as a pull quote at the top of the page.
  const voiceSection = page.type === "character" ? findVoiceSection(page.sections) : undefined;
  const firstName = page.name.split(" ")[0] ?? page.name;
  const pcFirst = scope.pc?.name.split(/[ ,]/)[0];

  /** What play recorded for an outline slot, shown under its prose. */
  const recorded = (key: string): ReactNode => {
    if (key === "relationships" && (profile.relationships.length || profile.appearsWith.length)) {
      return (
        <FromPlay>
          {profile.relationships.length > 0 && (
            <ul className="flex flex-col gap-1.5">
              {profile.relationships.map((r) => (
                <li key={`${r.update.id}-${r.other.id}`}>
                  <Link href={`${base}/e/${r.other.slug}`} className="link font-semibold">
                    {r.other.name}
                  </Link>
                  : {r.update.bodyMd} {r.update.status === "proposed" && <StatusPill status="proposed" />}
                </li>
              ))}
            </ul>
          )}
          {profile.appearsWith.length > 0 && (
            <p className="text-muted">
              Often in scenes with:{" "}
              {profile.appearsWith.slice(0, 8).map((w, i) => (
                <span key={w.other.id}>
                  {i > 0 && ", "}
                  <Link href={`${base}/e/${w.other.slug}`} className="link">
                    {w.other.name}
                  </Link>{" "}
                  ({w.scenes} scene{w.scenes === 1 ? "" : "s"})
                </span>
              ))}
            </p>
          )}
        </FromPlay>
      );
    }
    const carried = Array.isArray(profile.pcSheet?.data.inventory) ? (profile.pcSheet!.data.inventory as unknown[]) : [];
    if (key === "inventory" && (carried.length || profile.items.length)) {
      return (
        <FromPlay>
          {carried.length > 0 && (
            <ul className="list-disc pl-5">
              {carried.map((x, i) => (
                <li key={i}>{text(x)}</li>
              ))}
            </ul>
          )}
          {profile.items.length > 0 && (
            <ul className="flex flex-col gap-1">
              {profile.items.map((u) => (
                <li key={u.id}>
                  {u.bodyMd}{" "}
                  <span className="text-xs text-faint">
                    #{u.seq}
                    {u.chapter !== null && <> · {chapterTag(u.chapter)}</>}
                  </span>{" "}
                  {u.status === "proposed" && <StatusPill status="proposed" />}
                </li>
              ))}
            </ul>
          )}
        </FromPlay>
      );
    }
    return null;
  };

  // UX review #17: a proposed update that clashes with a locked section shows on that section.
  const proposalsFor = (sectionId: string) =>
    view.updates.filter((v) => v.update.status === "proposed" && v.update.conflictsWith?.type === "section" && v.update.conflictsWith.id === sectionId);

  const sectionCard = (s: (typeof page.sections)[number], extra: ReactNode, compact = false) => {
    const secret = s.visibility === "secret";
    const quote = !compact && !secret && s === voiceSection;
    return (
      <InlineEditor
        key={s.id}
        action={editSection}
        body={s.bodyMd}
        hidden={{ ...hidden, key: s.key, campaignId: s.campaignId ?? "" }}
        label={`section ${s.heading}`}
        context={`${page.name} · ${s.heading}`}
        labelledBy={`s-${s.id}`}
        className={
          secret
            ? "rounded-md border border-dashed border-secret-line bg-secret-tint px-6 py-5"
            : compact
              ? "card-sm"
              : quote
                ? "border-l-[3px] border-accent-ink py-1 pl-5"
                : "border-b border-line-soft pb-6"
        }
        title={
          <h2 id={`s-${s.id}`} className={compact ? "text-[15px] font-semibold" : quote ? "caps" : TITLE}>
            {quote ? `How ${firstName} speaks` : s.heading}
          </h2>
        }
        meta={
          <>
            <ProvenanceLine p={s.latest} locked={s.lockedByUser} unreviewed={unreviewedSections.has(s.id)} history={`${path}?tab=history`} />
            {s.campaignId && <span className="pill bg-sunken text-body">This campaign</span>}
            {secret && (
              <span className="flex items-center gap-1 text-xs font-semibold text-secret">
                <LockIcon className="h-[13px] w-[13px]" />
                {s.knownByPc ? "Secret · the PC knows it" : "Secret section"}
              </span>
            )}
            <VisibilityButton hidden={{ entityId: page.id, key: s.key, campaignId: s.campaignId ?? "", path }} secret={secret} heading={s.heading} />
            <LockToggle hidden={{ entityId: page.id, key: s.key, campaignId: s.campaignId ?? "", path }} locked={s.lockedByUser} heading={s.heading} />
          </>
        }
      >
        {quote ? (
          <div className="text-[18px] text-ink italic">
            <Markdown links={links} self={page.slug}>{s.bodyMd}</Markdown>
          </div>
        ) : (
          <Markdown links={links} self={page.slug}>{s.bodyMd}</Markdown>
        )}
        {proposalsFor(s.id).map((v) => (
          <div key={v.update.id} className="mt-3 flex flex-col gap-2 rounded-[10px] border border-warn-line bg-warn-tint px-4 py-3">
            <div className="text-xs font-semibold tracking-[0.6px] text-warn uppercase">The GM proposes · #{v.update.seq}</div>
            <p className="font-serif text-[16px]">{v.update.bodyMd}</p>
            <div className="flex flex-wrap items-center gap-2">
              <RejectButton v={v} path={path} label="Keep yours" primary />
              <ApproveButton v={v} path={path} label="Accept" />
              <Link href={`${path}?tab=updates`} className="link text-[13px]">
                Edit
              </Link>
            </div>
          </div>
        ))}
        {extra}
      </InlineEditor>
    );
  };

  const menu: [string, string][] = [["Current state", "summary-h"]];
  if (profile.pcSheet) menu.push(["Character sheet", "sheet-h"]);
  const emptySlots: Slot[] = [];
  for (const o of profile.outline) {
    if (o.sectionId === "hidden") continue;
    const sec = o.sectionId ? page.sections.find((x) => x.id === o.sectionId) : undefined;
    if (sec && sec === toPcSection && toPc) continue; // shown as the pill under the name and a small card in the side column
    if (sec) menu.push([sec.heading, `s-${sec.id}`]);
    else if (recorded(o.key)) menu.push([o.heading, `slot-${o.key}`]);
    else emptySlots.push({ key: o.key, heading: o.heading, hidden: { ...hidden, heading: o.heading }, context: `${page.name} · ${o.heading}` });
  }
  for (const x of page.sections.filter((x) => !inOutline(x))) menu.push([x.heading, `s-${x.id}`]);
  const proposedCount = view.updates.filter((v) => v.update.status === "proposed").length;
  const tabs: [string, string, number?, boolean?][] = [["page", "Page"]];
  if (scope.campaign) {
    tabs.push(["updates", "Updates", proposedCount || view.updates.length, proposedCount > 0]);
    const first = page.name.split(" ")[0] ?? page.name;
    tabs.push(["knows", `What ${/^(the|a|an)$/i.test(first) ? page.name : first} knows`, profile.knows.length]);
  }
  tabs.push(["history", "History", view.history.length]);
  const tab = tabs.some(([k]) => k === tabParam) ? tabParam! : "page";

  const knowsNewest = [...profile.knows].sort((a, b) => b.seq - a.seq);
  const knowItem = (u: (typeof profile.knows)[number]) => (
    <li key={u.id} className="flex flex-wrap items-baseline gap-x-2 leading-snug">
      <span className="font-serif text-[15px]">{u.bodyMd}</span>
      <span className="text-xs text-faint">
        #{u.seq}
        {u.chapter !== null && <> · {chapterTag(u.chapter)}</>}
      </span>
      {u.status === "proposed" && <StatusPill status="proposed" />}
    </li>
  );

  const sceneItem = (sc: (typeof profile.scenes)[number]) => (
    <li key={sc.id}>
      <b>
        {chapterTag(sc.chapter)} · scene {sc.number}
      </b>
      {sc.place && sc.place.id !== page.id && (
        <>
          {" "}
          at{" "}
          <Link href={`${base}/e/${sc.place.slug}`} className="link">
            {sc.place.name}
          </Link>
        </>
      )}
      {sc.summaryMd && <p className="mt-0.5 line-clamp-3 font-serif text-sm text-muted">{sc.summaryMd}</p>}
    </li>
  );

  const updateItem = (v: (typeof view.updates)[number]) => {
    const u = v.update;
    const proposed = u.status === "proposed";
    const gone = u.status === "superseded" || u.status === "rejected" || u.status === "retconned";
    const others = v.entities.filter((e) => e.id !== page.id);
    return (
      <li
        key={u.id}
        id={`u-${u.seq}`}
        className={`scroll-mt-24 target:ring-2 target:ring-accent flex flex-col gap-2 rounded-[10px] sm:flex-row sm:items-start sm:gap-3 border px-3 py-2.5 ${proposed ? "border-warn-line bg-warn-tint" : "border-line"} ${gone ? "text-faint" : ""}`}
      >
        <details className="group min-w-0 flex-1">
          <summary className="flex cursor-pointer list-none flex-col gap-0.5 [&::-webkit-details-marker]:hidden">
            <span className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-faint">
              <b className="text-[13px] text-ink">#{u.seq}</b>
              <StatusPill status={u.status} />
              <Severity severity={u.severity} />
              <span aria-hidden>·</span>
              <span>{u.type.replace(/-/g, " ")}</span>
              {u.chapter !== null && (
                <>
                  <span aria-hidden>·</span>
                  <span>{chapterTag(u.chapter)}</span>
                </>
              )}
              <span className="ml-auto text-accent group-open:hidden" aria-hidden>
                More
              </span>
            </span>
            <span className={`line-clamp-1 group-open:line-clamp-none ${gone ? "line-through" : ""}`}>{u.bodyMd}</span>
          </summary>
          <div className="mt-2">
            <UpdateItem
              layout="stack"
              hideBody
              head={
                others.length > 0 ? (
                  <div className="flex flex-wrap gap-x-2.5 gap-y-0.5 text-[12.5px]">
                    <span className="text-faint">Also touches</span>
                    {others.map((e) => (
                      <Link key={e.id} href={`${base}/e/${e.slug}`} className="text-accent-ink underline decoration-accent/30 underline-offset-2 hover:text-accent">
                        {e.name}
                      </Link>
                    ))}
                  </div>
                ) : null
              }
              body={u.bodyMd}
              foot={
                <>
                  <Knows v={v} />
                  <TagChips tags={extraTags(v)} />
                </>
              }
              {...(proposed && { edit: editProps(v, path) })}
              {...(u.status === "confirmed" && { edit: correctProps(v, path, page.name), reject: <UndoButton v={v} path={path} /> })}
              {...((u.status === "retconned" || u.status === "rejected") && { approve: <BringBackButton v={v} path={path} /> })}
            />
          </div>
        </details>
        {proposed && (
          <div className="flex shrink-0 gap-1.5">
            <ApproveButton v={v} path={path} />
            <RejectButton v={v} path={path} />
          </div>
        )}
      </li>
    );
  };

  return (
    <div className="entity-d contents">
      <nav aria-label="Breadcrumb" className="text-[13px] text-faint">
        <Link href={wiki} className="link">
          Wiki
        </Link>{" "}
        /{" "}
        <Link href={`${wiki}?type=${page.type}`} className="link">
          {TYPE_PLURAL[page.type]}
        </Link>{" "}
        /{" "}
        {[...view.parents].reverse().map((p) => (
          <span key={p.id}>
            <Link href={`${base}/e/${p.slug}`} className="link">
              {p.name}
            </Link>{" "}
            /{" "}
          </span>
        ))}
        {page.name}
      </nav>

      <header className="flex flex-wrap items-end gap-4 border-b border-line pb-5">
        <div className="flex flex-[1_1_420px] flex-col gap-2">
          <div className="caps">
            {TYPE_LABEL[page.type]}
            {toPc && (
              <>
                {" · "}
                <a href={`#s-${toPcSection?.id}`} className="hover:underline" aria-label={`To the PC: ${toPc}`}>
                  To {pcFirst ?? "the PC"}: {toPc}
                </a>
              </>
            )}
          </div>
          <h1 className="font-display text-[36px] leading-[1.05] font-bold text-ink sm:text-[46px]">{page.name}</h1>
          {page.summary.trim() && (
            <p className="line-clamp-2 max-w-3xl font-display text-[18px] text-body italic sm:text-[19px]">{page.summary.replace(/[#*_`>\[\]]/g, "").split(/\n+/)[0]}</p>
          )}
          <div className="mt-1 flex flex-wrap items-center gap-2">
            <SourcePill source={page.source} prefix />
            {page.campaignId && <span className="pill bg-sunken py-[3px] text-body">This campaign only</span>}
            <details className="group w-full min-w-0 text-[13px] text-muted sm:w-auto">
              <summary className="flex cursor-pointer list-none gap-1 [&::-webkit-details-marker]:hidden">
                <span className="truncate group-open:whitespace-normal sm:whitespace-normal">{page.aliases.length ? <>Also called: {page.aliases.join(" · ")}</> : "No aliases"}</span>
                <span className="link ml-1 shrink-0">Edit</span>
              </summary>
              <ActionForm action={editAliases} className="mt-2 flex flex-wrap items-center gap-2">
                <input type="hidden" name="entityId" value={page.id} />
                <input type="hidden" name="path" value={path} />
                <input name="aliases" defaultValue={page.aliases.join(", ")} className="input max-w-md" placeholder="Comma-separated" aria-label="Aliases" />
                <button className="btn btn-sm">Save aliases</button>
              </ActionForm>
            </details>
            <PageIdentity page={page} hidden={hidden} />
          </div>
        </div>
        <div className="hidden gap-2 sm:flex">
          <a href="#add-section-heading" className="btn">
            Add section
          </a>
        </div>
      </header>

      {page.status === "proposed" && (
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 rounded-xl border-2 border-pending bg-surface px-4 py-2 sm:px-5 sm:py-3">
          <p className="font-semibold">
            Draft<span className="hidden sm:inline">: the GM wrote this page and it waits for your approval. Until then the GM sees it labeled proposed.</span>
          </p>
          <div className="flex gap-2">
            <ActionForm action={approvePage}>
              <input type="hidden" name="entityId" value={page.id} />
              <input type="hidden" name="path" value={path} />
              <button className="btn-primary btn-sm">
                Approve<span className="hidden sm:inline"> page</span>
              </button>
            </ActionForm>
            <ActionForm action={rejectPage}>
              <input type="hidden" name="entityId" value={page.id} />
              <input type="hidden" name="path" value={path} />
              <input type="hidden" name="back" value={wiki} />
              <button className="btn btn-sm">
                Reject<span className="hidden sm:inline"> page</span>
              </button>
            </ActionForm>
          </div>
        </div>
      )}

      {page.source === "unverified" && (
        <ActionForm action={markCanon} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-dashed border-warn-dash bg-warn-tint px-5 py-3">
          <input type="hidden" name="entityId" value={page.id} />
          <input type="hidden" name="path" value={path} />
          <p className="font-semibold text-warn">Unverified: drafted from an established setting and not yet checked. The GM sees it labeled as such.</p>
          <button className="btn btn-sm">Checked: mark as canon</button>
        </ActionForm>
      )}

      <nav aria-label="Page views" className="-mb-2 flex gap-1 overflow-x-auto border-b border-line whitespace-nowrap">
        {tabs.map(([key, label, n, hot]) => (
          <Link
            key={key}
            href={key === "page" ? path : `${path}?tab=${key}`}
            aria-current={tab === key ? "page" : undefined}
            className={`-mb-px flex h-10 shrink-0 items-center gap-1.5 px-3 ${tab === key ? "border-b-2 border-accent font-semibold text-ink" : "text-muted hover:text-ink"}`}
          >
            {label}
            {n !== undefined && n > 0 && <span className={`rounded-full px-1.5 text-xs ${hot ? "bg-pending font-bold text-[#1c1e21]" : "bg-sunken text-muted"}`}>{n}</span>}
          </Link>
        ))}
      </nav>

      {tab === "page" && (
        <>
          {/* On a phone this row also carries "+ Section", so it shows even for a short page (UX review #16). */}
          <nav
            aria-label="On this page"
            className={`-mt-2 flex items-center gap-x-1 overflow-x-auto border-y border-line-soft py-2 text-[13px] whitespace-nowrap sm:flex-wrap sm:whitespace-normal ${menu.length > 3 ? "" : "sm:hidden"}`}
          >
            <a href="#add-section-heading" className="shrink-0 rounded-md px-2 py-1 font-semibold text-accent-ink hover:bg-sunken sm:hidden">
              + Section
            </a>
            {menu.length > 3 && <span className="mr-1 shrink-0 text-faint">On this page</span>}
            {menu.length > 3 &&
              menu.map(([label, id]) => (
                <a key={id} href={`#${id}`} className="shrink-0 rounded-md px-2 py-1 text-muted hover:bg-sunken hover:text-ink">
                  {label}
                </a>
              ))}
          </nav>

          <div className="flex flex-wrap items-start gap-6">
            <article className="flex min-w-0 flex-[2_1_480px] flex-col gap-6">
              {voiceSection && sectionCard(voiceSection, null)}
              <InlineEditor
                action={editSummary}
                body={page.summary}
                hidden={hidden}
                label="summary"
                context={`${page.name} · Current state`}
                labelledBy="summary-h"
                className="rounded-md border border-line bg-surface px-6 py-5"
                title={
                  <h2 id="summary-h" className="caps">
                    Current state
                  </h2>
                }
                meta={
                  view.summaryLatest ? (
                    <ProvenanceLine p={view.summaryLatest} unreviewed={unreviewedSections.has(null)} history={`${path}?tab=history`} />
                  ) : (
                    <span className="text-xs text-faint">What the GM reads first</span>
                  )
                }
              >
                <Markdown links={links} self={page.slug}>{page.summary}</Markdown>
              </InlineEditor>

              {profile.pcSheet && (
                <section className="card flex flex-col gap-3" aria-labelledby="sheet-h">
                  <div className="flex items-center justify-between gap-3">
                    <h2 id="sheet-h" className={TITLE}>
                      Character sheet
                    </h2>
                    <span className="text-xs text-faint">Player character · kept by the GM</span>
                  </div>
                  <PcSheetBody data={profile.pcSheet.data as Record<string, unknown>} showName={false} showInventory={false} />
                </section>
              )}

              {profile.outline.map((o) => {
                if (o.sectionId === "hidden") return null;
                if (voiceSection && o.sectionId === voiceSection.id) return null; // shown first, as the pull quote
                const extra = recorded(o.key);
                const sec = o.sectionId ? page.sections.find((x) => x.id === o.sectionId) : undefined;
                if (sec && sec === toPcSection && toPc) return null;
                if (sec) return sectionCard(sec, extra);
                if (!extra) return null;
                return (
                  <InlineEditor
                    key={o.key}
                    action={addSection}
                    body=""
                    hidden={{ ...hidden, heading: o.heading }}
                    label={`section ${o.heading}`}
                    editText="Write"
                    context={`${page.name} · ${o.heading}`}
                    labelledBy={`slot-${o.key}`}
                    className="rounded-xl border border-dashed border-line-strong px-6 py-5"
                    title={
                      <h2 id={`slot-${o.key}`} className={`${TITLE} text-muted`}>
                        {o.heading}
                      </h2>
                    }
                    meta={<span className="text-xs text-faint">Not written yet</span>}
                  >
                    {extra}
                  </InlineEditor>
                );
              })}

              {page.sections.filter((x) => !inOutline(x)).map((x) => sectionCard(x, null))}

              {emptySlots.length > 0 && <EmptySlots action={addSection} slots={emptySlots} />}

              <details id="add-section" className="group rounded-xl border border-dashed border-line-strong px-6 py-4 open:border-solid open:border-line open:bg-surface">
                <summary className="cursor-pointer list-none text-[15px] font-semibold text-accent hover:text-accent-hover [&::-webkit-details-marker]:hidden">
                  <span className="group-open:text-ink">+ Add a section</span>
                </summary>
                <ConfirmedForm
                  action={addSection}
                  hidden={hidden}
                  submit="Add section"
                  trigger="Add section"
                  triggerClass="btn-primary btn-sm mt-3"
                  context={`${page.name} · new section`}
                  note="The new section is locked against GM edits, and the GM sees it at the start of the next session."
                >
                  <div className="mt-3 grid gap-2">
                    <input id="add-section-heading" name="heading" placeholder="Heading" className="input scroll-mt-24" aria-label="New section heading" required />
                    <textarea name="body" rows={4} placeholder="Markdown" className="input font-serif text-base" aria-label="New section body" />
                    <label className="flex items-center gap-2 text-[13px] text-muted">
                      <input type="checkbox" name="visibility" value="secret" className="accent-accent" /> Secret (hidden in player view)
                    </label>
                  </div>
                </ConfirmedForm>
              </details>
            </article>

            <aside className="flex min-w-0 flex-[1_1_300px] flex-col gap-4">
              <div className="infobox">
                <ImageCard image={page.image} target={{ entityId: page.id }} path={path} name={page.name} kind="image" />
                {toPcSection && toPc && sectionCard(toPcSection, null, true)}
                <QuickFacts scope={scope} entityId={page.id} path={path} facts={view.facts} pages={links} />
                {scope.campaign && profile.scenes.length > 0 && (
                  <section aria-labelledby="story-h" className="card-sm flex flex-col gap-2">
                    <h2 id="story-h">In this story</h2>
                    <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-[13px]">
                      <dt className="text-muted">Last seen</dt>
                      <dd>
                        {chapterTag(profile.scenes[0]!.chapter)} · scene {profile.scenes[0]!.number}
                      </dd>
                      <dt className="text-muted">Scenes</dt>
                      <dd>{profile.scenes.length}</dd>
                      {profile.threads.length > 0 && (
                        <>
                          <dt className="text-muted">Threads</dt>
                          <dd>{profile.threads.filter((t) => t.state === "open").length} open</dd>
                        </>
                      )}
                    </dl>
                  </section>
                )}
              </div>
              <PagePlace
                entityId={page.id}
                campaignId={campaignId}
                path={path}
                base={base}
                name={page.name}
                parent={view.parents[0] ?? null}
                children={view.children}
                pages={links.filter((l) => l.slug !== page.slug)}
              />
              {scope.campaign && (
                <section className="card-sm flex flex-col gap-2.5">
                  <h2 className="text-[15px] font-semibold">Appearances</h2>
                  {profile.scenes.length === 0 ? (
                    <p className="text-[13px] text-faint">Not in any logged scene yet.</p>
                  ) : (
                    <>
                      <ol className="flex flex-col gap-2.5 text-[13px]">{profile.scenes.slice(0, RECENT_SCENES).map(sceneItem)}</ol>
                      {chapterGroups(profile.scenes.slice(RECENT_SCENES), (sc) => sc.chapter).map(([ch, scenes]) => (
                        <Fold
                          key={ch}
                          foldKey={`appearances:${campaignId}:${page.id}:${ch}`}
                          defaultOpen={false}
                          className="border-t border-line-soft pt-2.5 text-[13px]"
                          heading={
                            <h3 className="font-semibold">
                              {chapterLabel(ch)}{" "}
                              <span className="font-normal text-faint">
                                · {scenes.length} {ch === profile.scenes[RECENT_SCENES - 1]!.chapter ? "earlier " : ""}scene{scenes.length === 1 ? "" : "s"}
                              </span>
                            </h3>
                          }
                        >
                          <ol className="mt-2.5 flex flex-col gap-2.5">{scenes.map(sceneItem)}</ol>
                        </Fold>
                      ))}
                    </>
                  )}
                </section>
              )}

              {profile.threads.length > 0 && (
                <section className="card-sm flex flex-col gap-2.5">
                  <h2 className="text-[15px] font-semibold">Threads</h2>
                  {profile.threads.map((t) => (
                    <div key={t.id} className={`border-l-[3px] pl-2.5 text-[13px] ${t.state === "open" ? "border-pending" : "border-line-strong text-faint"}`}>
                      <b>{t.title}</b>
                      <div className="text-faint">
                        {t.state === "open" ? "Open" : "Resolved"}
                        {t.openedChapter !== null && <> · opened {chapterTag(t.openedChapter)}</>}
                      </div>
                    </div>
                  ))}
                </section>
              )}
              <section aria-label="Mentioned in" className="card-sm flex flex-col gap-2">
                <h2 className="text-[15px] font-semibold">Mentioned in</h2>
                {mentioned.length === 0 ? (
                  <p className="text-[13px] text-faint">No other page names this one yet.</p>
                ) : (
                  <ul className="flex flex-col gap-1.5 text-[13px]">
                    {mentioned.map((m) => (
                      <li key={m.entity.id} className="flex flex-wrap items-baseline gap-x-1.5">
                        <Link href={`${base}/e/${m.entity.slug}`} className="link font-semibold">
                          {m.entity.name}
                        </Link>
                        <span className="text-faint">· {m.where}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </aside>
          </div>
        </>
      )}

      {tab === "updates" && scope.campaign && (
        <div className="max-w-3xl">
          <section className="card flex flex-col gap-3" aria-labelledby="updates-h">
            <h2 id="updates-h" className="sr-only">
              Updates to this page
            </h2>
            {view.updates.length === 0 && <p className="text-muted">None yet.</p>}
            <ByChapter
              foldKey={`updates:${campaignId}:${page.id}`}
              noun="update"
              listClassName="flex flex-col gap-2"
              rows={view.updates.map((v) => ({ chapter: v.update.chapter, waiting: v.update.status === "proposed", node: updateItem(v) }))}
            />
          </section>
        </div>
      )}

      {tab === "knows" && scope.campaign && (
        <div className="max-w-3xl">
          <section className="card flex flex-col gap-3" aria-labelledby="knows-h">
            <div className="flex items-center justify-between gap-3">
              <h2 id="knows-h" className="sr-only">
                What {page.name} knows
              </h2>
            </div>
            {profile.knows.length === 0 ? <p className="text-faint">Nothing recorded yet.</p> : (
              <ByChapter
                foldKey={`knows:${campaignId}:${page.id}`}
                noun="thing"
                listClassName="flex flex-col gap-3"
                rows={knowsNewest.map((u) => ({ chapter: u.chapter, waiting: u.status === "proposed", node: knowItem(u) }))}
              />
            )}
          </section>
        </div>
      )}

      {tab === "history" && (
        <div className="max-w-3xl">
          <section id="history" className="card flex flex-col gap-3" aria-labelledby="history-h">
            <h2 id="history-h" className="sr-only">
              History
            </h2>
            <ol className="flex flex-col gap-3 text-[13px]">
              {view.history.map((v) => {
                const changed = v.before !== null && v.after !== null;
                const restorable = changed && v.objectType !== "update"; // an update's own buttons are on the Updates tab
                const name = v.label === "Page" ? `${page.name} · page` : `${page.name} · ${v.label.replace(/^Section "(.*)"$/, "$1")}`;
                return (
                  <li key={v.id} id={`v-${v.id}`} className="scroll-mt-24 rounded-lg target:bg-accent-tint target:ring-4 target:ring-accent-tint">
                    <div>
                      <b>{v.author === "user" ? "You" : "GM"}</b> {historyLine(v)}{" "}
                      {v.editKind && (
                        <span className="pill bg-accent-soft px-2 py-px font-normal text-accent-ink">{v.editKind === "retcon" ? "Retcon" : "Change from now on"}</span>
                      )}
                    </div>
                    <div className="text-faint">
                      {sceneLabel(v.scene) && <>{sceneLabel(v.scene)} · </>}
                      <time dateTime={v.createdAt} title={new Date(v.createdAt).toLocaleString("en-US")}>
                        {ago(v.createdAt)}
                      </time>
                    </div>
                    {changed && stateText(v.before) !== stateText(v.after) ? (
                      <WordDiff before={stateText(v.before)} after={stateText(v.after)} className="mt-1 line-clamp-4 font-serif text-sm text-muted" />
                    ) : (
                      stateText(v.after) && <p className="mt-1 line-clamp-2 font-serif text-sm text-muted">{stateText(v.after)}</p>
                    )}
                    {restorable && (
                      <div className="mt-1 flex flex-wrap gap-x-1">
                        <ConfirmedForm
                          action={restoreVersion}
                          hidden={{ versionId: v.id, side: "before", path }}
                          submit="Undo change"
                          trigger="Undo this change"
                          context={name}
                          before={stateText(v.after)}
                          after={stateText(v.before)}
                          note="The undo is itself a new version, so you can redo it from here."
                          triggerClass="btn-ghost -ml-2"
                        />
                        <ConfirmedForm
                          action={restoreVersion}
                          hidden={{ versionId: v.id, side: "after", path }}
                          submit="Restore version"
                          trigger="Restore this version"
                          context={name}
                          after={stateText(v.after)}
                          note="The restore is itself a new version, so nothing is lost."
                          triggerClass="btn-ghost"
                        />
                      </div>
                    )}
                  </li>
                );
              })}
            </ol>
          </section>
        </div>
      )}
    </div>
  );
}

function PageNotFound({ scope, slug, suggestions }: { scope: Scope; slug: string; suggestions: { slug: string; name: string }[] }) {
  const base = basePath(scope);
  const wiki = scope.campaign ? `${base}/wiki` : base;
  return (
    <div className="flex flex-col gap-3">
      <h1 className="page-title">No page called “{slug}”</h1>
      <p className="text-muted">There&apos;s no page by that name or alias in {scope.campaign?.name ?? scope.world.name}.</p>
      {suggestions.length > 0 && (
        <p>
          Did you mean{" "}
          {suggestions.map((e, i) => (
            <span key={e.slug}>
              {i > 0 && (i === suggestions.length - 1 ? " or " : ", ")}
              <Link href={`${base}/e/${e.slug}`} className="link font-semibold">
                {e.name}
              </Link>
            </span>
          ))}
          ?
        </p>
      )}
      <p className="flex flex-wrap gap-2">
        <Link href={`${wiki}?q=${encodeURIComponent(slug.replace(/-/g, " "))}`} className="btn">
          Search for “{slug.replace(/-/g, " ")}”
        </Link>
        <Link href={`${base}/new`} className="btn">
          New page
        </Link>
      </p>
    </div>
  );
}
