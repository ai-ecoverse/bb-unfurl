// bb-plugin-unfurl — frontend entry.
//
// One app overlay watches bb's rendered messages. It never changes how a
// message is written or parsed: it reads the links bb already rendered and
//
//  - puts an inline preview card under a link that stands on its own line,
//  - shows the same card on hover for a link inside running text,
//  - on touch screens (no hover), lists compact cards under the message for
//    the links in its running text, so a tap still just opens the link.
//
// Cards are React portals into small <div data-bb-unfurl> slots this overlay
// inserts beside bb's nodes; it never moves or edits bb's own elements.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { definePluginApp, useRealtime, useRpc } from "@get-bb/plugin-sdk/app";
import type { Preview, UnfurlConfig } from "./contract";
import type { rpcContract } from "./server";
import { CardFrame, CardSkeleton, CompactCard, PreviewCard } from "@/components/preview-card";
import { useMediaQuery } from "@/components/ui/hooks/use-media-query";
import { compilePatterns, checkUrl } from "@/lib/url-policy";
import { MESSAGE_ROOT_SELECTOR, MARKDOWN_SELECTOR, OWN_ATTRIBUTE, scanMessage, type Classify, type MessageLink } from "@/lib/dom-links";
import { KeyedStore, PreviewStore } from "@/lib/preview-store";
type PrInfo = { state: "open" | "merged" | "closed" | null; threads: string[]; pending: boolean };
import { isActionMessage, prRef, threadIdOf, type PrAction } from "@/lib/actions";
import { PrActions } from "@/components/pr-actions";
import { usePortalScopeProps } from "@/lib/portal-scope";

declare const __BB_PLUGIN_ID__: string | undefined;
const PLUGIN_ID = typeof __BB_PLUGIN_ID__ === "string" ? __BB_PLUGIN_ID__ : "unfurl";

/** Touch screens: no hover to rely on. Media features, never the user agent. */
const TOUCH_QUERY = "(hover: none), (pointer: coarse)";
/** A message must sit still this long before its links are read (streaming replies change). */
const SETTLE_MS = 450;
const HOVER_OPEN_MS = 380;
const HOVER_CLOSE_MS = 220;
const HOVER_WIDTH = 400;

// ---------------------------------------------------------------------------
// Shared state

let store: PreviewStore | null = null;

function usePreviewStore(): PreviewStore {
  const rpc = useRpc<typeof rpcContract>();
  if (store === null) store = new PreviewStore((url) => rpc.call("unfurl", { url }));
  return store;
}

function usePreview(key: string, url: string, active: boolean) {
  const previews = usePreviewStore();
  const subscribe = useCallback((notify: () => void) => previews.subscribe(key, notify), [previews, key]);
  const result = useSyncExternalStore(subscribe, () => previews.peek(key));
  useEffect(() => {
    if (active) previews.request(key, url);
  }, [active, previews, key, url]);
  return result;
}

let prStates: KeyedStore<PrInfo> | null = null;

function usePrStateStore(): KeyedStore<PrInfo> {
  const rpc = useRpc<typeof rpcContract>();
  if (prStates === null) {
    prStates = new KeyedStore<PrInfo>(
      (url) => rpc.call("prState", { url }),
      // Open (or unknown) PRs change, and threads start working on them: ask again after a minute.
      (result) => (result.pending ? 10_000 : result.state === null || result.state === "open" ? 60_000 : 10 * 60_000),
      () => ({ state: null, threads: [], pending: false }),
    );
  }
  return prStates;
}

/** Merge / Close (and the PR's state, when bb's GitHub plugin can tell) for a pull request link in a thread's timeline. */
function usePrActions(anchor: HTMLAnchorElement, url: string, enabled: boolean, active: boolean) {
  const rpc = useRpc<typeof rpcContract>();
  const states = usePrStateStore();
  const pr = prRef(url);
  const threadId = pr === null ? null : threadIdOf(anchor);
  const key = pr?.url ?? "";
  const subscribe = useCallback((notify: () => void) => (key === "" ? () => {} : states.subscribe(key, notify)), [states, key]);
  const state = useSyncExternalStore(subscribe, () => (key === "" ? null : states.peek(key)));
  useEffect(() => {
    if (active && key !== "") states.request(key, key);
  }, [active, states, key]);
  // The server is still finding which threads work on this PR: ask again shortly.
  const pending = state?.pending === true;
  useEffect(() => {
    if (!active || !pending || key === "") return;
    const timer = window.setTimeout(() => states.request(key, key), 10_500);
    return () => window.clearTimeout(timer);
    // `state` is a new object per answer, so each pending answer schedules the next ask.
  }, [active, pending, state, states, key]);
  if (pr === null || threadId === null) return undefined;
  const known = state?.state ?? null;
  // Threads that own this PR, other than the one showing the card.
  const elsewhere = (state?.threads ?? []).filter((id) => id !== threadId);
  if (!enabled && known === null && elsewhere.length === 0) return undefined;
  const send = (action: PrAction) =>
    rpc.call("prAction", { threadId, url: pr.url, action }).then((result) => ({ queued: result.delivery === "queued" }));
  return <PrActions send={send} state={known} buttons={enabled} threads={elsewhere} />;
}

function useConfig(): UnfurlConfig | null {
  const rpc = useRpc<typeof rpcContract>();
  const [config, setConfig] = useState<UnfurlConfig | null>(null);
  const load = useCallback(() => {
    rpc.call("config").then(setConfig, () => {
      /* No config, no cards: the plain links stay. */
    });
  }, [rpc]);
  useEffect(load, [load]);
  useRealtime("config", load);
  return config;
}

function makeClassifier(config: UnfurlConfig): Classify {
  const skip = compilePatterns(config.skip);
  const claimed = compilePatterns(config.claimed);
  const appOrigin = typeof window === "undefined" ? null : window.location.origin;
  return (href) => {
    const verdict = checkUrl(href, { appOrigin, skip });
    if (!verdict.ok) return { ok: false };
    return { ok: true, url: verdict.url, key: verdict.key, claimed: claimed.some((pattern) => pattern.test(verdict.url)) };
  };
}

/** Visible (or about to scroll into view): only then is a preview fetched. */
function useInView(target: Element | null): boolean {
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    if (seen || target === null) return;
    if (typeof IntersectionObserver === "undefined") {
      setSeen(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setSeen(true);
          observer.disconnect();
        }
      },
      { rootMargin: "0px 0px 240px 0px" },
    );
    observer.observe(target);
    return () => observer.disconnect();
  }, [seen, target]);
  return seen;
}

// ---------------------------------------------------------------------------
// Cards in the message flow

function StandaloneSlot({ link, prActions }: { link: MessageLink; prActions: boolean }) {
  const visible = useInView(link.anchor);
  const result = usePreview(link.key, link.href, visible);
  const actions = usePrActions(link.anchor, link.href, prActions, visible);
  if (result === null || !result.ok) return null;
  return (
    <CardFrame>
      <div className="mb-2 mt-1">
        <PreviewCard preview={result.preview} href={link.anchor.href} source={link.anchor} actions={actions} />
      </div>
    </CardFrame>
  );
}

function CompactItem({ link, visible, prActions }: { link: MessageLink; visible: boolean; prActions: boolean }) {
  const result = usePreview(link.key, link.href, visible);
  const actions = usePrActions(link.anchor, link.href, prActions, visible);
  if (result === null || !result.ok) return null;
  return <CompactCard preview={result.preview} href={link.anchor.href} source={link.anchor} actions={actions} />;
}

function CompactSlot({ links, root, prActions }: { links: MessageLink[]; root: Element; prActions: boolean }) {
  const visible = useInView(root);
  return (
    <div className="mt-2 flex max-w-[520px] flex-col gap-1.5 empty:hidden">
      {links.map((link) => (
        <CompactItem key={link.key} link={link} visible={visible} prActions={prActions} />
      ))}
    </div>
  );
}

interface Slot {
  id: string;
  element: HTMLElement;
  kind: "card" | "strip";
  links: MessageLink[];
  root: Element;
}

function createSlot(kind: Slot["kind"], key: string): HTMLElement {
  const element = document.createElement("div");
  element.setAttribute(OWN_ATTRIBUTE, kind);
  element.setAttribute("data-bb-unfurl-key", key);
  element.setAttribute("data-bb-plugin-root", "");
  element.setAttribute("data-bb-plugin", PLUGIN_ID);
  element.setAttribute("contenteditable", "false");
  return element;
}

/** Keeps the slots of one message root in place; returns them. */
function placeSlots(root: Element, standalone: MessageLink[], compact: MessageLink[], touch: boolean): Slot[] {
  const existing = new Map<string, HTMLElement>();
  for (const element of Array.from(root.querySelectorAll<HTMLElement>(`[${OWN_ATTRIBUTE}]`))) {
    existing.set(`${element.getAttribute(OWN_ATTRIBUTE)}:${element.getAttribute("data-bb-unfurl-key")}`, element);
  }
  const slots: Slot[] = [];
  const keep = new Set<HTMLElement>();
  let previous: { block: HTMLElement; after: HTMLElement } | null = null;
  for (const link of standalone) {
    const id = `card:${link.key}`;
    const element = existing.get(id) ?? createSlot("card", link.key);
    keep.add(element);
    const block = link.block;
    if (block === null) {
      // A message's only link, inside running text: its card goes under the message.
      if (root.lastChild !== element) root.append(element);
      slots.push({ id: `${id}@end:${blockId(root)}`, element, kind: "card", links: [link], root });
      continue;
    }
    // After the paragraph, or after the previous card of the same paragraph.
    const after: HTMLElement = previous !== null && previous.block === block ? previous.after : block;
    if (after.nextSibling !== element) after.after(element);
    previous = { block, after: element };
    slots.push({ id: `${id}@${blockId(block)}`, element, kind: "card", links: [link], root });
  }
  if (touch && compact.length > 0) {
    const key = "strip";
    const element = existing.get(`strip:${key}`) ?? createSlot("strip", key);
    if (root.lastChild !== element) root.append(element);
    keep.add(element);
    slots.push({ id: `strip@${blockId(root)}`, element, kind: "strip", links: compact, root });
  }
  for (const element of existing.values()) if (!keep.has(element)) element.remove();
  return slots;
}

const ids = new WeakMap<Element, string>();
let nextId = 0;
function blockId(element: Element): string {
  let id = ids.get(element);
  if (id === undefined) {
    id = String(nextId++);
    ids.set(element, id);
  }
  return id;
}

/** What a message's own content looks like; our slots excluded, so rendering a card does not count as a change. */
function signature(root: Element): string {
  let text = 0;
  let hrefs = "";
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode: (node) =>
      node instanceof Element && node.hasAttribute(OWN_ATTRIBUTE) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
  });
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    if (node.nodeType === 3) text += node.textContent?.length ?? 0;
    else if (node instanceof HTMLAnchorElement) hrefs += `${node.getAttribute("href")}|`;
  }
  return `${text}:${hrefs}`;
}

function MessageCards({ config, touch }: { config: UnfurlConfig; touch: boolean }) {
  const classify = useMemo(() => makeClassifier(config), [config]);
  const [slots, setSlots] = useState<Slot[]>([]);
  const carded = useRef(new WeakSet<HTMLAnchorElement>());

  useEffect(() => {
    const standaloneOn = config.standalone && config.maxStandalone > 0;
    const stripOn = touch && config.touchCards && config.maxCompact > 0;
    const perRoot = new Map<Element, Slot[]>();
    const pending = new Map<Element, { sig: string; timer: number }>();
    let frame = 0;

    const publish = () => {
      const all: Slot[] = [];
      for (const [root, rootSlots] of perRoot) {
        if (!root.isConnected) perRoot.delete(root);
        else all.push(...rootSlots.filter((slot) => slot.element.isConnected));
      }
      setSlots(all);
    };

    const scan = (root: Element) => {
      if (!root.isConnected) {
        perRoot.delete(root);
        return;
      }
      if (isActionMessage(root.textContent)) {
        perRoot.set(root, placeSlots(root, [], [], false));
        return;
      }
      const result = scanMessage(root, classify, {
        maxStandalone: standaloneOn ? config.maxStandalone : 0,
        singleLink: !touch && config.singleLinkCard,
        maxCompact: stripOn ? config.maxCompact : 0,
      });
      // A link with a card under it needs no hovercard: every copy of it in the message.
      const withCard = new Set(result.standalone.map((link) => link.key));
      for (const link of result.all) if (withCard.has(link.key)) carded.current.add(link.anchor);
      const placed = placeSlots(root, result.standalone, stripOn ? result.compact : [], stripOn);
      perRoot.set(root, placed);
    };

    const signatures = new WeakMap<Element, string>();

    /** Scan `root` once it has sat still: right away the first time, after SETTLE_MS while it changes. */
    const settle = (root: Element) => {
      const sig = signature(root);
      const waiting = pending.get(root);
      if (waiting !== undefined && waiting.sig === sig) return;
      const placed = perRoot.get(root);
      if (waiting === undefined && signatures.get(root) === sig && placed?.every((slot) => slot.element.isConnected)) return;
      if (waiting !== undefined) window.clearTimeout(waiting.timer);
      const first = !signatures.has(root);
      const timer = window.setTimeout(() => {
        pending.delete(root);
        if (!root.isConnected) return;
        const now = signature(root);
        if (now !== sig) {
          settle(root);
          return;
        }
        signatures.set(root, sig);
        scan(root);
        publish();
      }, first && waiting === undefined ? 120 : SETTLE_MS);
      pending.set(root, { sig, timer });
    };

    // Only the messages a mutation touched are looked at again, so a reply
    // streaming in one thread does not re-read every message on screen.
    const dirty = new Set<Element>();
    let removed = false;
    const sweep = () => {
      frame = 0;
      for (const root of dirty) settle(root);
      dirty.clear();
      if (!removed) return;
      removed = false;
      let dropped = false;
      for (const root of perRoot.keys()) {
        if (!root.isConnected) {
          perRoot.delete(root);
          dropped = true;
        }
      }
      if (dropped) publish();
    };
    const own = (node: Node) => node instanceof Element && node.hasAttribute(OWN_ATTRIBUTE);
    const collect = (node: Node) => {
      const element = node instanceof Element ? node : node.parentElement;
      if (element === null) return;
      const root = element.closest(MESSAGE_ROOT_SELECTOR);
      if (root !== null) dirty.add(root);
      else if (node instanceof Element) for (const inner of Array.from(node.querySelectorAll(MESSAGE_ROOT_SELECTOR))) dirty.add(inner);
    };

    const observer = new MutationObserver((mutations) => {
      for (const mutation of mutations) {
        const target = mutation.target instanceof Element ? mutation.target : mutation.target.parentElement;
        // Our own slots rendering cards is not a change to the message.
        if (target?.closest(`[${OWN_ATTRIBUTE}]`)) continue;
        if (mutation.type === "characterData") {
          collect(mutation.target);
          continue;
        }
        let foreign = false;
        for (const node of Array.from(mutation.addedNodes)) {
          if (own(node)) continue;
          foreign = true;
          collect(node);
        }
        for (const node of Array.from(mutation.removedNodes)) {
          // A card slot that went away with something else: put it back if the message is still here.
          if (own(node)) collect(mutation.target);
          else {
            foreign = true;
            removed = true;
          }
        }
        if (foreign) collect(mutation.target);
      }
      if ((dirty.size > 0 || removed) && frame === 0) frame = window.requestAnimationFrame(sweep);
    });
    observer.observe(document.body, { childList: true, subtree: true, characterData: true });
    for (const root of Array.from(document.querySelectorAll(MESSAGE_ROOT_SELECTOR))) dirty.add(root);
    sweep();

    return () => {
      observer.disconnect();
      if (frame !== 0) window.cancelAnimationFrame(frame);
      for (const { timer } of pending.values()) window.clearTimeout(timer);
      for (const element of Array.from(document.querySelectorAll(`[${OWN_ATTRIBUTE}]`))) element.remove();
      setSlots([]);
    };
  }, [classify, config, touch]);

  return (
    <>
      {slots.map((slot) =>
        createPortal(
          slot.kind === "card" ? (
            <StandaloneSlot link={slot.links[0]!} prActions={config.prActions} />
          ) : (
            <CompactSlot links={slot.links} root={slot.root} prActions={config.prActions} />
          ),
          slot.element,
          slot.id,
        ),
      )}
      <HoverCards config={config} classify={classify} enabled={config.hover && !touch} carded={carded.current} />
    </>
  );
}

// ---------------------------------------------------------------------------
// Hovercards for links in running text

interface Hovered {
  anchor: HTMLAnchorElement;
  key: string;
  url: string;
}

function place(anchor: DOMRect, card: { width: number; height: number }) {
  const margin = 8;
  const gap = 6;
  const left = Math.min(Math.max(margin, anchor.left), Math.max(margin, window.innerWidth - card.width - margin));
  const below = anchor.bottom + gap;
  const above = anchor.top - gap - card.height;
  const top = below + card.height + margin <= window.innerHeight || above < margin ? below : above;
  return { left, top };
}

function HoverBody({ target, prActions }: { target: Hovered; prActions: boolean }) {
  const result = usePreview(target.key, target.url, true);
  const actions = usePrActions(target.anchor, target.url, prActions, true);
  if (result === null) {
    let label = target.url;
    try {
      label = new URL(target.url).hostname.replace(/^www\./, "");
    } catch {
      /* keep the URL */
    }
    return <CardSkeleton label={label} />;
  }
  if (!result.ok) return null;
  return <PreviewCard preview={result.preview} href={target.anchor.href} source={target.anchor} actions={actions} />;
}

function HoverCards({
  config,
  classify,
  enabled,
  carded,
}: {
  config: UnfurlConfig;
  classify: Classify;
  enabled: boolean;
  carded: WeakSet<HTMLAnchorElement>;
}) {
  const portalScope = usePortalScopeProps();
  const [hovered, setHovered] = useState<Hovered | null>(null);
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null);
  const [, bump] = useState(0);
  const cardRef = useRef<HTMLDivElement | null>(null);
  const hoveredRef = useRef<Hovered | null>(null);
  const openTimer = useRef<number | undefined>(undefined);
  const closeTimer = useRef<number | undefined>(undefined);
  const previews = usePreviewStore();

  const show = useCallback((next: Hovered | null) => {
    hoveredRef.current = next;
    setHovered(next);
    if (next === null) setPosition(null);
  }, []);

  useEffect(() => {
    if (!enabled) return;
    const target = (node: EventTarget | null): Hovered | null => {
      if (!(node instanceof Element)) return null;
      const anchor = node.closest("a[href]");
      if (!(anchor instanceof HTMLAnchorElement)) return null;
      if (anchor.closest(`[${OWN_ATTRIBUTE}]`) || cardRef.current?.contains(anchor)) return null;
      if (anchor.closest(MARKDOWN_SELECTOR) === null || anchor.closest("pre, code") !== null) return null;
      if (anchor.querySelector("img, video, picture") !== null) return null;
      if (carded.has(anchor)) return null;
      if (!/^https?:\/\//i.test(anchor.getAttribute("href") ?? "")) return null;
      const verdict = classify(anchor.href);
      if (!verdict.ok || verdict.claimed) return null;
      // Known to have no card: no hovercard either.
      const known = previews.peek(verdict.key);
      if (known !== null && !known.ok) return null;
      return { anchor, key: verdict.key, url: verdict.url };
    };
    const cancelOpen = () => window.clearTimeout(openTimer.current);
    const cancelClose = () => window.clearTimeout(closeTimer.current);
    const scheduleClose = () => {
      cancelClose();
      closeTimer.current = window.setTimeout(() => show(null), HOVER_CLOSE_MS);
    };
    const onOver = (event: PointerEvent) => {
      if (event.pointerType === "touch") return;
      if (cardRef.current?.contains(event.target as Node)) {
        cancelClose();
        return;
      }
      const next = target(event.target);
      if (next === null) return;
      cancelClose();
      if (hoveredRef.current?.anchor === next.anchor) return;
      cancelOpen();
      // Prefetch while the pointer rests, so the card usually opens complete.
      previews.request(next.key, next.url);
      openTimer.current = window.setTimeout(() => show(next), hoveredRef.current === null ? HOVER_OPEN_MS : 120);
    };
    const onOut = (event: PointerEvent) => {
      if (event.pointerType === "touch") return;
      const left = target(event.target);
      const fromCard = cardRef.current?.contains(event.target as Node) ?? false;
      if (left === null && !fromCard) return;
      const to = event.relatedTarget;
      if (to instanceof Node && (left?.anchor.contains(to) || cardRef.current?.contains(to))) return;
      cancelOpen();
      if (hoveredRef.current !== null) scheduleClose();
    };
    const dismiss = () => {
      cancelOpen();
      cancelClose();
      if (hoveredRef.current !== null) show(null);
    };
    const onDown = (event: PointerEvent) => {
      if (cardRef.current?.contains(event.target as Node)) return;
      dismiss();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") dismiss();
    };
    const onScroll = (event: Event) => {
      const open = hoveredRef.current;
      if (open === null) return;
      if (event.target instanceof Node && event.target !== document && !event.target.contains(open.anchor)) return;
      bump((count) => count + 1);
    };
    document.addEventListener("pointerover", onOver, true);
    document.addEventListener("pointerout", onOut, true);
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("keydown", onKey, true);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", dismiss);
    window.addEventListener("blur", dismiss);
    return () => {
      cancelOpen();
      cancelClose();
      document.removeEventListener("pointerover", onOver, true);
      document.removeEventListener("pointerout", onOut, true);
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("keydown", onKey, true);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", dismiss);
      window.removeEventListener("blur", dismiss);
      show(null);
    };
  }, [enabled, classify, carded, previews, show]);

  // The hovered preview turned out to have no card: close.
  const result = useSyncExternalStore(
    useCallback((notify: () => void) => (hovered === null ? () => {} : previews.subscribe(hovered.key, notify)), [hovered, previews]),
    () => (hovered === null ? null : previews.peek(hovered.key)),
  );
  useEffect(() => {
    if (result !== null && !result.ok) show(null);
  }, [result, show]);

  useLayoutEffect(() => {
    const card = cardRef.current;
    if (hovered === null || card === null) return;
    if (!hovered.anchor.isConnected) {
      show(null);
      return;
    }
    const rect = hovered.anchor.getBoundingClientRect();
    if (rect.bottom < 0 || rect.top > window.innerHeight) {
      show(null);
      return;
    }
    const next = place(rect, { width: card.offsetWidth, height: card.offsetHeight });
    setPosition((previous) => (previous !== null && previous.left === next.left && previous.top === next.top ? previous : next));
  });

  if (hovered === null) return null;
  return createPortal(
    <div
      {...portalScope}
      {...{ [OWN_ATTRIBUTE]: "hovercard" }}
      ref={cardRef}
      role="dialog"
      aria-label="Link preview"
      onPointerLeave={(event) => {
        if (event.pointerType !== "touch") {
          window.clearTimeout(closeTimer.current);
          closeTimer.current = window.setTimeout(() => show(null), HOVER_CLOSE_MS);
        }
      }}
      onPointerEnter={() => window.clearTimeout(closeTimer.current)}
      style={{
        position: "fixed",
        left: position?.left ?? -9999,
        top: position?.top ?? -9999,
        width: HOVER_WIDTH,
        maxWidth: "calc(100vw - 16px)",
        zIndex: 2147482000,
        visibility: position === null ? "hidden" : "visible",
      }}
      className="rounded-lg border border-border bg-popover p-3 text-popover-foreground shadow-xl"
    >
      <HoverBody key={hovered.key} target={hovered} prActions={config.prActions} />
    </div>,
    document.body,
  );
}

// ---------------------------------------------------------------------------

function UnfurlOverlay() {
  const config = useConfig();
  const touch = useMediaQuery(TOUCH_QUERY);
  if (config === null) return null;
  return <MessageCards config={config} touch={touch} />;
}

export type { Preview };

export default definePluginApp((app) => {
  app.slots.experimental_appOverlay({ id: "unfurl", component: UnfurlOverlay });
});
