// One answer per URL per window: every card for the same link shares it, and
// at most a few requests run at once so a long thread scrolling past does not
// flood the server (or a phone's connection through bb connect).
import type { UnfurlResult } from "../contract.js";

type Fetcher = (url: string) => Promise<UnfurlResult>;

const MAX_PARALLEL = 4;
/** Failures are retried after this long in one window; the server keeps its own negative cache. */
const RETRY_FAILED_MS = 10 * 60_000;
const MAX_ENTRIES = 2_000;

interface Entry {
  result: UnfurlResult | null;
  promise: Promise<UnfurlResult> | null;
  at: number;
  listeners: Set<() => void>;
}

export class PreviewStore {
  private readonly entries = new Map<string, Entry>();
  private readonly queue: (() => void)[] = [];
  private active = 0;

  constructor(private readonly fetcher: Fetcher) {}

  private entry(key: string): Entry {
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
  peek(key: string): UnfurlResult | null {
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
    if (entry.result !== null && (entry.result.ok || Date.now() - entry.at < RETRY_FAILED_MS)) return;
    entry.promise = new Promise<UnfurlResult>((resolve) => {
      const run = () => {
        this.active++;
        this.fetcher(url)
          .catch((cause: unknown): UnfurlResult => ({ ok: false, reason: cause instanceof Error ? cause.message : "error" }))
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
