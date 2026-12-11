// @vitest-environment jsdom
import { marked } from "marked";
import { describe, expect, it } from "vitest";
import { activeClaims, compileClaims } from "../lib/claims";
import { OWN_ATTRIBUTE, scanMessage, type Classify } from "../lib/dom-links";
import { checkUrl } from "../lib/url-policy";
import { MESSAGES } from "./fixtures/messages";

const claimed = compileClaims(activeClaims(["link-hovercards"]));
const classify: Classify = (href) => {
  const verdict = checkUrl(href, { appOrigin: window.location.origin });
  if (!verdict.ok) return { ok: false };
  return { ok: true, url: verdict.url, key: verdict.key, claimed: claimed.some((pattern) => pattern.test(verdict.url)) };
};

/** Render Markdown the way bb's message view does (GFM, soft breaks kept as newlines). */
function render(markdown: string, breaks = false): HTMLElement {
  const root = document.createElement("div");
  root.setAttribute("data-markdown-preview", "");
  root.innerHTML = marked.parse(markdown, { gfm: true, breaks, async: false }) as string;
  document.body.replaceChildren(root);
  return root;
}

const limits = { maxStandalone: 3, maxCompact: 4 };

describe("scanMessage over message fixtures", () => {
  for (const fixture of MESSAGES) {
    for (const breaks of [false, true]) {
      it(`${fixture.name}${breaks ? " (breaks as <br>)" : ""}`, () => {
        const result = scanMessage(render(fixture.markdown, breaks), classify, limits);
        expect(result.standalone.map((link) => link.href)).toEqual(fixture.standalone);
        expect(result.inline.map((link) => link.href)).toEqual(fixture.inline);
        if (fixture.compact !== undefined) expect(result.compact.map((link) => link.href)).toEqual(fixture.compact);
        for (const link of result.standalone) expect(link.block?.tagName).toBe("P");
      });
    }
  }
});

describe("scanMessage details", () => {
  it("never reads its own inserted cards", () => {
    const root = render("https://blog.example-news.dev/a");
    const slot = document.createElement("div");
    slot.setAttribute(OWN_ATTRIBUTE, "card");
    slot.innerHTML = '<p><a href="https://blog.example-news.dev/inside-card">title</a></p>';
    root.append(slot);
    const result = scanMessage(root, classify, limits);
    expect(result.all.map((link) => link.href)).toEqual(["https://blog.example-news.dev/a"]);
  });

  it("caps the compact list and leaves claimed links out of it", () => {
    const markdown = Array.from({ length: 8 }, (_, i) => `see https://blog.example-news.dev/${i} and`).join(" ");
    const result = scanMessage(render(`${markdown} https://github.com/example-org/widget/pull/1`), classify, limits);
    expect(result.inline).toHaveLength(9);
    expect(result.compact.map((link) => link.href)).toEqual([0, 1, 2, 3].map((i) => `https://blog.example-news.dev/${i}`));
  });

  it("keeps claimed standalone links as cards", () => {
    const result = scanMessage(render("https://github.com/example-org/widget/pull/1234"), classify, limits);
    expect(result.standalone).toHaveLength(1);
    expect(result.standalone[0]!.claimed).toBe(true);
  });

  it("turns standalone cards off with a cap of zero", () => {
    const result = scanMessage(render("https://blog.example-news.dev/a"), classify, { maxStandalone: 0, maxCompact: 4 });
    expect(result.standalone).toEqual([]);
    expect(result.inline.map((link) => link.href)).toEqual(["https://blog.example-news.dev/a"]);
  });
});

describe("a message's only link (hover-capable devices)", () => {
  const desktop = { maxStandalone: 3, maxCompact: 0, singleLink: true };
  const scan = (markdown: string) => scanMessage(render(markdown), classify, desktop);

  it("gives one inline link a card at the end of the message", () => {
    const result = scan("I rebased onto `main` and the [CI run](https://github.com/example-org/widget/actions/runs/1234567890) is green.");
    expect(result.standalone.map((link) => link.href)).toEqual(["https://github.com/example-org/widget/actions/runs/1234567890"]);
    expect(result.standalone[0]!.block).toBeNull();
    expect(result.inline).toEqual([]);
  });

  it("keeps two inline links on hover", () => {
    const result = scan("See [the post](https://blog.example-news.dev/a) and [the docs](https://docs.example-docs.dev/guide).");
    expect(result.standalone).toEqual([]);
    expect(result.inline.map((link) => link.href)).toEqual(["https://blog.example-news.dev/a", "https://docs.example-docs.dev/guide"]);
  });

  it("counts a repeated link once", () => {
    const result = scan(
      "The [post](https://blog.example-news.dev/a?utm_source=chat) explains it, and [the same post](https://blog.example-news.dev/a#details) has the numbers.",
    );
    expect(result.standalone.map((link) => link.href)).toEqual(["https://blog.example-news.dev/a?utm_source=chat"]);
  });

  it("does not count links in code", () => {
    const result = scan(
      "Run `curl https://api.example-service.dev/v1/status`, then read [the docs](https://docs.example-docs.dev/guide).\n\n```sh\nopen https://blog.example-news.dev/a\n```",
    );
    expect(result.standalone.map((link) => link.href)).toEqual(["https://docs.example-docs.dev/guide"]);
  });

  it("does not count links the policy skips or linked images", () => {
    const result = scan(
      "Dev server at http://localhost:5173/, badge [![ci](https://img.example-ci.dev/b.svg)](https://ci.example-ci.dev/x), notes in [the post](https://blog.example-news.dev/a).",
    );
    expect(result.standalone.map((link) => link.href)).toEqual(["https://blog.example-news.dev/a"]);
  });

  it("gives a claimed link its card too", () => {
    const result = scan("I opened [PR #1234](https://github.com/example-org/widget/pull/1234) for it.");
    expect(result.standalone).toHaveLength(1);
    expect(result.standalone[0]!.claimed).toBe(true);
  });

  it("keeps a standalone only link under its own paragraph", () => {
    const result = scan("Here it is:\n\nhttps://blog.example-news.dev/a\n\nMore text after.");
    expect(result.standalone[0]!.block?.tagName).toBe("P");
  });

  it("applies to a single link in a list item or table", () => {
    expect(scan("- https://github.com/example-org/widget/pull/9").standalone).toHaveLength(1);
    expect(scan("| PR |\n| --- |\n| https://github.com/example-org/widget/pull/9 |").standalone).toHaveLength(1);
  });

  it("stays off on touch screens and when inline cards are off", () => {
    const markdown = "See [the post](https://blog.example-news.dev/a).";
    expect(scanMessage(render(markdown), classify, { maxStandalone: 3, maxCompact: 4 }).compact).toHaveLength(1);
    expect(scanMessage(render(markdown), classify, { ...desktop, maxStandalone: 0 }).standalone).toEqual([]);
  });
});
