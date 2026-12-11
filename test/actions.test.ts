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
  it("says which button was clicked on which pull request", () => {
    const pr = prRef("https://github.com/example-org/widget/pull/1234/files")!;
    expect(actionMessage("merge", pr)).toBe(
      "Clicked **Merge** on the link preview for example-org/widget#1234: https://github.com/example-org/widget/pull/1234",
    );
    expect(actionMessage("close", pr)).toMatch(/^Clicked \*\*Close\*\*/);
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
    const text = actionMessage("merge", prRef("https://github.com/example-org/widget/pull/1")!);
    expect(isActionMessage(text)).toBe(true);
    expect(isActionMessage(text.replace(/\*\*/g, ""))).toBe(true);
    expect(isActionMessage("I clicked merge on the PR yesterday")).toBe(false);
    expect(isActionMessage("Received: Clicked Merge on the link preview for x")).toBe(false);
  });
});
