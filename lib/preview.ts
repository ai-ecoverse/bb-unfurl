// The shape previews are cached in, and the start of a new one.
import type { Preview } from "../contract.js";

/**
 * A preview as cached: image, avatar and favicon hold the source URLs. The
 * server swaps them for signed same-origin proxy URLs on the way out, so the
 * cache never stores anything tied to one install.
 */
export type StoredPreview = Preview;

/** An answer that knows how long it stays true. */
export interface TimedPreview {
  preview: StoredPreview;
  ttlMs: number;
}

export function domainOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./i, "").toLowerCase();
  } catch {
    return url;
  }
}

export function emptyPreview(url: string, title: string): StoredPreview {
  return {
    url,
    domain: domainOf(url),
    title,
    description: null,
    siteName: null,
    author: null,
    kind: "page",
    image: null,
    largeImage: false,
    favicon: null,
    themeColor: null,
    publishedAt: null,
    fileSize: null,
    mediaType: null,
    detail: null,
  };
}
