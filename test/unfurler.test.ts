import Database from "better-sqlite3";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { MIGRATIONS, UnfurlCache } from "../lib/cache";
import { Unfurler, failureTtl, pageTtl, type StoredPreview } from "../lib/unfurler";
import { startFixtureServer, type FixtureServer } from "./fixture-server";

let server: FixtureServer;
let cache: UnfurlCache<StoredPreview>;
let clock = 1_800_000_000_000;
let unfurler: Unfurler;

beforeAll(async () => {
  server = await startFixtureServer();
  server.file("github.com/example-org/widget/pull/1234", "github-pr.html", "text/html; charset=utf-8", { gzip: true });
  server.file("blog.example-news.dev/2026/11/widget-2-4", "blog-article.html", "text/html");
  server.file("docs.example-docs.dev/guide/install", "docs-no-image.html", "text/html; charset=utf-8");
  server.file("docs.example-docs.dev/long", "long-meta.html", "text/html");
  server.file("cafe.example-food.dev/", "latin1.html", "text/html");
  server.file("cdn.example-files.dev/reports/q3-report.pdf", "report.pdf", "application/pdf");
  server.file("cdn.example-files.dev/shots/before.png", "image.png", "image/png");
  server.file("api.example-service.dev/v1/data.json", "data.json", "application/json");
  server.file("app.example-spa.dev/", "empty.html", "text/html");
  server.file("video.example-media.dev/v/42", "oembed-discovery.html", "text/html");
  server.file("video.example-media.dev/oembed", "discovered-oembed.json", "application/json");
  server.file("www.youtube.com/oembed", "youtube-oembed.json", "application/json");
  server.file("www.reddit.com/oembed", "reddit-oembed.json", "application/json");
  server.route("publish.x.com/oembed", (request, res) => {
    const id = /status%2F(\d+)/.exec(request.url ?? "")?.[1];
    const words: Record<string, string> = {
      "2126516146522210459":
        'Shipping the new widget CLI today.<br>Cold builds are 40% faster &amp; the CLI is <a href="https://x.com/hashtag/new?src=hash">#new</a>: <a href="https://t.co/guide">https://t.co/guide</a> <a href="https://t.co/quoted">https://t.co/quoted</a> <a href="https://t.co/photo">pic.twitter.com/photo</a>',
      "2126516146522210000": 'Coming soon <a href="https://t.co/lost">https://t.co/lost</a>',
    };
    const text = words[id ?? ""];
    const status = text !== undefined ? 200 : id === "3" ? 403 : id === "5" ? 503 : 404;
    res.writeHead(status, { "content-type": "application/json" });
    res.end(
      text === undefined
        ? "{}"
        : JSON.stringify({
            url: `https://x.com/example_user/status/${id}`,
            author_name: "Example User",
            author_url: "https://x.com/example_user",
            html: `<blockquote class="twitter-tweet"><p lang="en" dir="ltr">${text}</p>&mdash; Example User (@example_user) <a href="https://x.com/example_user/status/${id}">November 18, 2026</a></blockquote>`,
          }),
    );
  });
  const stubs: Record<string, string> = {
    guide: "https://www.example-docs.dev/guides/widget/?utm_source=x",
    quoted: "https://twitter.com/example_user/status/2126516146522210000",
    photo: "https://twitter.com/example_user/status/2126516146522210459/photo/1",
  };
  for (const [stub, to] of Object.entries(stubs)) {
    server.route(`t.co/${stub}`, (_req, res) => {
      res.writeHead(301, { location: to });
      res.end();
    });
  }
  server.route("x.com/example_user", (_req, res) => {
    res.writeHead(200, { "content-type": "text/html" });
    res.end("<html><head><title>X</title></head></html>");
  });
  server.route("developer.apple.com/tutorials/data/documentation/widgetkit/widget.json", (_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        abstract: [{ type: "text", text: "The content of a " }, { type: "codeVoice", code: "Widget" }, { type: "text", text: "." }],
        metadata: { title: "Widget", roleHeading: "Protocol", modules: [{ name: "WidgetKit" }], platforms: [{ name: "iOS", introducedAt: "14.0" }] },
        primaryContentSections: [{ kind: "declarations", declarations: [{ tokens: [{ kind: "keyword", text: "protocol" }, { kind: "text", text: " Widget" }] }] }],
      }),
    );
  });
  server.file("registry.npmjs.org/@example-org/widget/latest", "npm-registry.json", "application/json");
  server.file("accounts.example-idp.dev/signin", "login-wall.html", "text/html");
  server.route("docs.example-private.dev/d/abc", (_req, res) => {
    res.writeHead(302, { location: "https://accounts.example-idp.dev/signin?continue=x" });
    res.end();
  });
  server.route("gone.example-news.dev/post", (_req, res) => {
    res.writeHead(410, { "content-type": "text/html" });
    res.end("<title>Gone</title>");
  });
  server.route("flaky.example-news.dev/post", (_req, res) => {
    res.writeHead(503, { "content-type": "text/html" });
    res.end("busy");
  });
  server.route("redirect.example-news.dev/r", (_req, res) => {
    res.writeHead(301, { location: "https://blog.example-news.dev/2026/11/widget-2-4" });
    res.end();
  });
});
afterAll(() => server.close());

beforeEach(() => {
  const db = new Database(":memory:");
  for (const statement of MIGRATIONS) db.exec(statement);
  cache = new UnfurlCache<StoredPreview>(db, () => clock);
  unfurler = new Unfurler({ cache, ttlMs: 86_400_000, net: server.net, timeoutMs: 2_000 });
  server.hits.length = 0;
});

async function preview(url: string) {
  const outcome = await unfurler.unfurl(url);
  if (!outcome.ok) throw new Error(`no preview: ${outcome.reason}`);
  return outcome.preview;
}

describe("cleanText", () => {
  it("decodes entities left by double escaping", async () => {
    const { cleanText } = await import("../lib/metadata");
    expect(cleanText("this PR&#39;s base &amp; &quot;more&quot; &#x2014; done", 100)).toBe('this PR\'s base & "more" — done');
    expect(cleanText("AT&T &bogus;", 100)).toBe("AT&T &bogus;");
  });
});

describe("Unfurler", () => {
  it("reads a GitHub pull request page (gzip, large image, og:url)", async () => {
    const p = await preview("https://github.com/example-org/widget/pull/1234");
    expect(p.title).toBe("Fix flaky widget test on slow runners by example-user · Pull Request #1234 · example-org/widget");
    expect(p.description).toMatch(/^The widget render test waited/);
    expect(p.siteName).toBe("GitHub");
    expect(p.domain).toBe("github.com");
    expect(p.image).toMatchObject({ src: "https://opengraph.githubassets.com/0123456789abcdef/example-org/widget/pull/1234", width: 1200, height: 600 });
    expect(p.largeImage).toBe(true);
    // The real icon, not Safari's monochrome mask.
    expect(p.favicon).toBe("https://github.githubassets.com/favicons/favicon.svg");
    expect(p.themeColor).toBe("#1e2327");
  });

  it("reads an article: relative og:image, author, date", async () => {
    const p = await preview("https://blog.example-news.dev/2026/11/widget-2-4");
    expect(p.kind).toBe("article");
    expect(p.title).toBe("Widget 2.4: faster builds and a new CLI");
    expect(p.description).toMatch(/^Widget 2\.4 cuts cold builds/);
    expect(p.image?.src).toBe("https://blog.example-news.dev/images/widget-2-4-cover.jpg");
    expect(p.author).toBe("Jordan Example");
    expect(p.publishedAt).toBe("2026-11-18T08:30:00.000Z");
    expect(p.favicon).toBe("https://blog.example-news.dev/favicon-32.png");
  });

  it("follows a redirect and describes where it landed", async () => {
    const p = await preview("https://redirect.example-news.dev/r");
    expect(p.url).toBe("https://blog.example-news.dev/2026/11/widget-2-4");
  });

  it("falls back to <title> and the meta description, never to a random <img>", async () => {
    const p = await preview("https://docs.example-docs.dev/guide/install");
    expect(p.title).toBe("Installing the widget CLI — Example Docs");
    expect(p.description).toMatch(/^Install the widget CLI/);
    expect(p.image).toBeNull();
    expect(p.favicon).toBe("https://docs.example-docs.dev/static/favicon.png");
  });

  it("cuts very long titles and descriptions on a word boundary and cleans whitespace", async () => {
    const p = await preview("https://docs.example-docs.dev/long");
    expect(p.title.length).toBeLessThanOrEqual(200);
    expect(p.title.endsWith("…")).toBe(true);
    expect(p.description!.length).toBeLessThanOrEqual(400);
    expect(p.description).not.toMatch(/\s{2,}|\n/);
    expect(p.largeImage).toBe(false);
  });

  it("decodes a Latin-1 page", async () => {
    const p = await preview("https://cafe.example-food.dev/");
    expect(p.title).toBe("Café Münster - Speisekarte");
    expect(p.description).toBe("Frühstück, Kuchen und Käsespätzle.");
  });

  it("asks YouTube and Reddit over oEmbed without loading their pages", async () => {
    const video = await preview("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
    expect(video).toMatchObject({ title: "Widget 2.4 in ten minutes", kind: "video", siteName: "YouTube", author: "Example Channel" });
    expect(video.image?.src).toBe("https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg");
    const post = await preview("https://www.reddit.com/r/example/comments/1abcde/a_thread_title/");
    expect(post).toMatchObject({ title: "You can write a widget plugin in under fifty lines", kind: "post", author: "example_redditor" });
    expect(server.hits.some((hit) => hit.startsWith("www.youtube.com/watch"))).toBe(false);
    expect(server.hits.some((hit) => hit.startsWith("www.reddit.com/r/"))).toBe(false);
  });

  it("reads a post from oEmbed: words with readable links, what it has attached, what it quotes", async () => {
    const p = await preview("https://twitter.com/example_user/status/2126516146522210459?s=20");
    expect(p).toMatchObject({
      url: "https://x.com/example_user/status/2126516146522210459",
      title: "Example User (@example_user)",
      kind: "tweet",
      siteName: "X",
      image: null,
      publishedAt: "2026-11-18T00:00:00.000Z",
      post: {
        name: "Example User",
        handle: "@example_user",
        text: "Shipping the new widget CLI today.\nCold builds are 40% faster & the CLI is #new: example-docs.dev/guides/widget",
        media: "photo",
        quote: { name: "Example User", handle: "@example_user", text: "Coming soon" },
      },
    });
    // t.co says where a link leads; nobody goes there, and X's page is not asked.
    expect(server.hits.some((hit) => /^(x\.com|twitter\.com|www\.example-docs)/.test(hit))).toBe(false);
  });

  it("gives a post that is gone or protected no card, and asks again soon when X does not answer", async () => {
    expect(await unfurler.unfurl("https://x.com/example_user/status/1")).toEqual({ ok: false, reason: "post-gone" });
    expect(await unfurler.unfurl("https://x.com/example_user/status/3")).toEqual({ ok: false, reason: "post-gone" });
    expect(await unfurler.unfurl("https://x.com/example_user/status/5")).toEqual({ ok: false, reason: "post-unavailable" });
    expect(failureTtl("post-unavailable")).toBeLessThan(failureTtl("post-gone"));
    expect(await unfurler.unfurl("https://x.com/example_user")).toEqual({ ok: false, reason: "login-wall" });
  });

  it("reads Apple's documentation from the data its pages are drawn from", async () => {
    const p = await preview("https://developer.apple.com/documentation/WidgetKit/Widget/");
    expect(p).toMatchObject({ title: "Widget", description: "The content of a Widget.", kind: "reference", detail: "WidgetKit · Protocol · iOS 14.0", image: null, code: { lines: ["protocol Widget"] } });
  });

  it("mends the end that a chat left out of a link to Apple's documentation", async () => {
    const { appleDocsUrl } = await import("../lib/apple-docs");
    const whole = "https://developer.apple.com/tutorials/data/documentation/swiftui/view/onappear(perform:).json";
    expect(appleDocsUrl("https://developer.apple.com/documentation/swiftui/view/onappear(perform:")).toBe(whole);
    expect(appleDocsUrl("https://developer.apple.com/documentation/swiftui/view/onappear(perform")).toBe(whole);
    expect(appleDocsUrl("https://developer.apple.com/documentation/swiftui/view/onappear(perform:)")).toBe(whole);
    expect(appleDocsUrl("https://developer.apple.com/videos/play/wwdc2026/101")).toBeNull();
  });

  it("reads npm packages from the registry, not the bot-walled page", async () => {
    const p = await preview("https://www.npmjs.com/package/@example-org/widget");
    expect(p).toMatchObject({ title: "@example-org/widget", description: "Build widgets from the command line.", kind: "package", detail: "v2.4.0", siteName: "npm" });
    expect(server.hits.some((hit) => hit.startsWith("www.npmjs.com"))).toBe(false);
  });

  it("uses an advertised oEmbed endpoint to fill in a thin page", async () => {
    const p = await preview("https://video.example-media.dev/v/42");
    expect(p.title).toBe("A talk about widgets");
    expect(p.image?.src).toBe("https://video.example-media.dev/thumbs/42.jpg");
    expect(p.author).toBe("Example Speaker");
  });

  it("describes PDFs and images without downloading them", async () => {
    const pdf = await preview("https://cdn.example-files.dev/reports/q3-report.pdf");
    expect(pdf).toMatchObject({ kind: "file", title: "q3-report.pdf", mediaType: "application/pdf", fileSize: 125 });
    const image = await preview("https://cdn.example-files.dev/shots/before.png");
    expect(image).toMatchObject({ kind: "image", title: "before.png", mediaType: "image/png", largeImage: true });
    expect(image.image?.src).toBe("https://cdn.example-files.dev/shots/before.png");
  });

  it.each([
    ["https://api.example-service.dev/v1/data.json", "not-html"],
    ["https://app.example-spa.dev/", "no-metadata"],
    ["https://docs.example-private.dev/d/abc", "login-wall"],
    ["https://gone.example-news.dev/post", "http-410"],
    ["https://nowhere.example-news.dev/missing", "http-404"],
    ["http://localhost:5173/", "private-host"],
    ["https://example-org.slack.com/archives/C0/p1", "auth-walled"],
  ])("gives no card for %s (%s)", async (url, reason) => {
    expect(await unfurler.unfurl(url)).toEqual({ ok: false, reason });
  });

  it("caches successes and failures, and asks again after they expire", async () => {
    await preview("https://blog.example-news.dev/2026/11/widget-2-4");
    await unfurler.unfurl("https://gone.example-news.dev/post");
    const before = server.hits.length;
    await preview("https://blog.example-news.dev/2026/11/widget-2-4?utm_source=chat#top");
    await unfurler.unfurl("https://gone.example-news.dev/post");
    expect(server.hits.length).toBe(before);
    clock += 86_400_001;
    await preview("https://blog.example-news.dev/2026/11/widget-2-4");
    expect(server.hits.length).toBe(before + 1);
  });

  it("retries transient failures sooner than permanent ones", async () => {
    expect(failureTtl("http-503")).toBeLessThan(failureTtl("http-404"));
    expect(failureTtl("timeout")).toBeLessThan(failureTtl("no-metadata"));
    await unfurler.unfurl("https://flaky.example-news.dev/post");
    clock += 16 * 60_000;
    const before = server.hits.length;
    await unfurler.unfurl("https://flaky.example-news.dev/post");
    expect(server.hits.length).toBe(before + 1);
  });

  it("keeps a page that changes often for as long as it says, but ten minutes at least", async () => {
    expect(pageTtl(undefined)).toBeNull();
    expect(pageTtl("public, must-revalidate")).toBeNull();
    expect(pageTtl("private, NO-STORE")).toBe(600_000);
    expect(pageTtl("public, max-age=0, must-revalidate")).toBe(600_000);
    expect(pageTtl("public, s-maxage=5")).toBeNull();
    expect(pageTtl("max-age=3600")).toBe(3_600_000);
    server.route("live.example-news.dev/ticker", (_req, res) => {
      res.writeHead(200, { "content-type": "text/html", "cache-control": "no-store" });
      res.end("<title>Ticker</title>");
    });
    const asked = () => server.hits.filter((hit) => hit === "live.example-news.dev/ticker").length;
    expect((await preview("https://live.example-news.dev/ticker")).refreshAfter).toBe(600);
    clock += 599_000;
    await preview("https://live.example-news.dev/ticker");
    expect(asked()).toBe(1);
    clock += 2_000;
    await preview("https://live.example-news.dev/ticker");
    expect(asked()).toBe(2);
    // One that says nothing, or more than a day, is kept as before.
    expect(await preview("https://docs.example-docs.dev/guide/install")).not.toHaveProperty("refreshAfter");
  });

  it("gets the card of a page behind a sign-in whose site knows the plugin by its User-Agent", async () => {
    // Ids, colons, an @ and a | in the address, as such a site has them.
    const path = "/desk/@crew/request/_robot/bot:chat:00000000-aaaa:11111111-bbbb?f.type=conversation|request&f.kind=request";
    const agents: string[] = [];
    let isKnown = false;
    server.route("desk.example-corp.dev/desk/@crew/request/_robot/bot:chat:00000000-aaaa:11111111-bbbb", (req, res) => {
      agents.push(req.headers["user-agent"] ?? "");
      if (!isKnown || !agents.at(-1)!.endsWith(" (DoubbleVision Unfurler +https://github.com/trieloff/bb)")) {
        res.writeHead(302, { location: "https://corp.example-access.dev/cdn-cgi/access/login/desk.example-corp.dev?next=x" });
        res.end();
        return;
      }
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
      res.end(`<!doctype html><html><head><title>Example Customer: Open request</title><meta property="og:site_name" content="Example Desk">
        <meta property="og:title" content="Example Customer: Open request"><meta property="og:description" content="Request · 3 messages · Chat">
        <meta property="og:image" content="https://desk.example-corp.dev/card/abc.def.png"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630">
        <meta name="twitter:card" content="summary_large_image"></head><body></body></html>`);
    });
    server.route("corp.example-access.dev/cdn-cgi/access/login/desk.example-corp.dev", (_req, res) => {
      res.writeHead(200, { "content-type": "text/html" });
      res.end("<title>Sign in ・ Example Access</title>");
    });
    expect(await unfurler.unfurl(`https://desk.example-corp.dev${path}`)).toEqual({ ok: false, reason: "login-wall" });
    isKnown = true;
    clock += 86_400_001;
    expect(await preview(`https://desk.example-corp.dev${path}`)).toMatchObject({
      title: "Example Customer: Open request",
      description: "Request · 3 messages · Chat",
      siteName: "Example Desk",
      image: { src: "https://desk.example-corp.dev/card/abc.def.png", width: 1200, height: 630 },
      largeImage: true,
      refreshAfter: 600,
    });
    expect(server.hits.filter((hit) => hit.startsWith("desk.example-corp.dev/desk/"))).toEqual([`desk.example-corp.dev${path}`, `desk.example-corp.dev${path}`]);
  });

  it("asks once for concurrent requests of the same page", async () => {
    const results = await Promise.all([1, 2, 3].map(() => unfurler.unfurl("https://docs.example-docs.dev/guide/install")));
    expect(results.every((result) => result.ok)).toBe(true);
    expect(server.hits.filter((hit) => hit.startsWith("docs.example-docs.dev/guide/install"))).toHaveLength(1);
  });

  it("refuses private targets even when the name looks public (default network rule)", async () => {
    const strict = new Unfurler({ cache, ttlMs: 1, net: { ...server.net, allowAddress: undefined } });
    expect(await strict.unfurl("https://blog.example-news.dev/2026/11/widget-2-4")).toEqual({ ok: false, reason: "blocked-address" });
  });
});
