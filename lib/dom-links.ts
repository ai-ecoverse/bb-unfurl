// Finding the links in one rendered message and deciding how each unfurls.
//
// Works on the DOM bb already rendered, so nothing about how a message is
// written changes: an ordinary link is enough. Pure DOM, no React, so the
// tests run it over Markdown rendered into jsdom.

/** Elements this plugin inserts; every scan skips them. */
export const OWN_ATTRIBUTE = "data-bb-unfurl";

/** A link in the message, with what to do about it. */
export interface MessageLink {
  anchor: HTMLAnchorElement;
  href: string;
  /** Cache key from the URL policy; duplicates share it. */
  key: string;
  /** Alone on its line: gets an inline card under its paragraph. */
  standalone: boolean;
  /** The paragraph a standalone card goes after; null for a card at the end of the message. */
  block: HTMLElement | null;
  /** The other plugin's card owns hover and touch for this link. */
  claimed: boolean;
}

export interface ScanLimits {
  /** Inline cards per message; later standalone links behave like inline ones. */
  maxStandalone: number;
  /** Compact cards under a message on touch screens. */
  maxCompact: number;
  /**
   * Hover-capable devices: a message whose only unfurlable link sits in
   * running text gets that link's card at the end of the message.
   */
  singleLink?: boolean;
}

export interface ScanResult {
  /**
   * Links that get an inline card, in order, de-duplicated: standalone links
   * (after their paragraph), or a message's only link (`block` null, at the end).
   */
  standalone: MessageLink[];
  /** Links in running text, de-duplicated, excluding ones that already have a card. */
  inline: MessageLink[];
  /** The first `maxCompact` unclaimed `inline` links: the touch-screen card list. */
  compact: MessageLink[];
  /** Every eligible anchor, duplicates included (hover works on each). */
  all: MessageLink[];
}

export type Classify = (href: string) =>
  | { ok: true; key: string; url: string; claimed?: boolean }
  | { ok: false };

const CODE = "pre, code, kbd, samp";
/** Blocks a link can stand alone in. Lists and tables stay inline: a list of ten links is not ten cards. */
const STANDALONE_PARENTS = new Set(["P"]);
/** Inline wrappers that may surround a standalone link: `**https://…**`. */
const WRAPPERS = new Set(["STRONG", "B", "EM", "I", "SPAN", "U", "DEL", "S", "MARK"]);
/** Text that can sit next to a standalone link without making it running text. */
const PUNCTUATION = /^[\s.,;:!?)(\]\[<>"'«»“”‘’·•–—-]*$/u;

function isOwn(node: Node | null): boolean {
  for (let el = node instanceof Element ? node : node?.parentElement ?? null; el; el = el.parentElement) {
    if (el.hasAttribute(OWN_ATTRIBUTE)) return true;
  }
  return false;
}

/** The nodes on the same visual line as `anchor` inside `block`, split at `<br>` and newlines. */
function lineOf(block: HTMLElement, anchor: HTMLAnchorElement): Node[] {
  // Flatten to leaves (text, <br>, the anchor as one unit, other elements as units).
  const leaves: Node[] = [];
  const walk = (node: Node) => {
    if (node === anchor) {
      leaves.push(node);
      return;
    }
    if (node.nodeType === 3) {
      const text = node.textContent ?? "";
      const parts = text.split("\n");
      parts.forEach((part, index) => {
        if (index > 0) leaves.push(block.ownerDocument.createElement("br"));
        if (part !== "") leaves.push(block.ownerDocument.createTextNode(part));
      });
      return;
    }
    if (node instanceof Element) {
      if (node.tagName === "BR") {
        leaves.push(node);
        return;
      }
      if (isOwn(node)) return;
      if (WRAPPERS.has(node.tagName)) {
        node.childNodes.forEach(walk);
        return;
      }
      leaves.push(node);
    }
  };
  block.childNodes.forEach(walk);
  const at = leaves.indexOf(anchor);
  if (at === -1) return [];
  let start = at;
  while (start > 0 && !(leaves[start - 1] instanceof Element && (leaves[start - 1] as Element).tagName === "BR")) start--;
  let end = at;
  while (end < leaves.length - 1 && !(leaves[end + 1] instanceof Element && (leaves[end + 1] as Element).tagName === "BR")) end++;
  return leaves.slice(start, end + 1);
}

/** Alone on its line: the line holds this anchor and at most punctuation or whitespace. */
export function isStandalone(anchor: HTMLAnchorElement, root: Element): HTMLElement | null {
  const block = anchor.parentElement?.closest("p, li, td, th, h1, h2, h3, h4, h5, h6, dt, dd, figcaption, summary");
  if (!(block instanceof HTMLElement) || !root.contains(block)) return null;
  if (!STANDALONE_PARENTS.has(block.tagName)) return null;
  if (block.closest("li, td, th") !== null) return null;
  // Every element between the anchor and the block must be a plain inline wrapper.
  for (let el = anchor.parentElement; el && el !== block; el = el.parentElement) {
    if (!WRAPPERS.has(el.tagName)) return null;
  }
  const line = lineOf(block, anchor);
  if (line.length === 0) return null;
  for (const node of line) {
    if (node === anchor) continue;
    if (node.nodeType === 3 && PUNCTUATION.test(node.textContent ?? "")) continue;
    return null;
  }
  return block;
}

function eligible(anchor: HTMLAnchorElement): boolean {
  if (isOwn(anchor)) return false;
  if (anchor.closest(CODE) !== null) return false;
  // A linked image is an image, not a link to preview.
  if (anchor.querySelector("img, video, picture, svg") !== null) return false;
  // Headings are navigation (`#anchor` links), not content.
  if (anchor.closest("h1, h2, h3, h4, h5, h6") !== null && anchor.getAttribute("href")?.startsWith("#")) return false;
  const raw = anchor.getAttribute("href");
  return raw !== null && /^https?:\/\//i.test(raw.trim());
}

/** Scan one rendered Markdown root (one message). */
export function scanMessage(root: Element, classify: Classify, limits: ScanLimits): ScanResult {
  const all: MessageLink[] = [];
  for (const anchor of Array.from(root.querySelectorAll<HTMLAnchorElement>("a[href]"))) {
    if (!eligible(anchor)) continue;
    const verdict = classify(anchor.href);
    if (!verdict.ok) continue;
    const block = isStandalone(anchor, root);
    all.push({
      anchor,
      href: verdict.url,
      key: verdict.key,
      standalone: block !== null,
      block,
      claimed: verdict.claimed === true,
    });
  }
  const carded = new Set<string>();
  const standalone: MessageLink[] = [];
  const distinct = new Set(all.map((link) => link.key));
  if (limits.singleLink && limits.maxStandalone > 0 && distinct.size === 1) {
    // One link, however often it repeats: a card for it, under its own paragraph
    // when it stands alone there, else at the end of the message.
    const first = all.find((link) => link.standalone) ?? { ...all[0]!, block: null };
    return { standalone: [first], inline: [], compact: [], all };
  }
  for (const link of all) {
    if (!link.standalone || carded.has(link.key)) continue;
    if (standalone.length >= limits.maxStandalone) break;
    // Two standalone links in one paragraph (on separate lines) share one
    // insertion point; each still gets its own card, in order.
    carded.add(link.key);
    standalone.push(link);
  }
  const seen = new Set<string>(carded);
  const inline: MessageLink[] = [];
  for (const link of all) {
    if (seen.has(link.key)) continue;
    seen.add(link.key);
    inline.push({ ...link, standalone: false, block: null });
  }
  const compact = inline.filter((link) => !link.claimed).slice(0, Math.max(0, limits.maxCompact));
  return { standalone, inline, compact, all };
}

/** Message Markdown roots in bb's timeline (user and assistant messages). */
export const MESSAGE_ROOT_SELECTOR = "[data-message-column] [data-markdown-preview]";
/** Any rendered Markdown, for hovercards. */
export const MARKDOWN_SELECTOR = "[data-markdown-preview]";
