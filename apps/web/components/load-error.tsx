"use client";

/** What a screen shows when it can't be drawn, in place of a blank page. `reset` tries again without a reload. */
export function LoadError({ reset }: { error: Error; reset: () => void }) {
  return (
    <div role="alert" className="flex flex-col gap-3 p-6">
      <h1 className="page-title">This screen didn&apos;t load</h1>
      <p className="max-w-[60ch] text-muted">The server couldn&apos;t be reached or something went wrong there. Section text you were editing is kept in this tab and comes back when the page does.</p>
      <p className="flex gap-2">
        <button type="button" className="btn-primary" onClick={() => reset()}>
          Try again
        </button>
        <button type="button" className="btn" onClick={() => window.location.reload()}>
          Reload
        </button>
      </p>
    </div>
  );
}
