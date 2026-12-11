import Database from "better-sqlite3";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { MIGRATIONS, UnfurlCache } from "../lib/cache";
import { ImageProxy, sniffImage } from "../lib/image-proxy";
import { site, startFixtureServer, type FixtureServer } from "./fixture-server";

let server: FixtureServer;
let proxy: ImageProxy;
let clock = 1_800_000_000_000;

beforeAll(async () => {
  server = await startFixtureServer();
  server.file("cdn.example-files.dev/cover.png", "image.png", "image/png");
  server.file("cdn.example-files.dev/lies.png", "github-pr.html", "image/png");
  server.file("cdn.example-files.dev/icon.svg", "evil.svg", "image/svg+xml");
  server.route("cdn.example-files.dev/huge.jpg", (_req, res) => {
    res.writeHead(200, { "content-type": "image/jpeg" });
    res.end(Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(6 * 1024 * 1024)]));
  });
});
afterAll(() => server.close());

beforeEach(() => {
  const db = new Database(":memory:");
  for (const statement of MIGRATIONS) db.exec(statement);
  proxy = new ImageProxy({
    key: Buffer.alloc(32, 7),
    routePath: "/api/v1/plugins/unfurl/http/img",
    cache: new UnfurlCache(db, () => clock),
    net: server.net,
  });
  server.hits.length = 0;
});

describe("sniffImage", () => {
  it("recognises real images and nothing else", () => {
    expect(sniffImage(site("image.png"))).toBe("image/png");
    expect(sniffImage(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
    expect(sniffImage(Buffer.from("GIF89a...."))).toBe("image/gif");
    expect(sniffImage(Buffer.from("RIFF\0\0\0\0WEBPVP8 "))).toBe("image/webp");
    expect(sniffImage(Buffer.from([0, 0, 1, 0, 1, 0]))).toBe("image/x-icon");
    expect(sniffImage(Buffer.from('<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBe("image/svg+xml");
    expect(sniffImage(site("github-pr.html"))).toBeNull();
    expect(sniffImage(Buffer.from("{}"))).toBeNull();
  });
});

describe("ImageProxy", () => {
  it("signs same-origin URLs and rejects tampered ones", () => {
    const src = proxy.src("https://cdn.example-files.dev/cover.png");
    expect(src.startsWith("/api/v1/plugins/unfurl/http/img?u=")).toBe(true);
    const params = new URL(src, "http://x").searchParams;
    expect(proxy.verify(params.get("u"), params.get("s"))).toBe("https://cdn.example-files.dev/cover.png");
    const other = Buffer.from("http://169.254.169.254/latest/meta-data/").toString("base64url");
    expect(proxy.verify(other, params.get("s"))).toBeNull();
    expect(proxy.verify(params.get("u"), "x")).toBeNull();
  });

  it("serves a cached, inert image", async () => {
    const src = proxy.src("https://cdn.example-files.dev/cover.png");
    const response = await proxy.respond(`http://bb.local${src}`);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/png");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("content-security-policy")).toContain("sandbox");
    expect(Buffer.from(await response.arrayBuffer())).toEqual(site("image.png"));
    await proxy.respond(`http://bb.local${src}`);
    expect(server.hits.filter((hit) => hit.endsWith("/cover.png"))).toHaveLength(1);
  });

  it("serves an SVG only with a sandboxing policy", async () => {
    const response = await proxy.respond(`http://bb.local${proxy.src("https://cdn.example-files.dev/icon.svg")}`);
    expect(response.headers.get("content-type")).toBe("image/svg+xml");
    expect(response.headers.get("content-security-policy")).toBe("default-src 'none'; style-src 'unsafe-inline'; sandbox");
  });

  it("refuses what is not an image, too big, unsigned or unreachable", async () => {
    expect((await proxy.respond(`http://bb.local${proxy.src("https://cdn.example-files.dev/lies.png")}`)).status).toBe(404);
    expect((await proxy.respond(`http://bb.local${proxy.src("https://cdn.example-files.dev/huge.jpg")}`)).status).toBe(404);
    expect((await proxy.respond(`http://bb.local${proxy.src("https://cdn.example-files.dev/missing.png")}`)).status).toBe(404);
    expect((await proxy.respond("http://bb.local/api/v1/plugins/unfurl/http/img?u=aHR0cDovL3g&s=nope")).status).toBe(403);
  });

  it("never fetches private addresses, even when signed", async () => {
    const strict = new ImageProxy({
      key: Buffer.alloc(32, 7),
      routePath: "/img",
      cache: new UnfurlCache(new Database(":memory:").exec(MIGRATIONS.join(";")), () => clock),
    });
    const response = await strict.respond(`http://bb.local${strict.src("http://127.0.0.1:1/secret.png")}`);
    expect(response.status).toBe(404);
  });
});
