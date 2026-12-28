// Pages of sites nobody told the plugin about, and what it makes of them.
import http from "node:http";
import type { AddressInfo } from "node:net";
import zlib from "node:zlib";
import Database from "better-sqlite3";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { MIGRATIONS, UnfurlCache } from "../lib/cache";
import { decodeHtml, headIsEnough, oembedInHeader, parseHtml } from "../lib/metadata";
import { safeFetch } from "../lib/net/safe-fetch";
import { parseManifest, wordsOf } from "../lib/sign-in";
import { Unfurler, type StoredPreview } from "../lib/unfurler";
import { startFixtureServer, type FixtureServer } from "./fixture-server";

const PAGE = "https://shop.example-store.dev/things/lamp";
const read = (head: string, body = "") => parseHtml(`<!doctype html><html><head>${head}</head><body>${body}</body></html>`, PAGE);
const ld = (value: unknown) => `<script type="application/ld+json">${JSON.stringify(value)}</script>`;

describe("tags in all their spellings", () => {
  it("reads name for property, value for content, capitals, and two names in one tag", () => {
    const page = read(`
      <meta name="OG:Title" content="A lamp"><meta property="og:description twitter:description" value="It gives light.">
      <meta name="Application-Name" content="Example Store"><meta property="og:image:secure_url" content="//cdn.example-store.dev/lamp.jpg">`);
    expect(page).toMatchObject({ title: "A lamp", description: "It gives light.", siteName: "Example Store" });
    expect(page.image?.url).toBe("https://cdn.example-store.dev/lamp.jpg");
  });

  it("prefers a card's title to the window's, and the first of two", () => {
    expect(read(`<title>Lamp | Things | Store</title><meta name="twitter:title" content="Lamp">`).title).toBe("Lamp");
    expect(read(`<meta property="og:title" content="Lamp"><meta property="og:title" content="Example Store">`).title).toBe("Lamp");
  });

  it("gives each picture its own size, and passes over one that is none", () => {
    const page = read(`
      <meta property="og:image" content="data:image/png;base64,AAAA"><meta property="og:image:width" content="10">
      <meta property="og:image" content="/lamp.jpg"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630">`);
    expect(page.image).toMatchObject({ url: "https://shop.example-store.dev/lamp.jpg", width: 1200, height: 630 });
    expect(page.largeImage).toBe(true);
  });

  it("resolves addresses against <base>", () => {
    const page = read(`<base href="/static/"><meta property="og:image" content="lamp.jpg"><link rel="icon" href="icon.png"><link rel="alternate" type="application/json+oembed" href="oembed?u=1">`);
    expect(page.image?.url).toBe("https://shop.example-store.dev/static/lamp.jpg");
    expect(page.favicon).toBe("https://shop.example-store.dev/static/icon.png");
    expect(page.oembed).toBe("https://shop.example-store.dev/static/oembed?u=1");
  });

  it("finds tags outside <head>", () => {
    expect(read("", `<div><meta property="og:title" content="A lamp"><meta name="description" content="It gives light."></div>`)).toMatchObject({ title: "A lamp", description: "It gives light." });
  });

  it("reads Dublin Core and what libraries write", () => {
    const page = read(`<meta name="DC.Title" content="On Lamps"><meta name="DC.Creator" content="Jordan Example"><meta name="DCTERMS.abstract" content="A study of lamps."><meta name="citation_publication_date" content="2026/03/01">`);
    expect(page).toMatchObject({ title: "On Lamps", author: "Jordan Example", description: "A study of lamps." });
    expect(page.publishedAt).toMatch(/^2026-0[23]-/);
  });

  it("finds oEmbed in a Link header", () => {
    expect(oembedInHeader('<https://a.example-store.dev/x>; rel="canonical", <https://a.example-store.dev/oembed?url=x,y>; rel="alternate"; type="application/json+oembed"')).toBe("https://a.example-store.dev/oembed?url=x,y");
    expect(oembedInHeader(undefined)).toBeNull();
  });
});

describe("schema.org", () => {
  it("reads a product: picture, price", () => {
    const page = read(ld({ "@type": "Product", name: "Lamp", description: "It gives light.", image: [{ "@type": "ImageObject", url: "/lamp.jpg" }], offers: { price: "49.00", priceCurrency: "EUR" } }));
    expect(page).toMatchObject({ title: "Lamp", description: "It gives light.", detail: "49.00 EUR" });
    expect(page.image?.url).toBe("https://shop.example-store.dev/lamp.jpg");
  });

  it("follows references through a graph, and knows an article", () => {
    const page = read(
      ld({
        "@graph": [
          { "@type": "WebSite", "@id": "#site", name: "Example Store" },
          { "@type": "BlogPosting", headline: "Why lamps", author: { "@id": "#who" }, image: { "@id": "#pic" }, datePublished: "2026-11-02T10:00:00Z" },
          { "@type": "Person", "@id": "#who", name: "Jordan Example" },
          { "@type": "ImageObject", "@id": "#pic", url: "https://cdn.example-store.dev/why.jpg" },
        ],
      }),
    );
    expect(page).toMatchObject({ title: "Why lamps", siteName: "Example Store", author: "Jordan Example", publishedAt: "2026-11-02T10:00:00.000Z", type: "article" });
    expect(page.image?.url).toBe("https://cdn.example-store.dev/why.jpg");
  });

  it("says when and where an event is, and what a source is written in", () => {
    expect(read(ld([{ "@type": "MusicEvent", name: "Lamp night", startDate: "2027-02-03T20:00", location: { "@type": "Place", name: "Example Hall" } }])).detail).toBe("2027-02-03 · Example Hall");
    expect(read(ld({ "@type": "SoftwareSourceCode", name: "lamp", programmingLanguage: "Rust" })).detail).toBe("Rust");
  });

  it("does not take one thing of a list for the page", () => {
    const page = read(`<title>All lamps</title>${ld([{ "@type": "Product", name: "Lamp A", image: "/a.jpg" }, { "@type": "Product", name: "Lamp B", image: "/b.jpg" }])}`);
    expect(page).toMatchObject({ title: "All lamps", image: null, detail: null });
  });

  it("reads microdata, but not what belongs to a thing inside it", () => {
    const page = read(
      "",
      `<div itemscope itemtype="https://schema.org/Recipe"><h2 itemprop="name">Lamp soup</h2><img itemprop="image" src="/soup.jpg">
       <div itemprop="author" itemscope itemtype="https://schema.org/Person"><span itemprop="name">Jordan Example</span></div>
       <p itemprop="description">Warm and bright.</p></div>`,
    );
    expect(page).toMatchObject({ title: "Lamp soup", author: "Jordan Example", description: "Warm and bright." });
    expect(page.image?.url).toBe("https://shop.example-store.dev/soup.jpg");
  });

  it("survives broken JSON-LD", () => {
    expect(read(`<title>Lamp</title><script type="application/ld+json">{"@type":"Product",</script>`).title).toBe("Lamp");
    expect(read(`<script type="application/ld+json">{"@type":"Product","name":"Lamp","description":"Two\nlines"}</script>`).description).toBe("Two lines");
  });
});

describe("the page's own words", () => {
  it("takes the first heading and the first paragraph that says something", () => {
    const page = read(
      "",
      `<nav><p>Home, shop, about us, contact and everything else we have. Really.</p></nav>
       <div class="cookie-banner"><p>We would like to store a few things on your device, if you let us.</p></div>
       <main><h1>Lamps</h1><div class="IMPORTANT"><p>From version 3 on, lamps are sold with the bulb already in them.</p></div>
       <p>This page uses cookies to remember which lamp you have looked at.</p><p>By Jordan</p><p><a href="/a">A long link to somewhere else entirely, with many words in it.</a></p>
       <p>A lamp is a thing that gives light when it is dark, which it often is.</p></main>`,
    );
    expect(page).toMatchObject({ title: "Lamps", description: "A lamp is a thing that gives light when it is dark, which it often is." });
  });

  it("stays silent where there are none", () => {
    expect(read("<title>Lamps</title>", "<main><p>Loading…</p></main>").description).toBeNull();
  });

  it("knows when the head has said enough", () => {
    expect(headIsEnough(`<title>x</title><meta name="description" content="y"><meta property="og:image" content="z">`)).toBe(true);
    expect(headIsEnough(`<title>x</title><meta property="og:image:alt" content="z"><meta name=description content=y>`)).toBe(false);
    expect(headIsEnough(`<title></title><meta name="description" content="y"><meta property="og:image" content="z">`)).toBe(false);
  });
});

describe("character sets", () => {
  it("believes the bytes when a page is wrong about them", () => {
    const latin = Buffer.from("<title>Café</title>", "latin1");
    expect(decodeHtml(latin, "utf-8")).toContain("Café");
    expect(decodeHtml(latin, "no-such-charset")).toContain("Café");
    expect(decodeHtml(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("<title>Café</title>", "utf16le")]), null)).toContain("Café");
    // One bad byte among good ones.
    expect(decodeHtml(Buffer.concat([Buffer.from("<title>Café Münster "), Buffer.from([0xe9])]), "utf-8")).toContain("Café Münster");
    expect(decodeHtml(Buffer.concat([Buffer.from('<meta charset="iso-8859-1">Café Münster '), Buffer.from([0xe9, 0x20])]), "utf-8")).toContain("Café Münster");
    // Shift_JIS, declared by the page alone.
    expect(decodeHtml(Buffer.concat([Buffer.from('<meta charset="shift_jis"><title>'), Buffer.from([0x93, 0xfa, 0x96, 0x7b])]), null)).toContain("日本");
    // Cut off in the middle of a character.
    expect(decodeHtml(Buffer.from("<title>Café").subarray(0, -1), "utf-8")).toBe("<title>Caf");
  });
});

describe("words of an address", () => {
  it("keeps words and drops ids, numbers, keys and mail addresses", () => {
    expect(wordsOf("https://desk.example-corp.dev/inbox/@admins/_open-cases/case:7f3a:19/9c1e2d3f-aaaa")).toEqual(["inbox", "@admins", "open cases"]);
    expect(wordsOf("https://desk.example-corp.dev/u/jordan%40example-corp.dev/dQw4w9WgXcQ/12345/Annual-Report.html")).toEqual(["u", "Annual Report"]);
    expect(wordsOf("https://desk.example-corp.dev/%E0%A4%A/")).toEqual([]);
  });

  it("reads a manifest's name and an icon that is not a mask", () => {
    const at = "https://desk.example-corp.dev/manifest.webmanifest";
    const icons = [{ src: "/i512.png", sizes: "512x512" }, { src: "/mask.png", sizes: "192x192", purpose: "maskable" }, { src: "/i192.png", sizes: "192x192", purpose: "any" }, { src: "/i16.png", sizes: "16x16" }];
    expect(parseManifest({ name: "Example Desk", theme_color: "#112233", icons }, at)).toEqual({ name: "Example Desk", icon: "https://desk.example-corp.dev/i192.png", themeColor: "#112233" });
    expect(parseManifest({ short_name: "Desk" }, at)).toEqual({ name: "Desk", icon: null, themeColor: null });
    expect(parseManifest({ icons: [] }, at)).toBeNull();
  });
});

describe("Unfurler on the long tail", () => {
  let server: FixtureServer;
  let unfurler: Unfurler;
  let clock = 1_800_000_000_000;
  const html = (where: string, body: string, headers: Record<string, string> = {}, status = 200) =>
    server.route(where, (_request, response) => {
      response.writeHead(status, { "content-type": "text/html", ...headers });
      response.end(body);
    });
  const manifest = (where: string, body: unknown) =>
    server.route(where, (_request, response) => {
      response.writeHead(200, { "content-type": "application/manifest+json" });
      response.end(JSON.stringify(body));
    });
  const page = (title: string, image: string) =>
    `<html><head><title>${title}</title><meta name="description" content="About ${title}"><meta property="og:image" content="${image}"><meta name="twitter:card" content="summary_large_image"></head></html>`;
  const preview = async (url: string) => {
    const outcome = await unfurler.unfurl(url);
    if (!outcome.ok) throw new Error(outcome.reason);
    return outcome.preview;
  };

  beforeAll(async () => {
    server = await startFixtureServer();
    html("late.example-store.dev/lamp", `<html><head><title>Lamp</title></head><body><script>${" ".repeat(200_000)}</script>${ld({ "@type": "Product", name: "Lamp", image: "/lamp.jpg", description: "It gives light." })}</body></html>`);
    html("twice.example-store.dev/", page("Twice", "/p.jpg"), { "content-type": "text/html,text/html" });
    html("wiki.example-notes.dev/a", page("Page A", "/shared/cover.jpg"));
    html("wiki.example-notes.dev/b", page("Page B", "/shared/cover.jpg"));
    html("wiki.example-notes.dev/", page("Notes", "/shared/cover.jpg"));
    html("wiki.example-notes.dev/c", page("Page C", "/own/c.jpg"));
    for (const [name, image] of [["logo", "/img/notes-logo.png"], ["use", "/img/og-image.png"], ["svg", "/img/drawing.svg"], ["own", "/own/og-image.png"], ["cata", "/img/catalogo-2026.jpg"], ["served", "/pic/77/default.jpg"]] as const) html(`marks.example-notes.dev/${name}`, page(name, image));
    // Behind another site's sign-in, as Cloudflare Access does it.
    html("desk.example-corp.dev/inbox/@admins/requests/7f3a:19", "", { location: "https://corp.example-access.dev/cdn-cgi/access/login/desk.example-corp.dev?next=x" }, 302);
    html("desk.example-corp.dev/inbox/other", "", { location: "https://corp.example-access.dev/cdn-cgi/access/login/desk.example-corp.dev?next=y" }, 302);
    html("corp.example-access.dev/cdn-cgi/access/login/desk.example-corp.dev", `<title>Sign in ・ Example Access</title><meta property="og:image" content="/login.png">`);
    manifest("desk.example-corp.dev/manifest.webmanifest", { name: "Example Desk", icons: [{ src: "/icon-192.png", sizes: "192x192" }] });
    // Behind one that keeps even its name to itself.
    html("silent.example-corp.dev/x", "", { location: "https://corp.example-access.dev/cdn-cgi/access/login/desk.example-corp.dev" }, 302);
    for (const path of ["manifest.webmanifest", "site.webmanifest", "manifest.json"]) html(`silent.example-corp.dev/${path}`, "", { location: "https://corp.example-access.dev/cdn-cgi/access/login/desk.example-corp.dev" }, 302);
    // Its own sign-in page, at the page's address.
    html("app.example-corp.dev/reports/weekly", `<title>Weekly – Log in</title><meta property="og:site_name" content="Example App"><meta property="og:image" content="/login.png"><form><input type="password"></form>`);
    html("basic.example-corp.dev/x", "", { "www-authenticate": "Basic" }, 401);
    html("wall.example-corp.dev/x", "", {}, 401);
    html("blog.example-notes.dev/passkeys", `<title>Login with passkeys, explained</title><meta property="og:type" content="article">`);
  });
  afterAll(() => server.close());
  beforeEach(() => {
    const db = new Database(":memory:");
    for (const statement of MIGRATIONS) db.exec(statement);
    unfurler = new Unfurler({ cache: new UnfurlCache<StoredPreview>(db, () => clock), ttlMs: 86_400_000, net: server.net, timeoutMs: 4_000 });
    server.hits.length = 0;
  });

  it("reads on where the head says too little", async () => {
    expect(await preview("https://late.example-store.dev/lamp")).toMatchObject({ description: "It gives light.", image: { src: "https://late.example-store.dev/lamp.jpg" } });
  });

  it("knows HTML when two servers have said so", async () => {
    expect((await preview("https://twice.example-store.dev/")).title).toBe("Twice");
  });

  it("learns which picture is the site's, also for cards it has already made", async () => {
    const [a, b, c] = ["a", "b", "c"].map((name) => `https://wiki.example-notes.dev/${name}`) as [string, string, string];
    expect((await preview(a)).image).not.toBeNull();
    expect((await preview(`${a}?utm_source=x`)).image).not.toBeNull();
    expect(await preview(b)).toMatchObject({ title: "Page B", image: null, largeImage: false });
    expect((await preview(a)).image).toBeNull();
    // It is right for the site itself, and other pictures are not touched.
    expect((await preview("https://wiki.example-notes.dev/")).image).not.toBeNull();
    expect((await preview(c)).image).not.toBeNull();
  });

  it("leaves out pictures that are signs of the site at first sight", async () => {
    for (const name of ["logo", "use", "svg"]) expect((await preview(`https://marks.example-notes.dev/${name}`)).image, name).toBeNull();
    for (const name of ["own", "cata", "served"]) expect((await preview(`https://marks.example-notes.dev/${name}`)).image, name).not.toBeNull();
  });

  it("says whose page is behind a sign-in, from what the site tells everyone", async () => {
    const card = await preview("https://desk.example-corp.dev/inbox/@admins/requests/7f3a:19");
    expect(card).toMatchObject({ title: "Inbox › @admins › requests", siteName: "Example Desk", domain: "desk.example-corp.dev", detail: "Sign-in needed", image: null, description: null, favicon: "https://desk.example-corp.dev/icon-192.png" });
    // Of any other kind an app might take a picture, and get the sign-in form.
    expect(card.kind).toBe("reference");
    await preview("https://desk.example-corp.dev/inbox/other");
    expect(server.hits.filter((hit) => hit.includes("manifest"))).toHaveLength(1);
    expect(await preview("https://app.example-corp.dev/reports/weekly")).toMatchObject({ title: "Reports › weekly", siteName: "Example App", image: null, kind: "reference" });
  });

  it("gives no card where the site tells nothing, nor for a wall against programs", async () => {
    expect(await unfurler.unfurl("https://silent.example-corp.dev/x")).toEqual({ ok: false, reason: "login-wall" });
    expect(await unfurler.unfurl("https://basic.example-corp.dev/x")).toEqual({ ok: false, reason: "login-wall" });
    expect(await unfurler.unfurl("https://wall.example-corp.dev/x")).toEqual({ ok: false, reason: "http-401" });
  });

  it("does not take an article about signing in for a sign-in", async () => {
    expect((await preview("https://blog.example-notes.dev/passkeys")).kind).toBe("article");
  });
});

describe("a page that never ends", () => {
  it.each(["identity", "gzip"])("is kept as far as it came (%s)", async (encoding) => {
    const server = http.createServer((_request, response) => {
      response.writeHead(200, { "content-type": "text/html", ...(encoding === "gzip" ? { "content-encoding": "gzip" } : {}) });
      const start = "<html><head><title>Slow</title></head><body>";
      if (encoding === "identity") response.write(start);
      else {
        const gzip = zlib.createGzip();
        gzip.pipe(response);
        gzip.write(start);
        gzip.flush();
      }
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    const options = { accept: "text/html", maxBytes: 1_000_000, timeoutMs: 300, maxRedirects: 0, allowAddress: () => true, allowedPorts: new Set([port]) };
    const response = await safeFetch(`http://127.0.0.1:${port}/`, { ...options, enough: () => false });
    expect(response.body.toString()).toContain("<title>Slow</title>");
    expect(response.truncated).toBe(true);
    await expect(safeFetch(`http://127.0.0.1:${port}/`, options)).rejects.toMatchObject({ code: "timeout" });
    server.closeAllConnections();
    server.close();
  });
});
