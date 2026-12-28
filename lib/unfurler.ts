// From a URL to a preview: policy, cache, the network, the parsers.
import type { Preview } from "../contract.js";
import { UnfurlCache } from "./cache.js";
import { decodeHtml, headIsEnough, oembedInHeader, parseHtml, cleanText, TITLE_MAX, DESCRIPTION_MAX, type PageMeta } from "./metadata.js";
import { STANDARD_PICTURES, appleDocsUrl, parseAppleDocs } from "./apple-docs.js";
import { GhUnavailable, type GithubCards } from "./github-facts.js";
import { githubKey, githubRef, type GithubRef } from "./github-ref.js";
import { FetchRefused, safeFetch, type SafeFetchOptions } from "./net/safe-fetch.js";
import {
  npmPackageFor,
  npmRegistryUrl,
  oembedProviderFor,
  oembedRequestUrl,
  parseNpm,
  parseOembed,
  type OembedData,
} from "./providers.js";
import { domainOf, emptyPreview, type StoredPreview, type TimedPreview } from "./preview.js";
import { isX, postId, postPreview, postRequestUrl } from "./tweets.js";
import { MANIFESTS, asksToSignIn, isBotWall, parseManifest, signInPreview, type Site } from "./sign-in.js";
import { checkUrl, type PolicyOptions } from "./url-policy.js";

export type { StoredPreview };

export type UnfurlOutcome = { ok: true; preview: StoredPreview } | { ok: false; reason: string };

export type NetSeams = Pick<SafeFetchOptions, "resolve" | "allowAddress" | "allowedPorts" | "userAgent" | "transport">;
type Net = NetSeams;

export interface UnfurlerOptions {
  cache: UnfurlCache<StoredPreview>;
  /** Successful previews live this long. */
  ttlMs: number;
  /** Network seams for tests. */
  net?: Net;
  log?: (message: string) => void;
  /** Facts about GitHub links; null, or none, reads their pages like any other. */
  github?: () => GithubCards | null;
  /** What is already known of a GitHub link when GitHub cannot be asked. */
  githubKnown?: (ref: GithubRef) => Promise<StoredPreview | null>;
  /** Page deadline; oEmbed and registry calls get the same. */
  timeoutMs?: number;
}

const HTML_ACCEPT = "text/html,application/xhtml+xml;q=0.9,*/*;q=0.5";
const HTML_MAX_BYTES = 1_500_000;
const JSON_MAX_BYTES = 512_000;
const HEAD_END = /<\/head\s*>|<body[\s>]/i;
/** How long to go on reading a page whose head says too little. */
const BODY_MS = 2_500;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** A GitHub card, or none, from elsewhere while `gh` cannot be asked. */
const UNASKED_MS = 5 * MINUTE;
/** Pages that change all the time are asked again after this at the earliest. */
const SHORTEST_MS = 10 * MINUTE;

/** How long a page lets its preview be kept, from its `Cache-Control`; null when it does not say. */
export function pageTtl(cacheControl: string | undefined): number | null {
  if (cacheControl === undefined) return null;
  if (/(?:^|[\s,])no-store(?:$|[\s,])/i.test(cacheControl)) return SHORTEST_MS;
  const seconds = /(?:^|[\s,])max-age\s*=\s*"?(\d+)/i.exec(cacheControl)?.[1];
  return seconds === undefined ? null : Math.max(SHORTEST_MS, Number(seconds) * 1000);
}

/** How long to remember that a URL has no preview. Pages that will never work are asked rarely. */
export function failureTtl(reason: string): number {
  if (reason === "post-unavailable" || reason === "timeout" || reason === "network" || reason === "dns" || /^http-(408|425|429|5\d\d)$/.test(reason)) {
    return 15 * MINUTE;
  }
  return 24 * HOUR;
}

function isHtml(type: string): boolean {
  return type === "text/html" || type === "application/xhtml+xml" || type === "";
}

function fileName(url: string): string {
  try {
    const last = new URL(url).pathname.split("/").filter(Boolean).pop() ?? "";
    return decodeURIComponent(last) || new URL(url).hostname;
  } catch {
    return url;
  }
}

/** A picture named after its place in the page (`og-image.png`), not after what it shows. */
const NAMED_FOR_USE = /^(?:(?:og|open-?graph|social|share|twitter|facebook|fb|meta)[-_]?)+(?:image|img|card|preview|banner|thumbnail)?\d*\.(?:png|jpe?g|webp|gif)$/i;
const NAMED_FOR_SITE = /(?:^|[^A-Za-z])logos?(?![a-z])|Logos?(?![a-z])|favicon|placeholder|apple-touch|android-chrome|(?:^|[-_])icon(?:[-_.]|$)|(?:^|[-_])default[-_]|[-_]default\./;

/**
 * Whether a picture is a sign of the site rather than of the page, as far as
 * one page tells: a drawing, something small, a file whose name says so, or
 * one named for its use that does not lie with the page. The rest is learned
 * as more pages of the site come by (`withOwnPicture`).
 */
function isEmblem(image: NonNullable<PageMeta["image"]>, pageUrl: string): boolean {
  const { pathname } = new URL(image.url);
  if (/\.(?:svg|ico)$/i.test(pathname)) return true;
  if (image.width !== null && image.height !== null && Math.max(image.width, image.height) < 200) return true;
  const page = new URL(pageUrl).pathname.replace(/\/$/, "");
  if (page === "") return false;
  const [file = "", folder = "", ...above] = pathname.split("/").reverse();
  if (NAMED_FOR_SITE.test(file)) return true;
  return NAMED_FOR_USE.test(file) && !/\d/.test(folder) && [folder, ...above].reverse().join("/") !== page;
}

function kindFor(meta: PageMeta, url: string): Preview["kind"] {
  const type = meta.type ?? "";
  if (type.startsWith("video")) return "video";
  if (type === "article" || type.startsWith("article")) return "article";
  if (/^https?:\/\/(?:www\.)?github\.com\/[^/]+\/[^/]+\/?$/i.test(url)) return "repository";
  return "page";
}

export class Unfurler {
  private readonly inflight = new Map<string, Promise<UnfurlOutcome>>();
  private readonly timeoutMs: number;

  constructor(private readonly options: UnfurlerOptions) {
    this.timeoutMs = options.timeoutMs ?? 8_000;
  }

  /** The preview for `href`, from the cache or the network. Never throws. */
  async unfurl(href: string, policy: PolicyOptions = {}): Promise<UnfurlOutcome> {
    const verdict = checkUrl(href, { allowedPorts: this.options.net?.allowedPorts, ...policy });
    if (!verdict.ok) return { ok: false, reason: verdict.reason };
    const ref = this.options.github?.() == null ? null : githubRef(verdict.url);
    const key = ref === null ? verdict.key : githubKey(ref);
    const cached = this.options.cache.preview(key);
    if (cached !== null) return cached.ok ? this.withOwnPicture(key, cached.data) : { ok: false, reason: cached.reason };
    const running = this.inflight.get(key);
    if (running !== undefined) return running;
    let ttlMs: number | null = null;
    const work = (ref === null ? Promise.resolve({ asked: true, timed: null }) : this.facts(ref))
      .then(async ({ asked, timed }): Promise<UnfurlOutcome> => {
        if (!asked) ttlMs = UNASKED_MS;
        if (timed === null) {
          const { ttlMs: ofPage, ...outcome } = await this.resolve(verdict.url);
          if (!outcome.ok || ofPage === undefined || ofPage === null || ofPage >= this.options.ttlMs) return outcome;
          ttlMs = Math.min(ttlMs ?? ofPage, ofPage);
          return { ok: true, preview: { ...outcome.preview, refreshAfter: Math.round(ofPage / 1000) } };
        }
        ttlMs = timed.ttlMs;
        return { ok: true, preview: timed.preview };
      })
      .catch((error: unknown): UnfurlOutcome => {
        if (error instanceof FetchRefused) return { ok: false, reason: error.code };
        this.options.log?.(`unfurl ${verdict.url} failed: ${error instanceof Error ? error.message : String(error)}`);
        return { ok: false, reason: "error" };
      })
      .then((outcome) => {
        this.options.cache.storePreview(
          key,
          outcome.ok ? { ok: true, data: outcome.preview } : { ok: false, reason: outcome.reason },
          ttlMs ?? (outcome.ok ? this.options.ttlMs : failureTtl(outcome.reason)),
        );
        return outcome.ok ? this.withOwnPicture(key, outcome.preview) : outcome;
      })
      .finally(() => this.inflight.delete(key));
    this.inflight.set(key, work);
    return work;
  }

  /**
   * Leaves out a picture that another page of another title has, too: it is
   * the site's, and says nothing about this page. What is known of that grows
   * with every page, so it is asked each time and not kept with the preview.
   */
  private withOwnPicture(key: string, preview: StoredPreview): UnfurlOutcome {
    const ofPage = preview.kind === "page" || preview.kind === "article" || preview.kind === "video";
    // The site's picture is right for its first page.
    if (preview.image === null || !ofPage || new URL(key).pathname === "/") return { ok: true, preview };
    if (!this.options.cache.isSharedPicture(preview.image.src, key, preview.title)) return { ok: true, preview };
    return { ok: true, preview: { ...preview, image: null, largeImage: false } };
  }

  /** Forget a GitHub link, e.g. after a quick action asked the agent to change it. */
  forget(ref: GithubRef): void {
    this.options.cache.dropPreview(githubKey(ref));
  }

  /** `asked` is false when GitHub could not be: what comes instead is only good for a few minutes. */
  private async facts(ref: GithubRef): Promise<{ asked: boolean; timed: TimedPreview | null }> {
    try {
      return { asked: true, timed: (await this.options.github?.()?.preview(ref)) ?? null };
    } catch (error) {
      if (!(error instanceof GhUnavailable)) throw error;
      const known = (await this.options.githubKnown?.(ref).catch(() => null)) ?? null;
      return { asked: false, timed: known === null ? null : { preview: known, ttlMs: UNASKED_MS } };
    }
  }

  private async post(url: string, id: string): Promise<UnfurlOutcome> {
    let status = 0;
    try {
      const preview = await postPreview(url, id, {
        oembed: async (which) => {
          const response = await this.fetch(postRequestUrl(which), { accept: "application/json", maxBytes: JSON_MAX_BYTES });
          if (which === id) status = response.status;
          if (response.status !== 200) throw new FetchRefused("network", `http-${response.status}`);
          return JSON.parse(response.body.toString("utf8")) as unknown;
        },
        target: async (stub) => {
          const response = await this.fetch(stub.replace(/^http:/i, "https:"), { accept: HTML_ACCEPT, maxBytes: 1, maxRedirects: 0, stopAtRedirect: true });
          return response.redirects[0] ?? null;
        },
      });
      if (preview !== null) return { ok: true, preview };
    } catch {
      // Deleted or protected; anything else may pass.
    }
    return { ok: false, reason: [403, 404, 410].includes(status) ? "post-gone" : "post-unavailable" };
  }

  private fetch(url: string, options: Omit<SafeFetchOptions, keyof Net | "timeoutMs" | "maxRedirects"> & { maxRedirects?: number }) {
    return safeFetch(url, { timeoutMs: this.timeoutMs, maxRedirects: 5, ...this.options.net, ...options });
  }

  /** A page behind a sign-in: the site's name and icon where it tells them to everyone, else no card. */
  private async signIn(url: string, own: Site | null): Promise<UnfurlOutcome & { ttlMs?: number }> {
    // Only for an hour: the site may let the plugin in by then.
    if (own !== null) return { ok: true, preview: signInPreview(url, own), ttlMs: HOUR };
    const { origin } = new URL(url);
    const key = `site:${origin}`;
    const known = this.options.cache.preview(key);
    let site: Site | null = known?.ok ? { name: known.data.title, icon: known.data.favicon, themeColor: known.data.themeColor } : null;
    if (known === null) {
      for (const path of MANIFESTS) {
        site = await this.json(origin + path, 0).then((json) => parseManifest(json, origin + path), () => null);
        if (site !== null) break;
      }
      this.options.cache.storePreview(
        key,
        site === null ? { ok: false, reason: "no-metadata" } : { ok: true, data: { ...emptyPreview(origin, site.name), favicon: site.icon, themeColor: site.themeColor } },
        24 * HOUR,
      );
    }
    return site === null ? { ok: false, reason: "login-wall" } : { ok: true, preview: signInPreview(url, site), ttlMs: HOUR };
  }

  private async json(url: string, maxRedirects = 5): Promise<unknown> {
    const response = await this.fetch(url, {
      accept: "application/json",
      maxBytes: JSON_MAX_BYTES,
      maxRedirects,
      refuseOversize: true,
      wantBody: (_type, status) => status >= 200 && status < 300,
    });
    if (response.status < 200 || response.status >= 300) throw new FetchRefused("network", `http-${response.status}`);
    return JSON.parse(response.body.toString("utf8"));
  }

  private async oembed(endpoint: string, pageUrl: string): Promise<OembedData | null> {
    try {
      return parseOembed(await this.json(oembedRequestUrl(endpoint, pageUrl)), endpoint);
    } catch {
      return null;
    }
  }

  private async discovered(href: string): Promise<OembedData | null> {
    try {
      return parseOembed(await this.json(href), href);
    } catch {
      return null;
    }
  }

  private async resolve(url: string): Promise<UnfurlOutcome & { ttlMs?: number | null }> {
    const npm = npmPackageFor(url);
    if (npm !== null) {
      const preview = await this.npm(url, npm).catch(() => null);
      if (preview !== null) return { ok: true, preview };
    }

    const post = postId(url);
    if (post !== null) return this.post(url, post);

    const docs = appleDocsUrl(url);
    if (docs !== null) {
      const preview = await this.json(docs).then((json) => parseAppleDocs(url, json), () => null);
      if (preview !== null) return { ok: true, preview };
    }

    const provider = oembedProviderFor(url);
    if (provider?.first) {
      const data = await this.oembed(provider.endpoint, url);
      if (data !== null) return { ok: true, preview: this.fromOembed(url, data, provider.name) };
    }

    let headEnded: number | null = null;
    const response = await this.fetch(url, {
      accept: HTML_ACCEPT,
      maxBytes: HTML_MAX_BYTES,
      enough: (recent, all) => {
        if (headEnded === null && HEAD_END.test(recent.toString("latin1"))) {
          headEnded = Date.now();
          return headIsEnough(all().toString("latin1"));
        }
        return headEnded !== null && Date.now() - headEnded > BODY_MS;
      },
      wantBody: (type, status) => status >= 200 && status < 300 && isHtml(type),
    });
    if (response.status < 200 || response.status >= 300) {
      if (asksToSignIn(url, response, null)) return this.signIn(url, null);
      // A page that blocks bots may still have oEmbed.
      if (provider !== null && !provider.first) {
        const data = await this.oembed(provider.endpoint, url);
        if (data !== null) return { ok: true, preview: this.fromOembed(url, data, provider.name) };
      }
      return { ok: false, reason: `http-${response.status}` };
    }

    const type = response.contentType;
    if (type.startsWith("image/")) {
      return {
        ok: true,
        preview: {
          ...emptyPreview(response.url, fileName(response.url)),
          kind: "image",
          image: { src: response.url, width: null, height: null, alt: null },
          largeImage: true,
          fileSize: response.declaredLength,
          mediaType: type,
        },
      };
    }
    if (type === "application/pdf") {
      return {
        ok: true,
        preview: {
          ...emptyPreview(response.url, fileName(response.url)),
          kind: "file",
          fileSize: response.declaredLength,
          mediaType: type,
        },
      };
    }
    if (!isHtml(type)) return { ok: false, reason: "not-html" };

    const html = decodeHtml(response.body, response.charset);
    const meta = parseHtml(html, response.url);
    meta.oembed ??= oembedInHeader(response.headers.link);
    if (isBotWall(meta.title) || (isX(response.url) && (meta.title === null || meta.title === "X"))) return { ok: false, reason: "login-wall" };
    if (asksToSignIn(url, response, meta)) {
      const isOwn = meta.siteName !== null && new URL(response.url).hostname === new URL(url).hostname;
      return this.signIn(url, isOwn ? { name: meta.siteName!, icon: meta.favicon, themeColor: meta.themeColor } : null);
    }

    if (meta.image !== null && (STANDARD_PICTURES.test(meta.image.url) || isEmblem(meta.image, response.url))) meta.image = null;

    let extra: OembedData | null = null;
    const thin = meta.image === null || meta.description === null;
    if (thin && meta.oembed !== null) extra = await this.discovered(meta.oembed);
    if (extra === null && thin && provider !== null && !provider.first) extra = await this.oembed(provider.endpoint, url);

    const title = meta.title ?? cleanText(extra?.title, TITLE_MAX);
    if (title === null) return { ok: false, reason: "no-metadata" };
    const image = meta.image ?? (extra?.thumbnail ? { ...extra.thumbnail, alt: null } : null);
    return {
      ok: true,
      ttlMs: pageTtl(response.headers["cache-control"]),
      preview: {
        url: meta.url,
        domain: domainOf(meta.url),
        title,
        description: meta.description ?? cleanText(extra?.text, DESCRIPTION_MAX),
        siteName: meta.siteName ?? cleanText(extra?.providerName, 80),
        author: meta.author ?? cleanText(extra?.authorName, 120),
        kind: kindFor(meta, meta.url),
        image: image === null ? null : { src: image.url, width: image.width, height: image.height, alt: image.alt },
        largeImage: meta.image !== null ? meta.largeImage : image !== null,
        favicon: meta.favicon,
        themeColor: meta.themeColor,
        publishedAt: meta.publishedAt,
        fileSize: null,
        mediaType: null,
        detail: meta.detail,
      },
    };
  }

  private fromOembed(url: string, data: OembedData, providerName: string): StoredPreview {
    const title = cleanText(data.title, TITLE_MAX) ?? cleanText(data.text, TITLE_MAX) ?? fileName(url);
    const origin = new URL(url).origin;
    return {
      ...emptyPreview(url, title),
      description: data.title !== null ? cleanText(data.text, DESCRIPTION_MAX) : null,
      siteName: cleanText(data.providerName, 80) ?? providerName,
      author: cleanText(data.authorName, 120),
      kind: data.type === "video" ? "video" : providerName === "Reddit" ? "post" : "page",
      image: data.thumbnail ? { src: data.thumbnail.url, width: data.thumbnail.width, height: data.thumbnail.height, alt: null } : null,
      largeImage: data.thumbnail !== null,
      favicon: `${origin}/favicon.ico`,
    };
  }

  private async npm(url: string, pkg: { name: string; version: string | null }): Promise<StoredPreview | null> {
    const data = parseNpm(await this.json(npmRegistryUrl(pkg)));
    if (data === null) return null;
    return {
      ...emptyPreview(url, data.name),
      description: cleanText(data.description, DESCRIPTION_MAX),
      siteName: "npm",
      author: cleanText(data.author, 120),
      kind: "package",
      // The package page's own icon sits behind the same bot wall.
      favicon: "https://static-production.npmjs.com/b0f1a8318363185cc2ea6a40ac23eeb2.png",
      detail: data.version === null ? null : `v${data.version}`,
    };
  }
}
