"use client";
import { unstable_rethrow } from "next/navigation";
import { startTransition, useActionState, useEffect, useRef, type FormEvent, type ReactNode } from "react";

/** `stale`: the text changed on the server since the user started editing (UX review #18). */
export type ActionState = { ok?: string; error?: string; at?: number; stale?: boolean };
type Action = (prev: ActionState, f: FormData) => Promise<ActionState>;

/**
 * Runs a server action and turns a failed request (offline, server down, an old tab after a deploy) into an error
 * the form can show, so the page and what the user typed stay put. Redirects still go through.
 */
export async function attempt(action: Action, prev: ActionState, f: FormData): Promise<ActionState> {
  try {
    return await action(prev, f);
  } catch (e) {
    unstable_rethrow(e);
    const at = Date.now();
    if (!navigator.onLine || e instanceof TypeError) {
      return { error: "Couldn't reach the server, so this isn't saved. You seem to be offline. Nothing here is lost: try again once you're connected.", at };
    }
    if (e instanceof Error && e.name === "UnrecognizedActionError") {
      return { error: "Not saved: the app was updated since you opened this page. Copy anything you typed, then reload and save again.", at };
    }
    return { error: "Something went wrong on the server, so this may not be saved. What you typed is still here: try again in a moment.", at };
  }
}

/**
 * A form bound to a server action, showing the engine's refusal or confirmation under it. A form that fails keeps
 * what the user typed; one that succeeds resets, unless `keepInput`.
 */
export function ActionForm({ action, children, className, keepInput }: { action: Action; children: ReactNode; className?: string; keepInput?: boolean }) {
  const [state, formAction, pending] = useActionState((prev: ActionState, f: FormData) => attempt(action, prev, f), {});
  const ref = useRef<HTMLFormElement>(null);
  // Submitting this way skips React's own form reset, which would also clear a form that failed.
  const onSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const data = new FormData(e.currentTarget, (e.nativeEvent as SubmitEvent).submitter);
    startTransition(() => formAction(data));
  };
  useEffect(() => {
    if (state.ok && !keepInput) ref.current?.reset();
  }, [state, keepInput]);
  return (
    <form ref={ref} action={formAction} onSubmit={onSubmit} className={className} aria-busy={pending}>
      {children}
      {state.error && (
        <p role="alert" className="mt-2 basis-full rounded-lg border border-danger-border bg-danger-soft px-3 py-2 text-[13px] text-danger">
          {state.error}
        </p>
      )}
      {state.ok && (
        <p role="status" className="mt-2 basis-full text-[13px] text-ok">
          {state.ok}
        </p>
      )}
    </form>
  );
}

/** A one-button form (a toggle) whose action returns nothing: silent when it works, a line of text when it can't be sent. */
export function TapForm({ action, ...form }: { action: (f: FormData) => Promise<void>; children: ReactNode } & Pick<React.ComponentProps<"form">, "className" | "role" | "aria-label">) {
  const [state, formAction] = useActionState(
    (prev: ActionState, f: FormData) =>
      attempt(
        async (_, data) => {
          await action(data);
          return {};
        },
        prev,
        f,
      ),
    {},
  );
  const { children, ...rest } = form;
  return (
    <form action={formAction} {...rest}>
      {children}
      {state.error && (
        <p role="alert" className="fixed right-4 bottom-4 z-50 max-w-sm rounded-lg border border-danger-border bg-danger-soft px-3 py-2 text-[13px] text-danger shadow-lg">
          Couldn&apos;t change that. Check your connection and try again.
        </p>
      )}
    </form>
  );
}
