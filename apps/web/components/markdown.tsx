import Link from "next/link";
import ReactMarkdown, { type Components } from "react-markdown";
import { autolink, type LinkTarget } from "@continuity/core/autolink";

/** A link target that can also carry what its hover card shows (type, To the PC label, summary line). */
export type HoverTarget = LinkTarget & { type?: string; toPc?: string | null; line?: string };

/**
 * A link to another page with a small card on hover or keyboard focus (gap list Phase 1): its type, its To the
 * PC label and the first line of its summary. CSS only, no client script. The card text comes from the wiki
 * view, so the player view already applies.
 */
export function HoverLink({ target, children }: { target: HoverTarget; children: React.ReactNode }) {
  const line = target.line?.trim();
  return (
    <span className="hovercard-wrap">
      <Link href={target.href}>{children}</Link>
      {(line || target.toPc || target.type) && (
        <span role="tooltip" className="hovercard">
          <span className="hovercard-head">
            <b>{target.name}</b>
            {target.type && <span className="hovercard-type">{target.type}</span>}
          </span>
          {target.toPc && <span className="hovercard-pc">To the PC: {target.toPc}</span>}
          {line && <span className="hovercard-line">{line.length > 180 ? `${line.slice(0, 177)}...` : line}</span>}
        </span>
      )}
    </span>
  );
}

/**
 * Page bodies are Markdown. Raw HTML is not rendered. With `links`, names of other pages (and [[Name]]) link
 * to them (UX review #14), with a hover card; the stored text is unchanged.
 */
export function Markdown({ children, className = "prose-page", links, self }: { children: string; className?: string; links?: HoverTarget[]; self?: string }) {
  if (!children.trim()) return <p className="text-faint italic">Empty.</p>;
  const byHref = new Map((links ?? []).map((l) => [l.href, l]));
  const components: Components = {
    a: ({ href, children: text }) => {
      const t = href ? byHref.get(href) : undefined;
      if (t) return <HoverLink target={t}>{text}</HoverLink>;
      return <a href={href}>{text}</a>;
    },
  };
  return (
    <div className={className}>
      <ReactMarkdown components={components}>{links?.length ? autolink(children, links, self ? { self } : {}) : children}</ReactMarkdown>
    </div>
  );
}
