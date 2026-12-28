// An HTTP client that refuses to reach anything but the public internet.
//
// Every hop is checked: the scheme, the port, an IP literal host, and every
// address DNS returns, inside the lookup the socket actually connects with,
// so a name cannot resolve to a public address for the check and a private
// one for the connection. Redirects are followed by hand, so each Location
// goes through the same checks. Bodies are capped after decompression, the
// whole exchange has one deadline, and nothing is sent but a polite
// User-Agent and Accept headers (no cookies, no credentials).
import dns from "node:dns";
import http from "node:http";
import https from "node:https";
import type { LookupFunction } from "node:net";
import { Readable } from "node:stream";
import zlib from "node:zlib";
import { isIpLiteral, isPublicAddress } from "./ip.js";
import { ALLOWED_PORTS } from "../url-policy.js";

/** Sites may allow this by name: its second half is what they look for, so it stays as it is. */
export const USER_AGENT =
  "Mozilla/5.0 (compatible; bb-unfurl/0.2; +https://github.com/ai-ecoverse/bb-unfurl) (DoubbleVision Unfurler +https://github.com/trieloff/bb)";

export type FetchErrorCode =
  | "blocked-scheme"
  | "blocked-port"
  | "blocked-address"
  | "dns"
  | "too-many-redirects"
  | "too-large"
  | "timeout"
  | "network"
  | "bad-redirect";

export class FetchRefused extends Error {
  constructor(
    readonly code: FetchErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "FetchRefused";
  }
}

export interface ResolvedAddress {
  address: string;
  family: 4 | 6;
}

export interface SafeFetchOptions {
  /** Decompressed bytes to keep; the rest is cut off (`truncated`) or refused (`refuseOversize`). */
  maxBytes: number;
  /** Deadline for the whole exchange, redirects included. */
  timeoutMs: number;
  maxRedirects: number;
  accept: string;
  userAgent?: string;
  signal?: AbortSignal;
  /** Refuse instead of truncating a body larger than `maxBytes` (images). */
  refuseOversize?: boolean;
  /**
   * Stop reading once this returns true for the newest bytes (`</head>`
   * seen). It receives each chunk with the previous chunk's last 64 bytes in
   * front, so a marker split across chunks is still found; `all` is
   * everything so far. A body that may be cut short this way is also kept as
   * far as it came when the time is up.
   */
  enough?: (recent: Buffer, all: () => Buffer) => boolean;
  /** Return a redirect instead of following it: `redirects` has where it leads. */
  stopAtRedirect?: boolean;
  /** Whether to download the body for this media type; false returns after the headers. */
  wantBody?: (contentType: string, status: number) => boolean;
  // Test seams; production uses the defaults.
  resolve?: (hostname: string) => Promise<ResolvedAddress[]>;
  allowAddress?: (address: string) => boolean;
  allowedPorts?: ReadonlySet<number>;
  /** Where to actually connect for a URL (tests: a local server). The URL keeps its meaning for redirects and results. */
  transport?: (url: URL) => URL;
}

export interface SafeResponse {
  /** The URL that answered, after redirects. */
  url: string;
  status: number;
  headers: http.IncomingHttpHeaders;
  /** Lower-case media type without parameters, "" when absent. */
  contentType: string;
  charset: string | null;
  body: Buffer;
  truncated: boolean;
  /** Content-Length the server announced, when it did. */
  declaredLength: number | null;
  redirects: string[];
}

const REDIRECTS = new Set([301, 302, 303, 307, 308]);

function defaultResolve(hostname: string): Promise<ResolvedAddress[]> {
  return new Promise((resolve, reject) => {
    dns.lookup(hostname, { all: true, verbatim: true }, (error, addresses) => {
      if (error) reject(error);
      else resolve(addresses.map((entry) => ({ address: entry.address, family: entry.family === 6 ? 6 : 4 })));
    });
  });
}

/** The lookup the socket uses: resolves, then refuses if any answer is not public. */
function guardedLookup(
  resolve: (hostname: string) => Promise<ResolvedAddress[]>,
  allow: (address: string) => boolean,
): LookupFunction {
  return ((hostname: string, options: dns.LookupOptions, callback: (...args: unknown[]) => void) => {
    resolve(hostname).then(
      (addresses) => {
        if (addresses.length === 0) {
          callback(Object.assign(new Error(`${hostname} has no addresses`), { code: "ENOTFOUND" }));
          return;
        }
        const blocked = addresses.find((entry) => !allow(entry.address));
        if (blocked !== undefined) {
          callback(
            Object.assign(new Error(`${hostname} resolves to a non-public address (${blocked.address})`), {
              code: "EBLOCKED",
            }),
          );
          return;
        }
        const family = options.family === 4 || options.family === 6 ? options.family : 0;
        const usable = addresses.filter((entry) => family === 0 || entry.family === family);
        if (usable.length === 0) {
          callback(Object.assign(new Error(`${hostname} has no IPv${family} address`), { code: "ENOTFOUND" }));
          return;
        }
        if (options.all) callback(null, usable);
        else callback(null, usable[0]!.address, usable[0]!.family);
      },
      (error: unknown) => callback(error),
    );
  }) as LookupFunction;
}

function checkTarget(url: URL, options: SafeFetchOptions): void {
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new FetchRefused("blocked-scheme", `refusing ${url.protocol} URL`);
  }
  const port = url.port === "" ? (url.protocol === "https:" ? 443 : 80) : Number(url.port);
  if (!(options.allowedPorts ?? ALLOWED_PORTS).has(port)) {
    throw new FetchRefused("blocked-port", `refusing port ${port}`);
  }
  const host = url.hostname.replace(/^\[|\]$/g, "");
  // The lookup never runs for an IP literal, so check it here.
  if (isIpLiteral(host) && !(options.allowAddress ?? isPublicAddress)(host)) {
    throw new FetchRefused("blocked-address", `refusing non-public address ${host}`);
  }
  if (url.username !== "" || url.password !== "") {
    throw new FetchRefused("blocked-address", "refusing a URL with credentials");
  }
}

function decoder(encoding: string | undefined): NodeJS.ReadWriteStream | null {
  switch ((encoding ?? "").trim().toLowerCase()) {
    case "gzip":
    case "x-gzip":
      return zlib.createGunzip();
    case "deflate":
      return zlib.createInflate();
    case "br":
      return zlib.createBrotliDecompress();
    default:
      return null;
  }
}

function parseContentType(value: string | undefined): { type: string; charset: string | null } {
  if (!value) return { type: "", charset: null };
  // Two servers in a row may each have said it: `text/html,text/html`.
  const [type, ...params] = value.split(/[;,]/);
  const charset = params
    .map((param) => /^\s*charset\s*=\s*"?([^";\s]+)"?/i.exec(param)?.[1] ?? null)
    .find((found) => found !== null);
  return { type: (type ?? "").trim().toLowerCase(), charset: charset ?? null };
}

interface Hop {
  status: number;
  headers: http.IncomingHttpHeaders;
  response: http.IncomingMessage;
}

function requestOnce(url: URL, options: SafeFetchOptions, signal: AbortSignal): Promise<Hop> {
  const lookup = guardedLookup(options.resolve ?? defaultResolve, options.allowAddress ?? isPublicAddress);
  const client = url.protocol === "https:" ? https : http;
  return new Promise((resolve, reject) => {
    const request = client.request(
      url,
      {
        method: "GET",
        lookup,
        agent: false,
        signal,
        headers: {
          "user-agent": options.userAgent ?? USER_AGENT,
          accept: options.accept,
          "accept-language": "en-US,en;q=0.8",
          "accept-encoding": "gzip, deflate, br",
        },
      },
      (response) => resolve({ status: response.statusCode ?? 0, headers: response.headers, response }),
    );
    request.on("error", (error: NodeJS.ErrnoException) => {
      if (signal.aborted) reject(new FetchRefused("timeout", "timed out"));
      else if (error.code === "EBLOCKED") reject(new FetchRefused("blocked-address", error.message));
      else if (error.code === "ENOTFOUND" || error.code === "EAI_AGAIN") reject(new FetchRefused("dns", error.message));
      else reject(new FetchRefused("network", error.message));
    });
    request.end();
  });
}

async function readBody(
  hop: Hop,
  options: SafeFetchOptions,
  signal: AbortSignal,
): Promise<{ body: Buffer; truncated: boolean }> {
  const decode = decoder(hop.headers["content-encoding"] as string | undefined);
  const stream: Readable = decode === null ? hop.response : (hop.response.pipe(decode) as unknown as Readable);
  // A connection that breaks off does not end what is piped from it.
  if (decode !== null) hop.response.once("error", () => decode.end()).once("close", () => decode.end());
  const chunks: Buffer[] = [];
  let size = 0;
  let truncated = false;
  let tail = Buffer.alloc(0);
  try {
    for await (const chunk of stream) {
      if (signal.aborted && options.enough === undefined) throw new FetchRefused("timeout", "timed out");
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
      if (size + buffer.length > options.maxBytes) {
        if (options.refuseOversize) throw new FetchRefused("too-large", `body exceeds ${options.maxBytes} bytes`);
        chunks.push(buffer.subarray(0, options.maxBytes - size));
        size = options.maxBytes;
        truncated = true;
        break;
      }
      chunks.push(buffer);
      size += buffer.length;
      if (options.enough !== undefined) {
        const recent = Buffer.concat([tail, buffer]);
        if (options.enough(recent, () => Buffer.concat(chunks))) {
          truncated = true;
          break;
        }
        tail = recent.subarray(Math.max(0, recent.length - 64));
      }
    }
  } catch (error) {
    if (error instanceof FetchRefused) throw error;
    if (signal.aborted && (options.enough === undefined || size === 0)) throw new FetchRefused("timeout", "timed out");
    truncated = true;
    // A broken compressed stream: keep what decoded cleanly.
    if (size === 0) throw new FetchRefused("network", error instanceof Error ? error.message : String(error));
  } finally {
    hop.response.destroy();
    decode?.end();
  }
  return { body: Buffer.concat(chunks), truncated };
}

export async function safeFetch(input: string, options: SafeFetchOptions): Promise<SafeResponse> {
  const deadline = AbortSignal.timeout(options.timeoutMs);
  const signal = options.signal ? AbortSignal.any([deadline, options.signal]) : deadline;
  const redirects: string[] = [];
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new FetchRefused("blocked-scheme", "not a URL");
  }
  for (;;) {
    checkTarget(url, options);
    const hop = await requestOnce(options.transport?.(url) ?? url, options, signal);
    const location = hop.headers.location;
    if (REDIRECTS.has(hop.status) && typeof location === "string" && location !== "") {
      hop.response.destroy();
      if (options.stopAtRedirect) {
        let to: string;
        try {
          to = new URL(location, url).toString();
        } catch {
          throw new FetchRefused("bad-redirect", "redirect to an invalid URL");
        }
        return { url: url.toString(), status: hop.status, headers: hop.headers, contentType: "", charset: null, body: Buffer.alloc(0), truncated: true, declaredLength: null, redirects: [to] };
      }
      if (redirects.length >= options.maxRedirects) {
        throw new FetchRefused("too-many-redirects", `more than ${options.maxRedirects} redirects`);
      }
      let next: URL;
      try {
        next = new URL(location, url);
      } catch {
        throw new FetchRefused("bad-redirect", "redirect to an invalid URL");
      }
      redirects.push(next.toString());
      url = next;
      continue;
    }
    const { type, charset } = parseContentType(hop.headers["content-type"] as string | undefined);
    const declared = Number(hop.headers["content-length"]);
    const declaredLength = Number.isFinite(declared) && declared >= 0 ? declared : null;
    if (options.wantBody !== undefined && !options.wantBody(type, hop.status)) {
      hop.response.destroy();
      return {
        url: url.toString(),
        status: hop.status,
        headers: hop.headers,
        contentType: type,
        charset,
        body: Buffer.alloc(0),
        truncated: true,
        declaredLength,
        redirects,
      };
    }
    if (options.refuseOversize && declaredLength !== null && declaredLength > options.maxBytes) {
      hop.response.destroy();
      throw new FetchRefused("too-large", `body is ${declaredLength} bytes`);
    }
    const { body, truncated } = await readBody(hop, options, signal);
    return {
      url: url.toString(),
      status: hop.status,
      headers: hop.headers,
      contentType: type,
      charset,
      body,
      truncated,
      declaredLength,
      redirects,
    };
  }
}
