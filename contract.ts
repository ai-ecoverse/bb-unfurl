// The shapes the app and the server share. app.tsx imports types only.
import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

export const previewImageSchema = z
  .object({
    /** Same-origin URL of the image through this plugin's image route. */
    src: z.string(),
    width: z.number().int().positive().nullable(),
    height: z.number().int().positive().nullable(),
    alt: z.string().nullable(),
  })
  .strict();

/** How a thing on GitHub stands. Runs and jobs use the second line. */
export const GITHUB_STATES = [
  ...(["open", "draft", "merged", "closed", "completed", "not-planned"] as const),
  ...(["success", "failure", "running", "queued", "cancelled", "skipped"] as const),
] as const;
export type GithubState = (typeof GITHUB_STATES)[number];

const count = z.number().int().nonnegative().nullable();

/** What a card shows of something on GitHub, instead of the picture GitHub draws. */
export const githubSchema = z
  .object({
    type: z.enum(["pull", "issue", "comment", "commit", "file", "release", "run", "job", "repository"]),
    /** `owner/name`. */
    repo: z.string(),
    /** Of the issue or pull request; a comment has its parent's. */
    number: z.number().int().positive().nullable(),
    state: z.enum(GITHUB_STATES).nullable(),
    /** Whether an open pull request waits in the merge queue. */
    inMergeQueue: z.boolean().optional(),
    /** Of an open pull request's or a commit's checks. */
    checks: z.enum(["success", "failure", "pending"]).nullable(),
    additions: count,
    deletions: count,
    files: count,
    comments: count,
    stars: count,
    labels: z.array(z.object({ name: z.string(), color: z.string().regex(/^[0-9a-f]{6}$/) }).strict()),
    /** A branch, tag or short commit. */
    ref: z.string().nullable(),
    /** The workflow of a run or job. */
    workflow: z.string().nullable(),
    /** How long a finished run or job took. */
    seconds: count,
  })
  .strict();
export type GithubFacts = z.infer<typeof githubSchema>;

/** A post on X, as its own words. */
export const postSchema = z
  .object({
    name: z.string(),
    /** With the `@`. */
    handle: z.string().nullable(),
    /** The whole text, line breaks kept, links readable. */
    text: z.string(),
    /** What is attached; its picture, when there is one, is the preview's `image`. */
    media: z.enum(["photo", "video"]).nullable(),
    quote: z.object({ name: z.string(), handle: z.string().nullable(), text: z.string() }).strict().nullable(),
  })
  .strict();
export type Post = z.infer<typeof postSchema>;

/** A few lines of code. */
export const codeSchema = z
  .object({
    path: z.string().nullable(),
    /** The number of the first line. */
    from: z.number().int().positive().nullable(),
    lines: z.array(z.string()),
  })
  .strict();
export type Code = z.infer<typeof codeSchema>;

export const previewSchema = z
  .object({
    /** The URL the preview describes (canonical, after redirects). */
    url: z.string(),
    /** Host shown on the card, without `www.`. */
    domain: z.string(),
    title: z.string(),
    description: z.string().nullable(),
    siteName: z.string().nullable(),
    author: z.string().nullable(),
    /** `github`, `tweet` and `reference` come from a provider: no picture of the page is worth taking. */
    kind: z.enum(["page", "article", "video", "post", "image", "file", "package", "repository", "github", "tweet", "reference"]),
    image: previewImageSchema.nullable(),
    /** Draw the image full width under the text; otherwise as a thumbnail. */
    largeImage: z.boolean(),
    /** Same-origin URL of the site icon. */
    favicon: z.string().nullable(),
    themeColor: z.string().nullable(),
    publishedAt: z.string().nullable(),
    /** Bytes, for files. */
    fileSize: z.number().int().nonnegative().nullable(),
    /** Media type, for files and images. */
    mediaType: z.string().nullable(),
    /** A short fact for the footer: a package version. */
    detail: z.string().nullable(),
    // Everything below is optional: older apps ignore it, and older previews lack it.
    /** Same-origin URL of the author's picture. */
    avatar: z.string().nullable().optional(),
    github: githubSchema.nullable().optional(),
    post: postSchema.nullable().optional(),
    code: codeSchema.nullable().optional(),
    /** Seconds after which this may have changed; absent when it will not soon. */
    refreshAfter: z.number().int().positive().nullable().optional(),
  })
  .strict();
export type Preview = z.infer<typeof previewSchema>;

export const unfurlResultSchema = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), preview: previewSchema }).strict(),
  z
    .object({
      ok: z.literal(false),
      /** Why there is no card: a skip reason, `no-metadata`, `http-404`, `timeout`, … */
      reason: z.string(),
    })
    .strict(),
]);
export type UnfurlResult = z.infer<typeof unfurlResultSchema>;

export const configSchema = z
  .object({
    standalone: z.boolean(),
    /** Merge / Close buttons on GitHub pull request cards. */
    prActions: z.boolean(),
    /** Hover-capable devices: a card for a message's only link, wherever it sits. */
    singleLinkCard: z.boolean(),
    hover: z.boolean(),
    touchCards: z.boolean(),
    maxStandalone: z.number().int().min(0),
    maxCompact: z.number().int().min(0),
    /** Skip patterns from settings, one per entry. */
    skip: z.array(z.string()),
    /** Patterns other installed plugins draw their own card for. */
    claimed: z.array(z.string()),
    /** Which plugins those claims come from, for the settings page. */
    claimedBy: z.array(z.string()),
  })
  .strict();
export type UnfurlConfig = z.infer<typeof configSchema>;

export const rpcContract = defineRpcContract({
  unfurl: {
    input: z.object({ url: z.string().min(1).max(4096) }).strict(),
    output: unfurlResultSchema,
  },
  config: {
    input: z.null(),
    output: configSchema,
  },
  /** Live state of a GitHub pull request and the threads working on it, from bb's GitHub plugins when they run. */
  prState: {
    input: z.object({ url: z.string().min(1).max(2048) }).strict(),
    output: z
      .object({
        /** Null when no plugin can tell. */
        state: z.enum(["open", "merged", "closed"]).nullable(),
        /** Whether it waits in the merge queue; absent when that is not known, as from the GitHub plugin's list. */
        inMergeQueue: z.boolean().optional(),
        /** bb threads working on this pull request (its worktree's branch, or started for it), most recent first. */
        threads: z.array(z.string()),
        /** The thread index is still being built: ask again in a few seconds. */
        pending: z.boolean(),
      })
      .strict(),
  },
  /** A quick-action button was clicked: tell the thread's agent. */
  prAction: {
    input: z
      .object({
        threadId: z.string().regex(/^thr_[a-z0-9]{4,40}$/),
        url: z.string().min(1).max(2048),
        action: z.enum(["merge", "close"]),
      })
      .strict(),
    output: z.object({ delivery: z.enum(["sent", "queued"]) }).strict(),
  },
});
