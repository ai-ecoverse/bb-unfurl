// Merge / Close on pull request cards. The first click arms the button, the
// second sends: one stray tap on a phone must not merge to production.
import { useEffect, useState } from "react";
import {
  experimental_ThreadTitleText as ThreadTitleText,
  experimental_threadDisplayTitle as threadDisplayTitle,
  experimental_useThread as useThread,
  useBbNavigate,
} from "@get-bb/plugin-sdk/app";
import { Icon } from "@/components/ui/icon";
import { PR_ACTIONS, PR_ACTION_LABELS, type PrAction } from "@/lib/actions";
import { cn } from "@/lib/utils";

const ARMED_MS = 4_000;

type State = { kind: "idle" } | { kind: "armed"; action: PrAction } | { kind: "sending"; action: PrAction } | { kind: "sent"; action: PrAction; queued: boolean } | { kind: "failed"; message: string };

const STATE_LABEL = { open: "Open", merged: "Merged", closed: "Closed" } as const;
const STATE_CLASS = {
  open: "border-emerald-600/40 text-emerald-700 dark:text-emerald-400",
  merged: "border-violet-600/40 text-violet-700 dark:text-violet-400",
  closed: "border-border text-muted-foreground",
} as const;

function StateBadge({ state }: { state: keyof typeof STATE_LABEL }) {
  return (
    <span className={cn("inline-flex h-6 items-center rounded-full border px-2 text-[11px] font-medium", STATE_CLASS[state])}>
      {STATE_LABEL[state]}
    </span>
  );
}

/** A pill that opens a thread working on this pull request. */
function ThreadJump({ threadId }: { threadId: string }) {
  const navigate = useBbNavigate();
  const thread = useThread(threadId);
  if (thread.status !== "ready") return null;
  const title = threadDisplayTitle(thread.thread);
  return (
    <button
      type="button"
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        navigate.toThread(threadId);
      }}
      title={`Open the thread working on this pull request: ${title}`}
      className="inline-flex h-7 min-w-0 max-w-full items-center gap-1 rounded-md border border-border bg-background px-2 text-xs text-foreground hover:bg-muted"
    >
      <Icon name="ArrowUpRight" className="size-3.5 shrink-0 text-muted-foreground" />
      <ThreadTitleText title={title} inline className="truncate" />
    </button>
  );
}

export function PrActions({
  send,
  state: prState = null,
  buttons = true,
  threads = [],
  className,
}: {
  /** Resolves to whether the message was queued behind a running turn. */
  send: (action: PrAction) => Promise<{ queued: boolean }>;
  /** The PR's state from bb's GitHub plugin; null when nothing knows it. */
  state?: "open" | "merged" | "closed" | null;
  /** Merge / Close buttons; off leaves only the state badge. */
  buttons?: boolean;
  /** Other threads working on this pull request: jump pills. */
  threads?: string[];
  className?: string;
}) {
  const jumps = threads.slice(0, 2).map((id) => <ThreadJump key={id} threadId={id} />);
  const [state, setState] = useState<State>({ kind: "idle" });

  useEffect(() => {
    if (state.kind !== "armed" && state.kind !== "failed") return;
    const timer = window.setTimeout(() => setState({ kind: "idle" }), ARMED_MS);
    return () => window.clearTimeout(timer);
  }, [state]);

  // Nothing to merge or close any more: say so instead of offering buttons.
  if (prState === "merged" || prState === "closed" || !buttons) {
    return prState === null && jumps.length === 0 ? null : (
      <div className={cn("flex flex-wrap items-center gap-1.5", className)}>
        {prState !== null ? <StateBadge state={prState} /> : null}
        {jumps}
      </div>
    );
  }

  if (state.kind === "sent") {
    return (
      <div className={cn("flex flex-wrap items-center gap-1.5", className)}>
        <span className="text-xs text-muted-foreground" role="status">
          {PR_ACTION_LABELS[state.action].sent} here
          {state.queued ? " (queued after the current turn)" : ""}
          {jumps.length > 0 ? ". Working on it:" : ""}
        </span>
        {jumps}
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
      {prState !== null ? <StateBadge state={prState} /> : null}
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
      {jumps}
      {state.kind === "failed" ? <span className="text-xs text-destructive">{state.message}</span> : null}
    </div>
  );
}
