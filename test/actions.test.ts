// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { actionMessage, isActionMessage, prRef, threadIdOf } from "../lib/actions";

describe("prRef", () => {
  it("reads pull requests and their sub-pages", () => {
    expect(prRef("https://github.com/example-org/widget/pull/1234")).toEqual({
      owner: "example-org",
      repo: "widget",
      number: 1234,
      url: "https://github.com/example-org/widget/pull/1234",
    });
    expect(prRef("https://github.com/example-org/widget/pull/1234/files?w=1#diff")?.url).toBe("https://github.com/example-org/widget/pull/1234");
  });

  it.each([
    "https://github.com/example-org/widget/issues/56",
    "https://github.com/example-org/widget/actions/runs/1",
    "https://github.com/example-org/widget/pull/0",
    "https://github.com/example-org/widget/pull/12abc",
    "https://gitlab.example-git.dev/example-org/widget/pull/1",
    "https://github.com.evil.example-news.dev/o/r/pull/1",
  ])("ignores %s", (url) => {
    expect(prRef(url)).toBeNull();
  });
});

describe("actionMessage", () => {
  it("asks the agent to act and says the button did nothing on GitHub", () => {
    const pr = prRef("https://github.com/example-org/widget/pull/1234/files")!;
    expect(actionMessage("merge", pr)).toBe(
      "Merge example-org/widget#1234: https://github.com/example-org/widget/pull/1234\n\n" +
        "(Sent with the **Merge** button on this pull request's link preview. The button only sends this message and changes nothing on GitHub, so merge it yourself.)",
    );
    expect(actionMessage("close", pr)).toBe(
      "Close example-org/widget#1234 without merging it: https://github.com/example-org/widget/pull/1234\n\n" +
        "(Sent with the **Close** button on this pull request's link preview. The button only sends this message and changes nothing on GitHub, so close it yourself.)",
    );
  });
});

describe("threadIdOf", () => {
  it("reads the thread from the timeline row", () => {
    document.body.innerHTML =
      '<div data-timeline-row-id="thr_abc123def4:assistant:kind:assistant|turn:t1"><div data-markdown-preview><a href="#">x</a></div></div><a id="outside" href="#">y</a>';
    expect(threadIdOf(document.querySelector("[data-markdown-preview] a"))).toBe("thr_abc123def4");
    expect(threadIdOf(document.getElementById("outside"))).toBeNull();
  });
});

describe("isActionMessage", () => {
  it("recognises click messages as written and as rendered", () => {
    const pr = prRef("https://github.com/example-org/widget/pull/1")!;
    for (const action of ["merge", "close"] as const) {
      const text = actionMessage(action, pr);
      expect(isActionMessage(text)).toBe(true);
      // Rendered: no Markdown, and the paragraphs run together in textContent.
      expect(isActionMessage(text.replace(/\*\*/g, "").replace(/\n+/g, ""))).toBe(true);
    }
    expect(isActionMessage("Merge example-org/widget#1: https://github.com/example-org/widget/pull/1 once CI is green")).toBe(false);
    expect(isActionMessage("Received: Merge example-org/widget#1: https://github.com/example-org/widget/pull/1")).toBe(false);
    expect(isActionMessage("I clicked merge on the PR yesterday")).toBe(false);
  });

  it("still recognises the older click messages", () => {
    const old = "Clicked **Merge** on the link preview for example-org/widget#1: https://github.com/example-org/widget/pull/1";
    expect(isActionMessage(old)).toBe(true);
    expect(isActionMessage(old.replace(/\*\*/g, ""))).toBe(true);
    expect(isActionMessage("Received: Clicked Merge on the link preview for x")).toBe(false);
  });
});
