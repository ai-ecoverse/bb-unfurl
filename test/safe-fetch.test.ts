import zlib from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FetchRefused, safeFetch, type SafeFetchOptions } from "../lib/net/safe-fetch";
import { startFixtureServer, type FixtureServer } from "./fixture-server";

let server: FixtureServer;
beforeAll(async () => {
  server = await startFixtureServer();
  server.route("page.fixture/", (_req, res) => {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end("<html><head><title>Hi</title></head><body>hello</body></html>");
  });
  server.route("page.fixture/headers", (req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(req.headers));
  });
  server.route("page.fixture/redirect-loop", (_req, res) => {
    res.writeHead(302, { location: "/redirect-loop" });
    res.end();
  });
  server.route("page.fixture/to-loopback", (_req, res) => {
    res.writeHead(301, { location: "http://127.0.0.2/admin" });
    res.end();
  });
  server.route("page.fixture/to-internal-name", (_req, res) => {
    res.writeHead(307, { location: `http://metadata.internal-net.fixture:${server.port}/latest` });
    res.end();
  });
  server.route("page.fixture/to-file", (_req, res) => {
    res.writeHead(302, { location: "file:///etc/passwd" });
    res.end();
  });
  server.route("page.fixture/to-odd-port", (_req, res) => {
    res.writeHead(302, { location: "http://page.fixture:6379/" });
    res.end();
  });
  server.route("page.fixture/hop", (_req, res) => {
    res.writeHead(301, { location: "/" });
    res.end();
  });
  server.route("page.fixture/big", (_req, res) => {
    res.writeHead(200, { "content-type": "text/html" });
    res.end(`<html><head><title>big</title></head><body>${"x".repeat(300_000)}</body></html>`);
  });
  server.route("page.fixture/bomb", (_req, res) => {
    const body = zlib.gzipSync(Buffer.alloc(50_000_000, 0x61));
    res.writeHead(200, { "content-type": "text/html", "content-encoding": "gzip" });
    res.end(body);
  });
  server.route("page.fixture/brotli", (_req, res) => {
    res.writeHead(200, { "content-type": "text/html", "content-encoding": "br" });
    res.end(zlib.brotliCompressSync(Buffer.from("<html><head><title>br</title></head></html>")));
  });
  server.route("page.fixture/slow", (_req, res) => {
    res.writeHead(200, { "content-type": "text/html" });
    res.write("<html><head>");
    // never ends
  });
  server.route("page.fixture/declared-huge", (_req, res) => {
    res.writeHead(200, { "content-type": "image/png", "content-length": "99999999" });
    res.end();
  });
  server.route("page.fixture/head-then-body", (_req, res) => {
    res.writeHead(200, { "content-type": "text/html" });
    res.write("<html><head><title>t</title></he");
    setTimeout(() => {
      res.write("ad><body>");
      // the body never finishes; the reader must stop at </head>
    }, 20);
  });
});
afterAll(() => server.close());

function options(extra: Partial<SafeFetchOptions> = {}): SafeFetchOptions {
  return {
    accept: "text/html",
    maxBytes: 100_000,
    timeoutMs: 2_000,
    maxRedirects: 3,
    ...server.net,
    ...extra,
  };
}

async function refusal(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof FetchRefused) return error.code;
    throw error;
  }
  return "no refusal";
}

const url = (path: string) => `http://page.fixture:${server.port}${path}`;

describe("safeFetch", () => {
  it("fetches a page", async () => {
    const response = await safeFetch(url("/"), options());
    expect(response.status).toBe(200);
    expect(response.contentType).toBe("text/html");
    expect(response.charset).toBe("utf-8");
    expect(response.body.toString()).toContain("<title>Hi</title>");
  });

  it("sends a polite User-Agent and nothing that identifies the user", async () => {
    const response = await safeFetch(url("/headers"), options({ accept: "application/json" }));
    const headers = JSON.parse(response.body.toString()) as Record<string, string>;
    expect(headers["user-agent"]).toMatch(/^Mozilla\/5\.0 \(compatible; bb-unfurl\/[\d.]+; \+https:\/\/github\.com\/ai-ecoverse\/bb-unfurl\) /);
    // Sites that let the plugin in look for exactly this.
    expect(headers["user-agent"]!.endsWith(" (DoubbleVision Unfurler +https://github.com/trieloff/bb)")).toBe(true);
    expect(headers.cookie).toBeUndefined();
    expect(headers.authorization).toBeUndefined();
  });

  it("refuses loopback by default, as a literal and after DNS", async () => {
    expect(await refusal(safeFetch(`http://127.0.0.1:${server.port}/`, { ...options(), allowAddress: undefined }))).toBe("blocked-address");
    expect(await refusal(safeFetch(`http://[::1]:${server.port}/`, { ...options(), allowAddress: undefined }))).toBe("blocked-address");
    expect(
      await refusal(
        safeFetch(url("/"), {
          ...options(),
          allowAddress: undefined,
          resolve: async () => [{ address: "127.0.0.1", family: 4 }],
        }),
      ),
    ).toBe("blocked-address");
  });

  it("refuses a name when any of its addresses is private (DNS rebinding)", async () => {
    const resolve = async () => [
      { address: "93.184.215.14", family: 4 as const },
      { address: "10.0.0.7", family: 4 as const },
    ];
    expect(await refusal(safeFetch(url("/"), { ...options(), allowAddress: undefined, resolve }))).toBe("blocked-address");
  });

  it("checks every redirect hop", async () => {
    // Pretend the fixture server's own address is public; nothing else is.
    const resolve = async (hostname: string) =>
      hostname.startsWith("metadata.") ? [{ address: "169.254.169.254", family: 4 as const }] : [{ address: "127.0.0.1", family: 4 as const }];
    const guarded = { ...options(), resolve, allowAddress: (address: string) => address === "127.0.0.1" };
    expect(await refusal(safeFetch(url("/to-loopback"), guarded))).toBe("blocked-address");
    expect(await refusal(safeFetch(url("/to-internal-name"), guarded))).toBe("blocked-address");
    expect(await refusal(safeFetch(url("/to-file"), guarded))).toBe("blocked-scheme");
    expect(await refusal(safeFetch(url("/to-odd-port"), guarded))).toBe("blocked-port");
  });

  it("caps redirects", async () => {
    expect(await refusal(safeFetch(url("/redirect-loop"), options()))).toBe("too-many-redirects");
    const followed = await safeFetch(url("/hop"), options());
    expect(followed.redirects).toHaveLength(1);
    expect(followed.url).toBe(url("/"));
  });

  it("truncates or refuses oversized bodies, after decompression", async () => {
    const big = await safeFetch(url("/big"), options({ maxBytes: 10_000 }));
    expect(big.truncated).toBe(true);
    expect(big.body.length).toBe(10_000);
    const bomb = await safeFetch(url("/bomb"), options({ maxBytes: 100_000 }));
    expect(bomb.truncated).toBe(true);
    expect(bomb.body.length).toBe(100_000);
    expect(await refusal(safeFetch(url("/big"), options({ maxBytes: 10_000, refuseOversize: true })))).toBe("too-large");
    expect(await refusal(safeFetch(url("/declared-huge"), options({ maxBytes: 10_000, refuseOversize: true })))).toBe("too-large");
  });

  it("decodes brotli", async () => {
    const response = await safeFetch(url("/brotli"), options());
    expect(response.body.toString()).toContain("<title>br</title>");
  });

  it("stops reading once it has the head", async () => {
    const response = await safeFetch(url("/head-then-body"), options({ enough: (recent) => /<\/head>/i.test(recent.toString("latin1")) }));
    expect(response.body.toString()).toContain("</head>");
  });

  it("times out", async () => {
    expect(await refusal(safeFetch(url("/slow"), options({ timeoutMs: 300 })))).toBe("timeout");
  });

  it("skips bodies it does not want", async () => {
    const response = await safeFetch(url("/declared-huge"), options({ wantBody: (type) => type.startsWith("text/") }));
    expect(response.contentType).toBe("image/png");
    expect(response.declaredLength).toBe(99_999_999);
    expect(response.body.length).toBe(0);
  });

  it("refuses non-http schemes and odd ports up front", async () => {
    expect(await refusal(safeFetch("ftp://page.fixture/", options()))).toBe("blocked-scheme");
    expect(await refusal(safeFetch("http://page.fixture:22/", options()))).toBe("blocked-port");
  });
});
