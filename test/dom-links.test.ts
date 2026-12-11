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
