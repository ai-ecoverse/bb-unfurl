// Preview images, served from bb's own origin.
//
// Cards never hot-link: the browser asks this plugin's HTTP route, which
// fetches the image with the same SSRF guard as pages, checks it really is an
// image, caches it, and serves it with headers that keep it inert. That is
// what makes previews work through bb connect and on an iPhone: the page
// loads only same-origin images, so no mixed content, no third-party cookies
// or referrers, and no hotlink protection to trip.
//
// The route only serves URLs this server signed (HMAC over the source URL),
// so it is not an open proxy for anyone who can reach bb.
import { createHmac, timingSafeEqual } from "node:crypto";
import type { UnfurlCache } from "./cache.js";
import { FetchRefused, safeFetch, type SafeFetchOptions } from "./net/safe-fetch.js";

export const IMAGE_MAX_BYTES = 5 * 1024 * 1024;
const IMAGE_ACCEPT = "image/avif,image/webp,image/png,image/jpeg,image/gif,image/svg+xml,image/x-icon,image/*;q=0.8";
const DAY = 24 * 60 * 60 * 1000;

/** The real type of an image from its first bytes; null when it is not one we serve. */
export function sniffImage(bytes: Buffer): string | null {
  if (bytes.length < 4) return null;
  if (bytes[0] === 0x89 && bytes.subarray(1, 4).toString("latin1") === "PNG") return "image/png";
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes.subarray(0, 4).toString("latin1") === "GIF8") return "image/gif";
  if (bytes.subarray(0, 4).toString("latin1") === "RIFF" && bytes.subarray(8, 12).toString("latin1") === "WEBP") return "image/webp";
  if (bytes.subarray(4, 8).toString("latin1") === "ftyp") {
    const brand = bytes.subarray(8, 12).toString("latin1");
    if (brand === "avif" || brand === "avis") return "image/avif";
    return null;
  }
  if (bytes[0] === 0 && bytes[1] === 0 && (bytes[2] === 1 || bytes[2] === 2) && bytes[3] === 0) return "image/x-icon";
  if (bytes.subarray(0, 2).toString("latin1") === "BM") return "image/bmp";
  const head = bytes.subarray(0, 1024).toString("utf8").replace(/^\ufeff/, "").trimStart();
  if (/^(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*(<!doctype svg[^>]*>\s*)?<svg[\s>]/i.test(head)) return "image/svg+xml";
  return null;
}

function b64url(value: string | Buffer): string {
  return Buffer.from(value).toString("base64url");
}

export interface ImageProxyOptions {
  /** HMAC key, stable across restarts. */
  key: Buffer;
  /** `/api/v1/plugins/<id>/http/img`. */
  routePath: string;
  cache: UnfurlCache<unknown>;
  net?: Pick<SafeFetchOptions, "resolve" | "allowAddress" | "allowedPorts" | "userAgent" | "transport">;
  ttlMs?: number;
}

export class ImageProxy {
  private readonly inflight = new Map<string, Promise<{ contentType: string; bytes: Buffer } | null>>();

  constructor(private readonly options: ImageProxyOptions) {}

  private signature(url: string): string {
    return createHmac("sha256", this.options.key).update(url).digest("base64url").slice(0, 32);
  }

  /** The same-origin URL the card loads `url` from. */
  src(url: string): string {
    return `${this.options.routePath}?u=${b64url(url)}&s=${this.signature(url)}`;
  }

  /** The source URL of a signed request, or null when the signature does not match. */
  verify(u: string | null | undefined, s: string | null | undefined): string | null {
    if (typeof u !== "string" || typeof s !== "string" || u.length > 8192) return null;
    let url: string;
    try {
      url = Buffer.from(u, "base64url").toString("utf8");
    } catch {
      return null;
    }
    const expected = Buffer.from(this.signature(url));
    const given = Buffer.from(s);
    return expected.length === given.length && timingSafeEqual(expected, given) ? url : null;
  }

  /** Fetch (or read from the cache) the image at a verified URL. Null when it is not an image we serve. */
  async load(url: string): Promise<{ contentType: string; bytes: Buffer } | null> {
    const key = `img:${url}`;
    const cached = this.options.cache.image(key);
    if (cached !== null) {
      return cached.ok && cached.bytes !== null && cached.contentType !== null
        ? { contentType: cached.contentType, bytes: cached.bytes }
        : null;
    }
    const running = this.inflight.get(key);
    if (running !== undefined) return running;
    const work = this.fetchImage(url)
      .then((image) => {
        this.options.cache.storeImage(key, image === null ? { ok: false } : { ok: true, ...image }, image === null ? DAY / 4 : (this.options.ttlMs ?? 7 * DAY));
        return image;
      })
      .finally(() => this.inflight.delete(key));
    this.inflight.set(key, work);
    return work;
  }

  private async fetchImage(url: string): Promise<{ contentType: string; bytes: Buffer } | null> {
    try {
      const response = await safeFetch(url, {
        accept: IMAGE_ACCEPT,
        maxBytes: IMAGE_MAX_BYTES,
        refuseOversize: true,
        timeoutMs: 10_000,
        maxRedirects: 5,
        wantBody: (_type, status) => status >= 200 && status < 300,
        ...this.options.net,
      });
      if (response.status < 200 || response.status >= 300) return null;
      const contentType = sniffImage(response.body);
      return contentType === null ? null : { contentType, bytes: response.body };
    } catch (error) {
      if (error instanceof FetchRefused) return null;
      return null;
    }
  }

  /** The HTTP response for a request to the image route. */
  async respond(requestUrl: string): Promise<Response> {
    const params = new URL(requestUrl, "http://local").searchParams;
    const url = this.verify(params.get("u"), params.get("s"));
    if (url === null) return new Response("bad signature", { status: 403, headers: { "cache-control": "no-store" } });
    const image = await this.load(url);
    if (image === null) {
      return new Response("no image", { status: 404, headers: { "cache-control": "private, max-age=3600" } });
    }
    return new Response(new Uint8Array(image.bytes), {
      status: 200,
      headers: {
        "content-type": image.contentType,
        "content-length": String(image.bytes.length),
        "cache-control": "private, max-age=604800, immutable",
        "x-content-type-options": "nosniff",
        // An SVG opened on its own must not run script on bb's origin.
        "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
        "referrer-policy": "no-referrer",
      },
    });
  }
}
