// What a card shows when its source is known: something on GitHub, a post, a
// few lines of code. Only the inside; components/preview-card.tsx frames it.
import { useState, type ReactNode } from "react";
import type { Code, GithubFacts, GithubState, Post, Preview } from "../contract";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import { CHECK_WORDS, STATE_WORDS, duration, place, short } from "@/lib/words";

const GREEN = "text-emerald-700 dark:text-emerald-400";
const VIOLET = "text-violet-700 dark:text-violet-400";
const RED = "text-red-700 dark:text-red-400";
const AMBER = "text-amber-700 dark:text-amber-400";
const QUIET = "text-muted-foreground";

const STATE_LOOK: Record<GithubState, string> = {
  open: GREEN,
  draft: QUIET,
  merged: VIOLET,
  closed: RED,
  completed: VIOLET,
  "not-planned": QUIET,
  success: GREEN,
  failure: RED,
  running: AMBER,
  queued: AMBER,
  cancelled: QUIET,
  skipped: QUIET,
};
const CHECK_LOOK = { success: ["CircleCheck", GREEN], failure: ["CircleX", RED], pending: ["Clock", AMBER] } as const;

function symbol(github: GithubFacts): string {
  switch (github.type) {
    case "pull":
      return github.state === "merged" ? "GitMerge" : github.state === "draft" ? "GitPullRequestDraft" : github.state === "closed" ? "GitPullRequestClosed" : "GitPullRequest";
    case "issue":
      return github.state === "completed" ? "CircleCheck" : "Circle";
    case "comment":
      return "MessageSquare";
    case "run":
    case "job":
      return github.state === "success" ? "CircleCheck" : github.state === "failure" ? "CircleX" : github.state === "running" || github.state === "queued" ? "Clock" : "Circle";
    case "file":
      return "FileText";
    case "repository":
      return "Star";
    default:
      return "GitBranch";
  }
}

function Avatar({ src, name, className }: { src: string | null | undefined; name: string; className?: string }) {
  const [failed, setFailed] = useState(false);
  if (src && !failed) {
    return <img src={src} alt="" loading="lazy" decoding="async" draggable={false} onError={() => setFailed(true)} className={cn("shrink-0 rounded-full bg-muted object-cover", className)} />;
  }
  return (
    <span aria-hidden="true" className={cn("flex shrink-0 items-center justify-center rounded-full bg-muted font-semibold uppercase text-muted-foreground", className)}>
      {Array.from(name.replace(/^@/, ""))[0] ?? ""}
    </span>
  );
}

/** Where on GitHub it is, in place of the site's name. */
export function GithubPlace({ github, favicon, className }: { github: GithubFacts; favicon: ReactNode; className?: string }) {
  return (
    <div className={cn("flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground", className)}>
      {favicon}
      <span className="truncate" title={github.repo}>
        {place(github)}
      </span>
      {github.workflow !== null ? <span className="truncate">· {github.workflow}</span> : null}
    </div>
  );
}

function Fact({ icon, look, children }: { icon?: string; look?: string; children: ReactNode }) {
  return (
    <span className={cn("inline-flex items-center gap-1 whitespace-nowrap", look)}>
      {icon !== undefined ? <Icon name={icon} className="size-3.5 shrink-0" aria-hidden="true" /> : null}
      {children}
    </span>
  );
}

/** How it stands, in one line. `quiet` leaves the state to the buttons below, which say it, too. */
export function GithubLine({ preview, github, quiet = false, brief = false }: { preview: Preview; github: GithubFacts; quiet?: boolean; brief?: boolean }) {
  const facts: ReactNode[] = [];
  if (github.state !== null && !quiet) {
    facts.push(
      <Fact key="state" icon={symbol(github)} look={cn("font-medium", STATE_LOOK[github.state])}>
        {STATE_WORDS[github.state]}
      </Fact>,
    );
  }
  if (github.checks !== null) {
    const [icon, look] = CHECK_LOOK[github.checks];
    facts.push(
      <Fact key="checks" icon={icon} look={look}>
        {CHECK_WORDS[github.checks]}
      </Fact>,
    );
  }
  if (github.additions !== null && github.deletions !== null) {
    facts.push(
      <Fact key="lines">
        <span className={GREEN}>+{short(github.additions)}</span>
        <span className={RED}>−{short(github.deletions)}</span>
      </Fact>,
    );
  }
  if (github.seconds !== null) facts.push(<Fact key="time">{duration(github.seconds)}</Fact>);
  if (github.stars !== null) facts.push(<Fact key="stars" icon="Star">{short(github.stars)}</Fact>);
  if (github.comments !== null && github.comments > 0) facts.push(<Fact key="comments" icon="MessageSquare">{short(github.comments)}</Fact>);
  if (!brief && preview.author !== null) {
    facts.push(
      <Fact key="author">
        <Avatar src={preview.avatar} name={preview.author} className="size-4 text-[9px]" />
        {preview.author}
      </Fact>,
    );
  }
  if (!brief) {
    for (const label of github.labels) {
      facts.push(
        <Fact key={`label ${label.name}`}>
          <span aria-hidden="true" className="size-2 rounded-full" style={{ background: `#${label.color}` }} />
          {label.name}
        </Fact>,
      );
    }
  }
  if (facts.length === 0) return null;
  return <div className="flex max-h-9 flex-wrap items-center gap-x-2.5 gap-y-0.5 overflow-hidden text-xs text-muted-foreground">{facts}</div>;
}

export function CodeLines({ code }: { code: Code }) {
  const last = (code.from ?? 1) + code.lines.length - 1;
  return (
    <pre className="m-0 mt-0.5 max-h-48 overflow-hidden rounded-md border border-border/60 bg-muted/50 px-2 py-1.5 font-mono text-[11.5px] leading-[1.55] text-foreground">
      {code.lines.map((line, index) => (
        <div key={index} className="flex">
          {code.from !== null ? (
            <span aria-hidden="true" className="mr-2.5 shrink-0 select-none text-right text-muted-foreground/70" style={{ width: `${String(last).length}ch` }}>
              {code.from + index}
            </span>
          ) : null}
          <span className="min-w-0 truncate whitespace-pre">{line === "" ? " " : line}</span>
        </div>
      ))}
    </pre>
  );
}

const MEDIA_WORDS = { photo: "Photo", video: "Video" } as const;

export function PostBody({ preview, post, site, link, picture }: { preview: Preview; post: Post; site: ReactNode; link: (name: string) => ReactNode; picture: ReactNode }) {
  return (
    <>
      <div className="flex min-w-0 items-center gap-2">
        <Avatar src={preview.avatar} name={post.name} className="size-8 text-sm" />
        <div className="flex min-w-0 flex-1 flex-col leading-tight">
          {link(post.name)}
          {post.handle !== null ? <span className="truncate text-xs text-muted-foreground">{post.handle}</span> : null}
        </div>
        {site}
      </div>
      {post.text !== "" ? <p className="m-0 line-clamp-[12] whitespace-pre-line text-[13px] leading-snug text-foreground [overflow-wrap:anywhere]">{post.text}</p> : null}
      {post.quote !== null ? (
        <div className="rounded-md border border-border/60 px-2.5 py-1.5 text-xs leading-snug">
          <div className="truncate">
            <span className="font-medium text-foreground">{post.quote.name}</span> <span className="text-muted-foreground">{post.quote.handle}</span>
          </div>
          <p className="m-0 line-clamp-3 whitespace-pre-line text-muted-foreground [overflow-wrap:anywhere]">{post.quote.text}</p>
        </div>
      ) : null}
      {picture ??
        (post.media !== null ? (
          <div className="flex items-center gap-1 text-xs text-muted-foreground">
            <Icon name={post.media === "photo" ? "Image" : "Play"} className="size-3.5" aria-hidden="true" />
            {MEDIA_WORDS[post.media]}
          </div>
        ) : null)}
    </>
  );
}
