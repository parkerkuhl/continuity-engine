import type { ReactNode } from "react";

/** A titled card on the campaign screens. */
export function Card({ title, id, action, children, className = "" }: { title: string; id?: string; action?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section id={id} aria-labelledby={id ? `${id}-h` : undefined} className={`card flex scroll-mt-24 flex-col gap-3 ${className}`}>
      <div className="flex items-center justify-between gap-3">
        <h2 id={id ? `${id}-h` : undefined} className="card-title">
          {title}
        </h2>
        {action}
      </div>
      {children}
    </section>
  );
}
