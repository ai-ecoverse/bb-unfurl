// Turning a page's HTML into preview fields.
//
// A page says what it is in several vocabularies at once: OpenGraph and
// Twitter Card tags, JSON-LD, microdata, Dublin Core, plain HTML. All of them
// are read into one place and each field takes the first that has an answer,
// best kept first. No site is known here by name.
//
// The network is not ours: lib/net/safe-fetch.ts gets the page, and nothing in
// this file asks for anything.
import { load, type CheerioAPI } from "cheerio";
import { itemOf, type Item } from "./structured-data.js";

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
  /** A short fact of what it describes: a price, a day, a language. */
  detail: string | null;
  /** The page asks for a password. */
  asksPassword: boolean;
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
function pickFavicon($: CheerioAPI, base: string): string | null {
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

/** Every `<meta>` with a name, wherever it stands: the values of each name, in the page's order. */
function metaTags($: CheerioAPI): (...names: string[]) => string[] {
  const tags = new Map<string, string[]>();
  $("meta").each((_, element) => {
    const { property, name, itemprop, content, value } = element.attribs;
    const text = (content ?? value ?? "").trim();
    if (text === "") return;
    // Some pages put several names into one tag, and either attribute may hold them.
    for (const key of new Set(`${property ?? ""} ${name ?? ""} ${itemprop ? `itemprop:${itemprop}` : ""}`.toLowerCase().split(/\s+/))) {
      if (key !== "") tags.set(key, [...(tags.get(key) ?? []), text]);
    }
  });
  return (...names) => names.flatMap((name) => tags.get(name) ?? []);
}

/** Each `og:image` with the width, height and alt that follow it. */
function ogImages($: CheerioAPI): { url: string; width?: string; height?: string; alt?: string }[] {
  const images: { url: string; width?: string; height?: string; alt?: string }[] = [];
  $("meta").each((_, element) => {
    const name = (element.attribs.property ?? element.attribs.name ?? "").trim().toLowerCase();
    const text = (element.attribs.content ?? "").trim();
    const part = /^og:image(?::(url|secure_url|width|height|alt))?$/.exec(name);
    if (part === null || text === "") return;
    const last = images.at(-1);
    if (part[1] === undefined) images.push({ url: text });
    else if (part[1] === "url" || part[1] === "secure_url") {
      // The same picture once more, or the only word of it.
      if (last === undefined) images.push({ url: text });
    } else if (last !== undefined) last[part[1] as "width" | "height" | "alt"] ??= text;
  });
  return images;
}

const ASIDE = "nav, header, footer, aside, form, dialog, noscript, template, figure, [hidden], [aria-hidden=true], [role=navigation], [role=banner], [role=contentinfo], [role=dialog], [role=alert]";
/** Boxes beside the text, by their class or id. */
const NOTICE = /cookie|consent|gdpr|newsletter|breadcrumb|noscript|banner|disclaimer|alert|admonition|callout|\b(?:note|important|warning|caution|tip)\b/i;
const NOTICE_WORDS = /\b(?:uses?|accept|enable|requires?|about) (?:\w+ ){0,3}(?:cookies|javascript)\b/i;

/** The first paragraph that is about the page: whole sentences, not navigation or a notice. */
function firstParagraph($: CheerioAPI): string | null {
  const main = $("main, article, [role=main]").first();
  for (const scope of main.length > 0 ? [main, $("body")] : [$("body")]) {
    for (const element of scope.find("p").toArray().slice(0, 60)) {
      const p = $(element);
      if (p.closest(ASIDE).length > 0) continue;
      const around = p.parentsUntil("main, article, body").addBack().toArray();
      if (around.some((node) => NOTICE.test(`${$(node).attr("class") ?? ""} ${$(node).attr("id") ?? ""}`))) continue;
      const text = cleanText(p.text(), DESCRIPTION_MAX);
      if (text === null || text.length < 50 || !/[.!?:…。！？]/.test(text) || NOTICE_WORDS.test(text)) continue;
      if (p.find("a").text().length > text.length / 2) continue;
      return text;
    }
  }
  return null;
}

/** The oEmbed address in a `Link` header. */
export function oembedInHeader(link: string | string[] | undefined): string | null {
  for (const part of [link ?? []].flat().join(",").split(/,(?=\s*<)/)) {
    if (/;\s*type="?application\/json\+oembed/i.test(part)) return /<([^>]+)>/.exec(part)?.[1] ?? null;
  }
  return null;
}

/** Read preview fields from a page fetched from `pageUrl`. Never throws. */
export function parseHtml(html: string, pageUrl: string): PageMeta {
  const $ = load(html);
  const base = absolute($("base[href]").first().attr("href"), pageUrl) ?? pageUrl;
  const tags = metaTags($);
  const item: Item | null = itemOf($);
  const first = (max: number, ...values: (string | null | undefined)[]) => {
    for (const value of values) {
      const text = cleanText(value, max);
      if (text !== null) return text;
    }
    return null;
  };

  const ogUrl = absolute(tags("og:url")[0], base);
  const url = ogUrl !== null && sameSite(ogUrl, pageUrl) ? ogUrl : pageUrl;

  const [twitterWidth, twitterHeight] = [tags("twitter:image:width")[0], tags("twitter:image:height")[0]];
  const candidates = [
    ...ogImages($),
    ...tags("twitter:image", "twitter:image:src").map((image) => ({ url: image, width: twitterWidth, height: twitterHeight, alt: tags("twitter:image:alt")[0] })),
    ...(item?.images ?? []).map((image) => ({ url: image })),
    ...[$('link[rel~="image_src"]').attr("href"), ...tags("itemprop:image", "thumbnail")].map((image) => ({ url: image })),
  ] as { url: string | undefined; width?: string; height?: string; alt?: string }[];
  let image: PageImage | null = null;
  for (const candidate of candidates) {
    const src = absolute(candidate.url, base);
    if (src === null) continue;
    image = { url: src, width: dimension(candidate.width), height: dimension(candidate.height), alt: cleanText(candidate.alt, 200) };
    break;
  }

  const twitterCard = (tags("twitter:card")[0] ?? "").toLowerCase();
  const wide = image !== null && image.width !== null && image.height !== null && image.width >= 400 && image.width / image.height >= 1.3;
  const largeImage = image !== null && (twitterCard === "summary_large_image" || twitterCard === "player" || (twitterCard !== "summary" && wide));

  const title = first(
    TITLE_MAX,
    ...tags("og:title", "twitter:title"),
    // Pictures drawn in the page have titles, too.
    $("title").not("svg title").first().text(),
    ...tags("title"),
    item?.title,
    ...tags("dc.title", "dcterms.title", "citation_title", "itemprop:name"),
    $("h1").first().text(),
  );
  const isNew = (text: string | null) => text !== null && text.toLowerCase() !== title?.toLowerCase();
  const description =
    [...tags("og:description", "twitter:description", "description"), item?.description, ...tags("dc.description", "dcterms.description", "dcterms.abstract", "itemprop:description")]
      .map((text) => cleanText(text, DESCRIPTION_MAX))
      .find(isNew) ?? firstParagraph($);

  const themeColor = (tags("theme-color")[0] ?? "").trim();
  const author = [...tags("author", "article:author", "dc.creator", "dcterms.creator", "citation_author"), item?.author]
    .map((name) => cleanText(name, 120))
    .find((name) => name !== null && !/^https?:\/\//.test(name));
  const published = [...tags("article:published_time", "article:published"), item?.published, ...tags("dc.date", "dcterms.date", "dcterms.created", "date", "citation_publication_date", "itemprop:datepublished")].find(
    (date) => typeof date === "string" && Date.parse(date) > 0,
  );

  const siteName = first(80, ...tags("og:site_name", "application-name", "apple-mobile-web-app-title"), item?.site);

  return {
    url,
    title,
    description,
    siteName,
    image,
    largeImage,
    favicon: pickFavicon($, base),
    themeColor: THEME_COLOR.test(themeColor) ? themeColor : null,
    author: author === undefined || author?.toLowerCase() === siteName?.toLowerCase() ? null : author,
    publishedAt: published === undefined || published === null ? null : new Date(published).toISOString(),
    type: cleanText(tags("og:type")[0], 40)?.toLowerCase() ?? item?.kind ?? null,
    oembed: absolute($('link[type="application/json+oembed"]').first().attr("href"), base),
    detail: cleanText(item?.detail, 60),
    asksPassword: $('input[type="password" i]').length > 0,
  };
}

/**
 * Whether the start of a page already says all a card has room for. If not,
 * its body is worth reading: tags may stand there, or its own words.
 */
export function headIsEnough(head: string): boolean {
  const has = (name: string) => new RegExp(`<meta\\s[^>]*(?:property|name)\\s*=\\s*["']?${name}["'\\s]`, "i").test(head);
  return (has("og:title") || has("twitter:title") || /<title[^>]*>\s*[^<\s]/i.test(head)) && (has("og:description") || has("twitter:description") || has("description")) && (has("og:image(?::url|:secure_url)?") || has("twitter:image(?::src)?"));
}

/** The charset a page declares in its first bytes (`<meta charset>` or the http-equiv form). */
export function sniffCharset(head: Buffer): string | null {
  const text = head.subarray(0, 4096).toString("latin1");
  const direct = /<(?:meta|\?xml)[^>]+(?:charset|encoding)\s*=\s*["']?\s*([\w-]+)/i.exec(text);
  return direct?.[1]?.toLowerCase() ?? null;
}

/** Decode HTML bytes: the header's charset, else the declared one, else UTF-8, and Windows' own where that does not fit. */
export function decodeHtml(body: Buffer, headerCharset: string | null): string {
  const mark = body[0] === 0xff && body[1] === 0xfe ? "utf-16le" : body[0] === 0xfe && body[1] === 0xff ? "utf-16be" : body[0] === 0xef && body[1] === 0xbb && body[2] === 0xbf ? "utf-8" : null;
  const declared = sniffCharset(body);
  const labels = [mark ?? headerCharset, declared, "utf-8"].filter((label): label is string => label !== null);
  for (const label of labels) {
    try {
      // Read as a stream, so that a character cut off at the end is no mistake.
      return new TextDecoder(label, { fatal: true }).decode(body, { stream: true });
    } catch {
      // One broken character in a page of UTF-8 does not make it something else.
      if (!/^utf-?8$/i.test(label)) continue;
      const text = new TextDecoder("utf-8").decode(body, { stream: true });
      const broken = text.match(/\ufffd/g)?.length ?? 0;
      if ((text.match(/[^\u0000-\u007f\ufffd]/g)?.length ?? 0) > broken) return text;
    }
  }
  return new TextDecoder("windows-1252").decode(body);
}
