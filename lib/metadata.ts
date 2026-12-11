// Turning a page's HTML into preview fields.
//
// open-graph-scraper reads OpenGraph, Twitter Card, Dublin Core and JSON-LD
// and falls back to <title> and the meta description. It runs in its
// HTML-only mode: the network is ours (lib/net/safe-fetch.ts). cheerio, which
// it already uses, reads the few things it does not: the oEmbed discovery
// link, theme-color, and a usable favicon.
import { load } from "cheerio";
import ogs from "open-graph-scraper";

export interface PageImage {
  url: string;
  width: number | null;
  height: number | null;
  alt: string | null;
}

export interface PageMeta {
  /** The page's canonical URL (og:url on the same site), else where it was fetched from. */
  url: string;
  title: string | null;
  description: string | null;
  siteName: string | null;
  image: PageImage | null;
  /** The page asks for a big image (twitter:card summary_large_image, or a wide og:image). */
  largeImage: boolean;
  favicon: string | null;
  themeColor: string | null;
  author: string | null;
  publishedAt: string | null;
  /** og:type, lower case. */
  type: string | null;
  /** oEmbed JSON endpoint the page advertises. */
  oembed: string | null;
}

export const TITLE_MAX = 200;
export const DESCRIPTION_MAX = 400;

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

/** Entities left in text that was escaped twice (GitHub's `PR&#39;s`). */
export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|amp|lt|gt|quot|apos|nbsp);/gi, (match, entity: string) => {
    const lower = entity.toLowerCase();
    const code = lower.startsWith("#x") ? Number.parseInt(lower.slice(2), 16) : lower.startsWith("#") ? Number.parseInt(lower.slice(1), 10) : null;
    if (code === null) return ENTITIES[lower] ?? match;
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
  });
}

/** Collapse whitespace, drop control characters, cut to `max` characters on a word boundary. */
export function cleanText(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  value = decodeEntities(value);
  // eslint-disable-next-line no-control-regex
  const text = (value as string).replace(/[\u0000-\u0008\u000b-\u001f\u007f\u200b-\u200f\u2028\u2029\ufeff]/g, " ").replace(/\s+/g, " ").trim();
  if (text === "") return null;
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).replace(/[\s,.;:–—-]+$/u, "")}…`;
}

function absolute(value: string | undefined | null, base: string): string | null {
  if (typeof value !== "string" || value.trim() === "") return null;
  try {
    const url = new URL(value.trim(), base);
    return url.protocol === "http:" || url.protocol === "https:" ? url.toString() : null;
  } catch {
    return null;
  }
}

function dimension(value: unknown): number | null {
  const number = typeof value === "number" ? value : typeof value === "string" ? Number.parseInt(value, 10) : Number.NaN;
  return Number.isFinite(number) && number > 0 && number < 100_000 ? Math.round(number) : null;
}

const THEME_COLOR = /^(#[0-9a-f]{3,8}|rgba?\([\d\s.,%]+\)|hsla?\([\d\s.,%deg]+\))$/i;

/** Pick the icon a card can show at 16px: a real icon, not Safari's monochrome mask. */
function pickFavicon($: ReturnType<typeof load>, base: string): string | null {
  const candidates: { href: string; score: number }[] = [];
  $("link[rel][href]").each((_, element) => {
    const rel = ($(element).attr("rel") ?? "").toLowerCase().split(/\s+/);
    const href = $(element).attr("href");
    if (!href || rel.includes("mask-icon")) return;
    let score = -1;
    if (rel.includes("icon")) score = 3;
    else if (rel.includes("apple-touch-icon") || rel.includes("apple-touch-icon-precomposed")) score = 1;
    if (score < 0) return;
    const sizes = ($(element).attr("sizes") ?? "").toLowerCase();
    const size = Number.parseInt(sizes.split("x")[0] ?? "", 10);
    if (Number.isFinite(size) && size >= 32 && size <= 256) score += 1;
    if (sizes === "any" || href.endsWith(".svg")) score += 0.5;
    candidates.push({ href, score });
  });
  candidates.sort((a, b) => b.score - a.score);
  for (const candidate of candidates) {
    const url = absolute(candidate.href, base);
    if (url !== null) return url;
  }
  return absolute("/favicon.ico", base);
}

function sameSite(a: string, b: string): boolean {
  try {
    const left = new URL(a).hostname.replace(/^www\./, "");
    const right = new URL(b).hostname.replace(/^www\./, "");
    return left === right || left.endsWith(`.${right}`) || right.endsWith(`.${left}`);
  } catch {
    return false;
  }
}

/** Read preview fields from a page fetched from `pageUrl`. Never throws. */
export async function parseHtml(html: string, pageUrl: string): Promise<PageMeta> {
  let og: Record<string, unknown> = {};
  try {
    const result = await ogs({
      html,
      // Fall back to <title> and the meta description, but never to a random
      // <img> on the page or to a guessed favicon: those are worse than none.
      onlyGetOpenGraphInfo: ["image", "favicon", "url", "audioUrl", "logo", "locale"],
    });
    og = result.result as unknown as Record<string, unknown>;
  } catch {
    og = {};
  }
  const $ = load(html.length > 2_000_000 ? html.slice(0, 2_000_000) : html);

  const ogUrl = absolute(og.ogUrl as string | undefined, pageUrl);
  const url = ogUrl !== null && sameSite(ogUrl, pageUrl) ? ogUrl : pageUrl;

  const images = [
    ...((og.ogImage as { url: string; width?: unknown; height?: unknown; alt?: string }[] | undefined) ?? []),
    ...((og.twitterImage as { url: string; width?: unknown; height?: unknown; alt?: string }[] | undefined) ?? []),
  ];
  let image: PageImage | null = null;
  for (const candidate of images) {
    const src = absolute(candidate.url, pageUrl);
    if (src === null) continue;
    image = {
      url: src,
      width: dimension(candidate.width),
      height: dimension(candidate.height),
      alt: cleanText(candidate.alt, 200),
    };
    break;
  }

  const twitterCard = typeof og.twitterCard === "string" ? og.twitterCard.toLowerCase() : "";
  const wide = image !== null && image.width !== null && image.height !== null && image.width >= 400 && image.width / image.height >= 1.3;
  const largeImage = image !== null && (twitterCard === "summary_large_image" || twitterCard === "player" || (twitterCard !== "summary" && wide));

  const title = cleanText(og.ogTitle ?? og.twitterTitle ?? og.dcTitle, TITLE_MAX);
  let description = cleanText(og.ogDescription ?? og.twitterDescription ?? og.dcDescription, DESCRIPTION_MAX);
  if (description !== null && title !== null && description.toLowerCase() === title.toLowerCase()) description = null;

  const themeColor = ($('meta[name="theme-color"]').first().attr("content") ?? "").trim();
  const oembedHref = $('link[rel="alternate"][type="application/json+oembed"]').first().attr("href");

  const author =
    cleanText(og.author ?? og.articleAuthor ?? og.dcCreator ?? $('meta[name="author"]').attr("content"), 120);
  const published = cleanText(og.articlePublishedTime ?? og.articlePublishedDate ?? og.ogDate, 40);

  return {
    url,
    title,
    description,
    siteName: cleanText(og.ogSiteName ?? $('meta[name="application-name"]').first().attr("content"), 80),
    image,
    largeImage,
    favicon: pickFavicon($, pageUrl),
    themeColor: THEME_COLOR.test(themeColor) ? themeColor : null,
    author: author !== null && /^https?:\/\//.test(author) ? null : author,
    publishedAt: published !== null && !Number.isNaN(Date.parse(published)) ? new Date(published).toISOString() : null,
    type: cleanText(og.ogType, 40)?.toLowerCase() ?? null,
    oembed: absolute(oembedHref, pageUrl),
  };
}

/** The charset a page declares in its first bytes (`<meta charset>` or the http-equiv form). */
export function sniffCharset(head: Buffer): string | null {
  const text = head.subarray(0, 4096).toString("latin1");
  const direct = /<meta[^>]+charset\s*=\s*["']?\s*([\w-]+)/i.exec(text);
  return direct?.[1]?.toLowerCase() ?? null;
}

/** Decode HTML bytes with the header charset, else the declared one, else UTF-8. */
export function decodeHtml(body: Buffer, headerCharset: string | null): string {
  const label = headerCharset ?? sniffCharset(body) ?? "utf-8";
  try {
    return new TextDecoder(label, { fatal: false }).decode(body);
  } catch {
    return new TextDecoder("utf-8").decode(body);
  }
}
