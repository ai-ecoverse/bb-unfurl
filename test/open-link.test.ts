// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { openThroughMessageLink } from "../lib/open-link";

function setup() {
  document.body.innerHTML = '<div data-markdown-preview><a id="source" href="https://example.com/a" target="_blank">a</a></div><a id="card" href="https://example.com/a">card</a>';
  const source = document.getElementById("source") as HTMLAnchorElement;
  const card = document.getElementById("card") as HTMLAnchorElement;
  const opened: string[] = [];
  // Stands in for bb's Markdown link handler, which routes to the built-in browser.
  source.addEventListener("click", (event) => {
    event.preventDefault();
    opened.push(source.href);
  });
  return { source, card, opened };
}

function click(card: HTMLAnchorElement, source: HTMLAnchorElement | null, init: MouseEventInit = {}) {
  let handled = false;
  card.addEventListener("click", (event) => {
    handled = openThroughMessageLink(event, source);
  }, { once: true });
  const event = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0, ...init });
  card.dispatchEvent(event);
  return { handled, prevented: event.defaultPrevented };
}

describe("openThroughMessageLink", () => {
  it("passes a plain click to bb's own link", () => {
    const { source, card, opened } = setup();
    expect(click(card, source)).toEqual({ handled: true, prevented: true });
    expect(opened).toEqual(["https://example.com/a"]);
  });

  it("leaves modified and secondary clicks to the card's anchor", () => {
    const { source, card, opened } = setup();
    for (const init of [{ metaKey: true }, { ctrlKey: true }, { shiftKey: true }, { altKey: true }, { button: 1 }]) {
      expect(click(card, source, init)).toEqual({ handled: false, prevented: false });
    }
    expect(opened).toEqual([]);
  });

  it("falls back to the card's anchor when the message link is gone", () => {
    const { source, card, opened } = setup();
    source.remove();
    expect(click(card, source)).toEqual({ handled: false, prevented: false });
    expect(click(card, null)).toEqual({ handled: false, prevented: false });
    expect(opened).toEqual([]);
  });
});
