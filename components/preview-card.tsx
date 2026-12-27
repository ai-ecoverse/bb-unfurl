// The preview cards, laid out like Slack's unfurls: a quiet bar on the left,
// the site on top, the title as the link, a few lines of description, and the
// image either full width (large cards) or as a thumbnail on the right.
import { useState, type ReactNode } from "react";
import { UrlLink } from "@get-bb/plugin-sdk/app";
import type { Preview } from "../contract";
import { openThroughMessageLink } from "@/lib/open-link";
import { CodeLines, GithubLine, GithubPlace, MEDIA_WORDS, PostBody } from "@/components/rich-cards";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";

export function formatBytes(bytes: number | null): string | null {
  if (bytes === null || !Number.isFinite(bytes)) return null;
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value >= 10 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}

export function formatDate(value: string | null): string | null {
  if (value === null) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

function fileLabel(preview: Preview): string {
  const type = preview.mediaType ?? "";
  const name = type === "application/pdf" ? "PDF" : type.startsWith("image/") ? type.slice(6).toUpperCase().replace("SVG+XML", "SVG") : "File";
  return [name, formatBytes(preview.fileSize)].filter(Boolean).join(" · ");
}

/**
 * The card's link. A plain click opens it through `source`, bb's own link in
 * the message, so it goes where that link would: the built-in browser when bb
 * has one and the user wants links there, the system browser otherwise.
 */
function CardLink({ source, ...props }: React.ComponentProps<typeof UrlLink> & { source?: HTMLAnchorElement }) {
  return <UrlLink {...props} onClick={(event) => openThroughMessageLink(event, source)} />;
}

/** An <img> that removes itself when it fails to load, so a broken image never shows. */
function SafeImage({ src, alt, className, style }: { src: string; alt: string; className?: string; style?: React.CSSProperties }) {
  const [failed, setFailed] = useState(false);
  if (failed) return null;
  return (
    <img
      src={src}
      alt={alt}
      loading="lazy"
      decoding="async"
      draggable={false}
      referrerPolicy="no-referrer"
      className={className}
      style={style}
      onError={() => setFailed(true)}
    />
  );
}

function SiteIcon({ preview }: { preview: Preview }) {
  return preview.favicon !== null ? (
    // GitHub's mark is black, for light pages only.
    <SafeImage src={preview.favicon} alt="" className={cn("size-4 shrink-0 rounded-[3px] object-contain", preview.github && "dark:invert")} />
  ) : (
    <Icon name="Globe" className="size-3.5 shrink-0" />
  );
}

function SiteLine({ preview, className }: { preview: Preview; className?: string }) {
  if (preview.github) return <GithubPlace github={preview.github} favicon={<SiteIcon preview={preview} />} className={className} />;
  const site = preview.siteName && preview.siteName.toLowerCase() !== preview.domain ? preview.siteName : null;
  return (
    <div className={cn("flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground", className)}>
      <SiteIcon preview={preview} />
      {site !== null ? <span className="truncate font-medium text-foreground/80">{site}</span> : null}
      {site !== null ? <span aria-hidden="true">·</span> : null}
      <span className="truncate">{preview.domain}</span>
    </div>
  );
}

function Footer({ preview }: { preview: Preview }) {
  const parts = [
    preview.github ? null : preview.author,
    preview.github ? null : formatDate(preview.publishedAt),
    preview.github ? null : preview.detail,
    preview.github && !preview.code && preview.fileSize !== null ? formatBytes(preview.fileSize) : null,
    preview.kind === "file" || preview.kind === "image" ? fileLabel(preview) : null,
  ].filter((part): part is string => typeof part === "string" && part !== "");
  if (parts.length === 0) return null;
  return <div className="truncate text-xs text-muted-foreground">{parts.join(" · ")}</div>;
}

/** The full card: inline under a standalone link, and in the hovercard. */
export function PreviewCard({
  preview,
  href,
  source,
  className,
  actions,
}: {
  preview: Preview;
  href: string;
  /** bb's link in the message this card is for; clicks open through it. */
  source?: HTMLAnchorElement;
  className?: string;
  /** Buttons under the card's text (pull request quick actions). */
  actions?: ReactNode;
}) {
  const image = preview.image;
  const large = image !== null && preview.largeImage;
  const ratio = image !== null && image.width !== null && image.height !== null ? image.width / image.height : null;
  const { github, post } = preview;
  const picture = large ? (
    <CardLink href={href} source={source} tabIndex={-1} aria-hidden="true" className="mt-1 block w-fit max-w-full">
      <SafeImage
        src={image.src}
        alt={image.alt ?? ""}
        className="block max-h-72 w-auto max-w-full rounded-md border border-border/60 bg-muted object-cover"
        style={ratio !== null ? { aspectRatio: String(ratio), width: Math.min(360, image.width ?? 360) } : { maxWidth: 360 }}
      />
    </CardLink>
  ) : null;
  if (post) {
    return (
      <div className={cn("flex min-w-0 max-w-full flex-col gap-1.5 border-l-[3px] border-border py-0.5 pl-3 text-left not-italic", className)}>
        <PostBody
          preview={preview}
          post={post}
          site={<SiteIcon preview={preview} />}
          link={(name) => (
            <CardLink href={href} source={source} className="truncate text-sm font-semibold text-foreground no-underline hover:underline">
              {name}
            </CardLink>
          )}
          picture={picture}
        />
        <Footer preview={{ ...preview, author: post.media !== null && picture === null ? MEDIA_WORDS[post.media] : null }} />
      </div>
    );
  }
  return (
    <div
      className={cn(
        "flex min-w-0 max-w-full gap-3 border-l-[3px] border-border py-0.5 pl-3 text-left not-italic",
        className,
      )}
    >
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <SiteLine preview={preview} />
        <CardLink
          href={href}
          source={source}
          className="line-clamp-2 text-sm font-semibold leading-snug text-foreground no-underline [overflow-wrap:anywhere] hover:underline"
          title={preview.title}
        >
          {preview.kind === "file" ? <Icon name="FileText" className="mr-1 inline size-3.5 align-[-2px]" /> : null}
          {preview.title}
        </CardLink>
        {preview.description !== null ? (
          <p className="m-0 line-clamp-3 text-[13px] leading-snug text-muted-foreground [overflow-wrap:anywhere]">
            {preview.description}
          </p>
        ) : null}
        {preview.code ? <CodeLines code={preview.code} /> : null}
        {picture}
        {github ? <GithubLine preview={preview} github={github} date={formatDate(preview.publishedAt)} quiet={github.type === "pull" && actions !== undefined} /> : null}
        <Footer preview={preview} />
        {actions ? <div className="mt-1">{actions}</div> : null}
      </div>
      {image !== null && !large ? (
        <CardLink href={href} source={source} tabIndex={-1} aria-hidden="true" className="shrink-0 self-start">
          <SafeImage
            src={image.src}
            alt={image.alt ?? ""}
            className="size-16 rounded-md border border-border/60 bg-muted object-cover sm:size-20"
          />
        </CardLink>
      ) : null}
    </div>
  );
}

/** One row in the touch-screen list under a message. The row is the link; actions sit below it. */
export function CompactCard({
  preview,
  href,
  source,
  actions,
}: {
  preview: Preview;
  href: string;
  source?: HTMLAnchorElement;
  actions?: ReactNode;
}) {
  const image = preview.image;
  const row = (
    <CardLink
      href={href}
      source={source}
      className={cn(
        "flex min-w-0 items-center gap-2.5 px-2.5 py-2 text-left no-underline transition-colors active:bg-muted",
        actions ? "rounded-t-lg" : "rounded-lg border border-border bg-card",
      )}
    >
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="line-clamp-2 text-[13px] font-medium leading-snug text-foreground [overflow-wrap:anywhere]">
          {preview.post ? (preview.post.text || preview.title) : preview.title}
        </span>
        {preview.post ? (
          <span className="truncate text-[11px] text-muted-foreground">{preview.title}</span>
        ) : (
          <SiteLine preview={preview} className="text-[11px]" />
        )}
        {preview.github ? <GithubLine preview={preview} github={preview.github} quiet={preview.github.type === "pull" && actions !== undefined} brief /> : null}
      </div>
      {image !== null ? (
        <SafeImage src={image.src} alt="" className="size-11 shrink-0 rounded-md border border-border/60 bg-muted object-cover" />
      ) : null}
    </CardLink>
  );
  if (!actions) return row;
  return (
    <div className="rounded-lg border border-border bg-card">
      {row}
      <div className="border-t border-border/60 px-2.5 py-1.5">{actions}</div>
    </div>
  );
}

export function CardSkeleton({ label }: { label: string }) {
  return (
    <div className="flex flex-col gap-2 border-l-[3px] border-border py-0.5 pl-3" role="status" aria-label="Loading preview">
      <div className="truncate text-xs text-muted-foreground">{label}</div>
      <div className="h-3.5 w-4/5 animate-pulse rounded bg-muted" />
      <div className="h-3 w-full animate-pulse rounded bg-muted" />
      <div className="h-3 w-2/3 animate-pulse rounded bg-muted" />
    </div>
  );
}

export function CardFrame({ children }: { children: ReactNode }) {
  return <div className="w-full max-w-[520px]">{children}</div>;
}
