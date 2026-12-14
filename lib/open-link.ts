// Opening a card's link the way bb opens the message link it came from.
//
// The overlay renders at the app root, outside the thread surface, so its
// `UrlLink` only knows the app-wide fallback: the system browser. bb's own
// Markdown link in the message sits inside the thread surface and knows the
// built-in browser and the user's "open links in bb" setting. A plain click on
// a card is therefore passed on to that link, which does what a click on it
// would. Modified clicks (new tab, download, …) stay with the card's anchor.

interface ClickLike {
  defaultPrevented: boolean;
  button: number;
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  preventDefault(): void;
}

/** Hands a plain primary click to bb's own link. Returns true when it did. */
export function openThroughMessageLink(event: ClickLike, source: HTMLAnchorElement | null | undefined): boolean {
  if (event.defaultPrevented || event.button !== 0) return false;
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return false;
  if (!source?.isConnected) return false;
  event.preventDefault();
  source.click();
  return true;
}
