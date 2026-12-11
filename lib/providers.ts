// Sites whose HTML says little to a bot, and what to ask instead.
//
// YouTube's watch page buries its meta tags behind half a megabyte of
// script, and Reddit answers bots with an empty shell: both have oEmbed.
// X serves OpenGraph to bots, with oEmbed as the fallback. npm's package
// pages sit behind a bot challenge, but the registry is an open JSON API.

export interface OembedProvider {
  name: string;
  match: RegExp;
  endpoint: string;
  /** Skip the page entirely and ask oEmbed first: the page never has usable tags. */
  first: boolean;
}

export const OEMBED_PROVIDERS: readonly OembedProvider[] = [
  {
    name: "YouTube",
    match: /^https?:\/\/(?:(?:www|m|music)\.)?(?:youtube\.com\/(?:watch\?|shorts\/|live\/|playlist\?|embed\/)|youtu\.be\/)/i,
    endpoint: "https://www.youtube.com/oembed",
    first: true,
  },
  {
    name: "Reddit",
    match: /^https?:\/\/(?:(?:www|old|new)\.)?reddit\.com\/r\/[^/]+\/comments\//i,
    endpoint: "https://www.reddit.com/oembed",
    first: true,
  },
  {
    name: "Vimeo",
    match: /^https?:\/\/(?:www\.|player\.)?vimeo\.com\/(?:video\/)?\d+/i,
    endpoint: "https://vimeo.com/api/oembed.json",
    first: true,
  },
  {
    name: "X",
    match: /^https?:\/\/(?:(?:www|mobile)\.)?(?:twitter|x)\.com\/\w+\/status(?:es)?\/\d+/i,
    endpoint: "https://publish.twitter.com/oembed",
    first: false,
  },
  {
    name: "Spotify",
    match: /^https?:\/\/open\.spotify\.com\/(?:track|album|playlist|episode|show|artist)\//i,
    endpoint: "https://open.spotify.com/oembed",
    first: true,
  },
  {
    name: "SoundCloud",
    match: /^https?:\/\/(?:www\.|m\.)?soundcloud\.com\/[^/]+\/[^/]+/i,
    endpoint: "https://soundcloud.com/oembed",
    first: false,
  },
  {
    name: "TikTok",
    match: /^https?:\/\/(?:www\.)?tiktok\.com\/@[^/]+\/video\/\d+/i,
    endpoint: "https://www.tiktok.com/oembed",
    first: true,
  },
];

export function oembedProviderFor(url: string): OembedProvider | null {
  return OEMBED_PROVIDERS.find((provider) => provider.match.test(url)) ?? null;
}

export function oembedRequestUrl(endpoint: string, pageUrl: string): string {
  const url = new URL(endpoint);
  url.searchParams.set("url", pageUrl);
  url.searchParams.set("format", "json");
  // X: no script tag, no conversation thread in the HTML we read text from.
  if (url.hostname === "publish.twitter.com") {
    url.searchParams.set("omit_script", "1");
    url.searchParams.set("hide_thread", "1");
    url.searchParams.set("dnt", "true");
  }
  return url.toString();
}

export interface OembedData {
  title: string | null;
  authorName: string | null;
  providerName: string | null;
  thumbnail: { url: string; width: number | null; height: number | null } | null;
  /** Plain text from the embed HTML (the tweet itself, for X). */
  text: string | null;
  type: string | null;
}

function str(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

function num(value: unknown): number | null {
  const number = typeof value === "number" ? value : typeof value === "string" ? Number(value) : Number.NaN;
  return Number.isFinite(number) && number > 0 ? Math.round(number) : null;
}

/** Text of the first <p> in an embed's HTML; entities decoded, tags dropped. */
export function embedText(html: string | null): string | null {
  if (html === null) return null;
  const paragraph = /<p[^>]*>([\s\S]*?)<\/p>/i.exec(html)?.[1];
  if (paragraph === undefined) return null;
  const text = paragraph
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<[^>]+>/g, "")
    .replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp|mdash|ndash|hellip);/gi, (_, entity: string) => {
      const lower = entity.toLowerCase();
      if (lower.startsWith("#x")) return String.fromCodePoint(Number.parseInt(lower.slice(2), 16));
      if (lower.startsWith("#")) return String.fromCodePoint(Number.parseInt(lower.slice(1), 10));
      return (
        { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", mdash: "—", ndash: "–", hellip: "…" } as Record<
          string,
          string
        >
      )[lower]!;
    })
    .replace(/\s+/g, " ")
    .trim();
  return text === "" ? null : text;
}

export function parseOembed(json: unknown, base: string): OembedData | null {
  if (typeof json !== "object" || json === null) return null;
  const record = json as Record<string, unknown>;
  const thumbnailUrl = str(record.thumbnail_url);
  let thumbnail: OembedData["thumbnail"] = null;
  if (thumbnailUrl !== null) {
    try {
      const resolved = new URL(thumbnailUrl, base);
      if (resolved.protocol === "https:" || resolved.protocol === "http:") {
        thumbnail = { url: resolved.toString(), width: num(record.thumbnail_width), height: num(record.thumbnail_height) };
      }
    } catch {
      thumbnail = null;
    }
  }
  const data: OembedData = {
    title: str(record.title),
    authorName: str(record.author_name),
    providerName: str(record.provider_name),
    thumbnail,
    text: embedText(str(record.html)),
    type: str(record.type),
  };
  return data.title === null && data.text === null && data.thumbnail === null ? null : data;
}

// ---------------------------------------------------------------------------
// npm

const NPM_PACKAGE = /^https?:\/\/(?:www\.)?npmjs\.com\/package\/((?:@[\w.-]+\/)?[\w.-]+)(?:\/v\/([\w.+-]+))?\/?(?:[?#]|$)/i;

export function npmPackageFor(url: string): { name: string; version: string | null } | null {
  const match = NPM_PACKAGE.exec(url);
  if (match === null) return null;
  return { name: decodeURIComponent(match[1]!), version: match[2] ?? null };
}

export function npmRegistryUrl(pkg: { name: string; version: string | null }): string {
  const name = pkg.name.split("/").map(encodeURIComponent).join("/").replace(/^%40/, "@");
  return `https://registry.npmjs.org/${name}/${encodeURIComponent(pkg.version ?? "latest")}`;
}

export interface NpmData {
  name: string;
  version: string | null;
  description: string | null;
  author: string | null;
}

export function parseNpm(json: unknown): NpmData | null {
  if (typeof json !== "object" || json === null) return null;
  const record = json as Record<string, unknown>;
  const name = str(record.name);
  if (name === null) return null;
  const author = record.author;
  return {
    name,
    version: str(record.version),
    description: str(record.description),
    author:
      typeof author === "string"
        ? author.replace(/\s*[<(].*$/, "") || null
        : typeof author === "object" && author !== null
          ? str((author as Record<string, unknown>).name)
          : null,
  };
}
