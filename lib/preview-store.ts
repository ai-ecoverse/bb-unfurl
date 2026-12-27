// One answer per URL per window: every card for the same link shares it, and
// at most a few requests run at once so a long thread scrolling past does not
// flood the server (or a phone's connection through bb connect).
import type { UnfurlResult } from "../contract.js";

const MAX_PARALLEL = 4;
/** Failures are retried after this long in one window; the server keeps its own negative cache. */
const RETRY_FAILED_MS = 10 * 60_000;
const MAX_ENTRIES = 2_000;

interface Entry<T> {
  result: T | null;
  promise: Promise<T> | null;
  at: number;
  listeners: Set<() => void>;
}

/** How long an answer stays good in this window before `request` asks again. */
export type FreshFor<T> = (result: T) => number;

/** What can still change says when to ask again; the card is asked for again when it next shows. */
const previewFreshFor: FreshFor<UnfurlResult> = (result) =>
  result.ok ? (result.preview.refreshAfter ? result.preview.refreshAfter * 1000 : Number.POSITIVE_INFINITY) : RETRY_FAILED_MS;

export class KeyedStore<T> {
  private readonly entries = new Map<string, Entry<T>>();
  private readonly queue: (() => void)[] = [];
  private active = 0;

  constructor(
    private readonly fetcher: (url: string) => Promise<T>,
    private readonly freshFor: FreshFor<T>,
    private readonly onError: (cause: unknown) => T,
  ) {}

  private entry(key: string): Entry<T> {
    let entry = this.entries.get(key);
    if (entry === undefined) {
      entry = { result: null, promise: null, at: 0, listeners: new Set() };
      this.entries.set(key, entry);
      if (this.entries.size > MAX_ENTRIES) {
        for (const [oldKey, old] of this.entries) {
          if (old.listeners.size === 0 && old.promise === null) {
            this.entries.delete(oldKey);
            break;
          }
        }
      }
    }
    return entry;
  }

  /** The answer so far, without asking. */
  peek(key: string): T | null {
    return this.entries.get(key)?.result ?? null;
  }

  subscribe(key: string, listener: () => void): () => void {
    const entry = this.entry(key);
    entry.listeners.add(listener);
    return () => entry.listeners.delete(listener);
  }

  /** Ask for `url` unless an answer is on hand or on its way. */
  request(key: string, url: string): void {
    const entry = this.entry(key);
    if (entry.promise !== null) return;
    if (entry.result !== null && Date.now() - entry.at < this.freshFor(entry.result)) return;
    entry.promise = new Promise<T>((resolve) => {
      const run = () => {
        this.active++;
        this.fetcher(url)
          .catch((cause: unknown): T => this.onError(cause))
          .then((result) => {
            entry.result = result;
            entry.at = Date.now();
            entry.promise = null;
            for (const listener of entry.listeners) listener();
            resolve(result);
          })
          .finally(() => {
            this.active--;
            this.queue.shift()?.();
          });
      };
      if (this.active < MAX_PARALLEL) run();
      else this.queue.push(run);
    });
  }
}

/** Previews: a card expires within a window only when it says so; a failure is retried after ten minutes. */
export class PreviewStore extends KeyedStore<UnfurlResult> {
  constructor(fetcher: (url: string) => Promise<UnfurlResult>) {
    super(fetcher, previewFreshFor, (cause) => ({ ok: false, reason: cause instanceof Error ? cause.message : "error" }));
  }
}
