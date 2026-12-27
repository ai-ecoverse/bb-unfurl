// Posts on X, read the way X offers them to other sites: oEmbed.
//
// It needs no account and answers 404 or 403 for a post that is deleted or
// protected. X's own page shows a bot nothing but the word "X", and the
// endpoint behind embedded posts refuses this plugin's User-Agent, so neither
// is asked. That leaves out the account's picture and the photos; a post says
// that it has some. Links come as `t.co` stubs. t.co names the target in its
// redirect, which is read but not followed.
import { load } from "cheerio";
import type { Post } from "../contract.js";
import { DESCRIPTION_MAX, cleanText } from "./metadata.js";
import { emptyPreview, type StoredPreview } from "./preview.js";

const POST = /^https?:\/\/(?:(?:www|mobile|m)\.)?(?:twitter|x)\.com\/(?:i\/web|i|\w{1,20})\/status(?:es)?\/(\d{1,25})(?:[/?#]|$)/i;
const ATTACHED = /^https?:\/\/(?:(?:www|mobile|m)\.)?(?:twitter|x)\.com\/(?:i\/web|i|\w{1,20})\/status\/(\d{1,25})\/(photo|video)\//i;
const TEXT_MAX = 4_000;
/** Links of one post that are looked up. */
const LINKS_MAX = 6;

export const POST_ICON = "https://abs.twimg.com/favicons/twitter.3.ico";

/** The id of the post a URL shows, or null. */
export function postId(url: string): string | null {
  return POST.exec(url)?.[1] ?? null;
}

/** X's own pages other than posts show a bot, and a browser without an account, a login page. */
export function isX(url: string): boolean {
  return /^https?:\/\/(?:(?:www|mobile|m)\.)?(?:twitter|x)\.com(?:[/?#]|$)/i.test(url);
}

export function postRequestUrl(id: string): string {
  const url = new URL("https://publish.x.com/oembed");
  url.searchParams.set("url", `https://x.com/i/status/${id}`);
  url.searchParams.set("format", "json");
  url.searchParams.set("omit_script", "1");
  url.searchParams.set("hide_thread", "1");
  url.searchParams.set("dnt", "true");
  return url.toString();
}

export interface RawPost {
  name: string;
  handle: string | null;
  url: string | null;
  /** Its words in order; a link has where it goes. */
  parts: { text: string; href: string | null }[];
  publishedAt: string | null;
}

/** The parts of X's embed HTML: `<blockquote><p>words</p>— Name (@handle) <a>date</a></blockquote>`. */
export function parsePost(json: unknown): RawPost | null {
  if (typeof json !== "object" || json === null) return null;
  const answer = json as Record<string, unknown>;
  const name = cleanText(answer.author_name, 120);
  if (name === null || typeof answer.html !== "string") return null;
  const $ = load(answer.html.slice(0, 100_000));
  const body = $("blockquote > p").first();
  const parts: RawPost["parts"] = [];
  const walk = (nodes: ReturnType<typeof body.contents>) => {
    nodes.each((_, node) => {
      if (node.type === "text") parts.push({ text: node.data, href: null });
      else if (node.type === "tag" && node.name === "br") parts.push({ text: "\n", href: null });
      else if (node.type === "tag" && node.name === "a") parts.push({ text: $(node).text(), href: $(node).attr("href") ?? null });
      else if (node.type === "tag") walk($(node).contents());
    });
  };
  walk(body.contents());
  const handle = /^https?:\/\/(?:www\.)?(?:twitter|x)\.com\/(\w{1,20})\/?$/i.exec(String(answer.author_url ?? ""))?.[1];
  const when = Date.parse(`${$("blockquote > a").last().text().trim()} UTC`);
  return {
    name,
    handle: handle === undefined ? null : `@${handle}`,
    url: typeof answer.url === "string" && postId(answer.url) !== null ? answer.url : null,
    parts,
    publishedAt: Number.isNaN(when) ? null : new Date(when).toISOString(),
  };
}

/** A link as a person would write it: `example.com/guides/contrast`. */
export function readable(href: string): string {
  try {
    const url = new URL(href);
    const path = decodeURI(url.pathname).replace(/\/$/, "");
    const short = `${url.hostname.replace(/^www\./, "")}${path}`;
    return short.length > 48 ? `${short.slice(0, 47)}…` : short;
  } catch {
    return href;
  }
}

const isStub = (href: string) => /^https?:\/\/t\.co\/\w+$/i.test(href);

/** Tidied text, line breaks kept. */
function tidy(text: string): string {
  const clean = text
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f\u200b\u200e\u200f\u2028\u2029\ufeff]/g, " ")
    .replace(/ {2,}/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return clean.length > TEXT_MAX ? `${clean.slice(0, TEXT_MAX - 1)}…` : clean;
}

export interface PostSources {
  /** oEmbed's answer for a post; throws when there is none. */
  oembed: (id: string) => Promise<unknown>;
  /** Where a `t.co` link leads, without going there; null when it does not say. */
  target: (stub: string) => Promise<string | null>;
}

/** The words of a post with its stubs replaced, what it has attached, and which post it quotes. */
async function read(raw: RawPost, id: string, target: PostSources["target"]) {
  let media: Post["media"] = null;
  let quoted: string | null = null;
  const stubs = [...new Set(raw.parts.flatMap(({ href }) => (href !== null && isStub(href) ? [href] : [])))].slice(0, LINKS_MAX);
  const targets = new Map(await Promise.all(stubs.map(async (stub) => [stub, await target(stub).catch(() => null)] as const)));
  let text = "";
  for (const part of raw.parts) {
    if (part.href === null || !isStub(part.href)) {
      text += part.text;
      continue;
    }
    const to = targets.get(part.href) ?? null;
    const attached = to === null ? null : ATTACHED.exec(to);
    if (attached !== null && attached[1] === id) media = attached[2]!.toLowerCase() as "photo" | "video";
    else if (/^pic\.(?:twitter|x)\.com\//i.test(part.text)) media ??= "photo";
    else if (to === null) continue;
    else if (postId(to) !== null && postId(to) !== id) quoted = postId(to);
    else text += readable(to);
  }
  return { text: tidy(text), media, quoted };
}

/** The card for a post. Throws what `oembed` throws when there is no such post. */
export async function postPreview(url: string, id: string, sources: PostSources): Promise<StoredPreview | null> {
  const raw = parsePost(await sources.oembed(id));
  if (raw === null) return null;
  const { text, media, quoted } = await read(raw, id, sources.target);
  let quote: Post["quote"] = null;
  if (quoted !== null) {
    const other = await sources.oembed(quoted).then(parsePost, () => null);
    if (other !== null) quote = { name: other.name, handle: other.handle, text: (await read(other, quoted, sources.target)).text };
  }
  if (text === "" && media === null && quote === null) return null;
  return {
    ...emptyPreview(raw.url ?? url, raw.handle === null ? raw.name : `${raw.name} (${raw.handle})`),
    domain: "x.com",
    description: cleanText(text, DESCRIPTION_MAX),
    siteName: "X",
    author: raw.name,
    kind: "tweet",
    favicon: POST_ICON,
    publishedAt: raw.publishedAt,
    post: { name: raw.name, handle: raw.handle, text, media, quote },
  };
}
