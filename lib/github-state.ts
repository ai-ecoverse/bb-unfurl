// Live pull request state from bb's GitHub plugin, when it is installed.
//
// bb has no declared plugin dependencies: a plugin finds another at runtime
// (`bb.sdk.plugins.list`) and calls its RPC (`bb.sdk.plugins.callRpc`). The
// GitHub plugin keeps a synced list of PRs for the repos of your projects
// (`listItems`, read locally, fast) and can look up any PR with `gh`
// (`getPull`, a few seconds and several requests, so this plugin's own
// batched question goes first: lib/github-facts.ts). Neither method is published as a stable,
// discoverable API, so every read here is optional: any failure means
// "state unknown" and the card behaves as if the plugin were not there.
import { z } from "zod";
import type { PrRef } from "./actions.js";

export const GITHUB_PLUGIN_ID = "github";

export type PrStateValue = "open" | "merged" | "closed";

/** What `gh` says of an open pull request's place in the merge queue is absent when only the synced list was read. */
export type PrFacts = { state: PrStateValue; inMergeQueue?: boolean };

export type PrStateResult = ({ available: true } & PrFacts) | { available: false; reason: string };

/** Only the fields read here; the rest of the GitHub plugin's answer is dropped. */
const listItemsSchema = z.object({
  items: z.array(
    z.object({
      kind: z.string(),
      number: z.number(),
      state: z.string(),
      title: z.string().catch(""),
      author: z.string().catch(""),
      body: z.string().catch(""),
    }),
  ),
});
export type SyncedItem = z.infer<typeof listItemsSchema>["items"][number];
const getPullSchema = z.object({ pull: z.object({ state: z.string() }) });

export function normalizeState(value: string): PrStateValue | null {
  switch (value.trim().toUpperCase()) {
    case "OPEN":
      return "open";
    case "MERGED":
      return "merged";
    case "CLOSED":
      return "closed";
    default:
      return null;
  }
}

type CallRpc = <T>(args: { pluginId: string; method: string; input: unknown; outputSchema: z.ZodType<T>; signal?: AbortSignal }) => Promise<T>;

export interface GithubStateOptions {
  callRpc: CallRpc;
  /** Whether the GitHub plugin is running right now. */
  available: () => Promise<boolean>;
  /** The state from facts of our own; null when there are none. */
  facts?: (pr: PrRef) => Promise<PrFacts | null>;
  now?: () => number;
  timeoutMs?: number;
}

const REPO_LIST_MS = 30_000;
const OPEN_MS = 60_000;
const FINAL_MS = 60 * 60_000;
const FAILED_MS = 60_000;

export class GithubPrState {
  private readonly repos = new Map<string, { at: number; items: Map<number, SyncedItem> | null }>();
  private readonly pulls = new Map<string, { at: number; ttl: number; result: PrStateResult }>();
  private readonly inflight = new Map<string, Promise<PrStateResult>>();
  private readonly now: () => number;

  constructor(private readonly options: GithubStateOptions) {
    this.now = options.now ?? Date.now;
  }

  async state(pr: PrRef): Promise<PrStateResult> {
    const cached = this.pulls.get(pr.url);
    if (cached !== undefined && this.now() - cached.at < cached.ttl) return cached.result;
    const running = this.inflight.get(pr.url);
    if (running !== undefined) return running;
    const work = this.lookup(pr)
      .catch((): PrStateResult => ({ available: false, reason: "github-plugin-error" }))
      .then((result) => {
        const ttl = !result.available ? FAILED_MS : result.state === "open" ? OPEN_MS : FINAL_MS;
        this.pulls.set(pr.url, { at: this.now(), ttl, result });
        return result;
      })
      .finally(() => this.inflight.delete(pr.url));
    this.inflight.set(pr.url, work);
    return work;
  }

  /** Forget a PR, e.g. after a quick action asked the agent to change it. */
  forget(pr: PrRef): void {
    this.pulls.delete(pr.url);
    this.repos.delete(`pr:${pr.owner}/${pr.repo}`.toLowerCase());
  }

  private call<T>(method: string, input: unknown, outputSchema: z.ZodType<T>): Promise<T> {
    return this.options.callRpc({
      pluginId: GITHUB_PLUGIN_ID,
      method,
      input,
      outputSchema,
      signal: AbortSignal.timeout(this.options.timeoutMs ?? 20_000),
    });
  }

  /** The synced list's entry for an issue or pull request, without asking GitHub. */
  async item(kind: "pr" | "issue", repo: string, number: number): Promise<SyncedItem | null> {
    if (!(await this.options.available())) return null;
    return (await this.synced(kind, repo))?.get(number) ?? null;
  }

  private async synced(kind: "pr" | "issue", repo: string): Promise<Map<number, SyncedItem> | null> {
    const key = `${kind}:${repo}`.toLowerCase();
    const cached = this.repos.get(key);
    if (cached !== undefined && this.now() - cached.at < REPO_LIST_MS) return cached.items;
    let items: Map<number, SyncedItem> | null = null;
    try {
      const list = await this.call("listItems", { kind, repo }, listItemsSchema);
      items = new Map();
      for (const item of list.items) if (item.kind === kind && normalizeState(item.state) !== null) items.set(item.number, item);
    } catch {
      items = null;
    }
    this.repos.set(key, { at: this.now(), items });
    return items;
  }

  private async lookup(pr: PrRef): Promise<PrStateResult> {
    const repo = `${pr.owner}/${pr.repo}`;
    // The synced list first: local, so a thread full of PR cards costs no GitHub requests.
    const synced = await this.item("pr", repo, pr.number);
    const fromSync = synced === null ? null : normalizeState(synced.state);
    if (fromSync !== null) return { available: true, state: fromSync };
    const fromFacts = (await this.options.facts?.(pr).catch(() => null)) ?? null;
    if (fromFacts !== null) return { available: true, ...fromFacts };
    if (!(await this.options.available())) return { available: false, reason: "github-plugin-not-running" };
    // Not synced (another org's repo, an old PR): ask GitHub through the plugin's `gh`.
    const live = await this.call("getPull", { repo, number: pr.number }, getPullSchema);
    const state = normalizeState(live.pull.state);
    return state === null ? { available: false, reason: "unknown-state" } : { available: true, state };
  }
}
