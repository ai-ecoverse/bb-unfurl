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
    kind: z.enum(["page", "article", "video", "post", "image", "file", "package", "repository"]),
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
