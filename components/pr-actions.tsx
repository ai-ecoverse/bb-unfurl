// Merge / Close on pull request cards. The first click arms the button, the
// second sends: one stray tap on a phone must not merge to production.
import { useEffect, useState } from "react";
import { PR_ACTIONS, PR_ACTION_LABELS, type PrAction } from "@/lib/actions";
import { cn } from "@/lib/utils";

const ARMED_MS = 4_000;

type State = { kind: "idle" } | { kind: "armed"; action: PrAction } | { kind: "sending"; action: PrAction } | { kind: "sent"; action: PrAction; queued: boolean } | { kind: "failed"; message: string };

export function PrActions({
  send,
  className,
}: {
  /** Resolves to whether the message was queued behind a running turn. */
  send: (action: PrAction) => Promise<{ queued: boolean }>;
  className?: string;
}) {
  const [state, setState] = useState<State>({ kind: "idle" });

  useEffect(() => {
    if (state.kind !== "armed" && state.kind !== "failed") return;
    const timer = window.setTimeout(() => setState({ kind: "idle" }), ARMED_MS);
    return () => window.clearTimeout(timer);
  }, [state]);

  if (state.kind === "sent") {
    return (
      <div className={cn("text-xs text-muted-foreground", className)} role="status">
        {PR_ACTION_LABELS[state.action].sent}
        {state.queued ? " (queued after the current turn)" : ""}
      </div>
    );
  }

  const click = (action: PrAction) => (event: React.MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    if (state.kind === "sending") return;
    if (state.kind !== "armed" || state.action !== action) {
      setState({ kind: "armed", action });
      return;
    }
    setState({ kind: "sending", action });
    send(action).then(
      ({ queued }) => setState({ kind: "sent", action, queued }),
      (cause: unknown) => setState({ kind: "failed", message: cause instanceof Error ? cause.message : "Could not send" }),
    );
  };

  return (
    <div className={cn("flex flex-wrap items-center gap-1.5", className)}>
      {PR_ACTIONS.map((action) => {
        const armed = (state.kind === "armed" || state.kind === "sending") && state.action === action;
        return (
          <button
            key={action}
            type="button"
            onClick={click(action)}
            disabled={state.kind === "sending"}
            aria-label={armed ? `${PR_ACTION_LABELS[action].confirm}: click again to tell the agent` : `${PR_ACTION_LABELS[action].label} this pull request`}
            className={cn(
              "h-7 rounded-md border px-2.5 text-xs font-medium transition-colors disabled:opacity-60",
              armed
                ? "border-destructive bg-destructive text-white"
                : "border-border bg-background text-foreground hover:bg-muted",
            )}
          >
            {armed ? PR_ACTION_LABELS[action].confirm : PR_ACTION_LABELS[action].label}
          </button>
        );
      })}
      {state.kind === "failed" ? <span className="text-xs text-destructive">{state.message}</span> : null}
    </div>
  );
}
