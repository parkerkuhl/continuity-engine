"use client";
import { type ReactNode, useEffect, useState } from "react";

/** What the user opened or closed, by fold key. Kept while the app stays loaded, so Back finds the page as it was left. */
const remembered = new Map<string, boolean>();

/**
 * A chapter or scene that folds to its heading (Timeline, Story so far). `defaultOpen` counts on first sight only:
 * the browser keeps the state after that, so an auto-refresh never folds what someone is reading.
 */
export function Fold({
  id,
  foldKey,
  defaultOpen,
  className,
  summaryClassName = "",
  heading,
  children,
}: {
  id?: string;
  foldKey: string;
  defaultOpen: boolean;
  className?: string;
  summaryClassName?: string;
  heading: ReactNode;
  children: ReactNode;
}) {
  const [open] = useState(() => remembered.get(foldKey) ?? defaultOpen);
  const [initial] = useState(defaultOpen);
  return (
    <details
      id={id}
      open={open}
      data-fold={initial ? "open" : "closed"}
      className={className}
      onToggle={(e) => {
        if (e.target === e.currentTarget) remembered.set(foldKey, e.currentTarget.open);
      }}
    >
      <summary className={`flex cursor-pointer list-none flex-wrap items-baseline gap-x-3 gap-y-1 [&::-webkit-details-marker]:hidden ${summaryClassName}`}>
        {heading}
        <span aria-hidden className="no-print ml-auto text-[13px] text-accent">
          <span className="fold-show">Show</span>
          <span className="fold-hide">Hide</span>
        </span>
      </summary>
      {children}
    </details>
  );
}

const folds = () => [...document.querySelectorAll<HTMLDetailsElement>("details[data-fold]")];

/** Opens the fold a `#ch-3` or `#scene-...` link points to, and every fold around it. */
function reveal(hash: string): HTMLElement | null {
  const target = hash.length > 1 ? document.getElementById(decodeURIComponent(hash.slice(1))) : null;
  for (let d = target?.closest("details"); d; d = d.parentElement?.closest("details")) d.open = true;
  return target;
}

/** Expand all and Collapse all, plus what folding needs around it: links into a fold open it, and printing prints everything. */
export function FoldControls() {
  useEffect(() => {
    const jump = () => reveal(location.hash)?.scrollIntoView();
    // A click on a link to the hash already in the address bar fires no hashchange, so clicks open the fold too.
    const onClick = (e: MouseEvent) => {
      const a = (e.target as Element | null)?.closest?.('a[href^="#"]');
      if (a) reveal(a.getAttribute("href")!);
    };
    let closed: HTMLDetailsElement[] = [];
    const beforePrint = () => {
      closed = folds().filter((d) => !d.open);
      closed.forEach((d) => (d.open = true));
    };
    const afterPrint = () => {
      closed.forEach((d) => (d.open = false));
      closed = [];
    };
    jump();
    window.addEventListener("hashchange", jump);
    document.addEventListener("click", onClick);
    window.addEventListener("beforeprint", beforePrint);
    window.addEventListener("afterprint", afterPrint);
    return () => {
      window.removeEventListener("hashchange", jump);
      document.removeEventListener("click", onClick);
      window.removeEventListener("beforeprint", beforePrint);
      window.removeEventListener("afterprint", afterPrint);
    };
  }, []);
  return (
    <>
      <button type="button" className="btn btn-sm no-print" onClick={() => folds().forEach((d) => (d.open = true))}>
        Expand all
      </button>
      <button
        type="button"
        className="btn btn-sm no-print"
        // Scenes inside a chapter go back to how they started, so opening one chapter again reads normally.
        onClick={() => folds().forEach((d) => (d.open = !!d.parentElement?.closest("details[data-fold]") && d.dataset.fold === "open"))}
      >
        Collapse all
      </button>
    </>
  );
}
