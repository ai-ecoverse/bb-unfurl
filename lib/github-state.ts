// Live pull request state from bb's GitHub plugin, when it is installed.
//
// bb has no declared plugin dependencies: a plugin finds another at runtime
// (`bb.sdk.plugins.list`) and calls its RPC (`bb.sdk.plugins.callRpc`). The
// GitHub plugin keeps a synced list of PRs for the repos of your projects
// (`listItems`, read locally, fast) and can look up any PR with `gh`
// (`getPull`, a few seconds). Neither method is published as a stable,
// discoverable API, so every read here is optional: any failure means
// "state unknown" and the card behaves as if the plugin were not there.
import { z } from "zod";
import type { PrRef } from "./actions.js";

export const GITHUB_PLUGIN_ID = "github";

export type PrStateValue = "open" | "merged" | "closed";

export type PrStateResult = { available: true; state: PrStateValue } | { available: false; reason: string };

/** Only the fields read here; the rest of the GitHub plugin's answer is dropped. */
const listItemsSchema = z.object({
  items: z.array(z.object({ kind: z.string(), number: z.number(), state: z.string() })),
});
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
  now?: () => number;
  timeoutMs?: number;
}

const REPO_LIST_MS = 30_000;
const OPEN_MS = 60_000;
const FINAL_MS = 60 * 60_000;
const FAILED_MS = 60_000;

export class GithubPrState {
  private readonly repos = new Map<string, { at: number; items: Map<number, PrStateValue> | null }>();
  private readonly pulls = new Map<string, { at: number; ttl: number; result: PrStateResult }>();
  private readonly inflight = new Map<string, Promise<PrStateResult>>();
  private readonly now: () => number;

  constructor(private readonly options: GithubStateOptions) {
    this.now = options.now ?? Date.now;
  }

  async state(pr: PrRef): Promise<PrStateResult> {
    if (!(await this.options.available())) return { available: false, reason: "github-plugin-not-running" };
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
    this.repos.delete(`${pr.owner}/${pr.repo}`.toLowerCase());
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

  private async synced(repo: string): Promise<Map<number, PrStateValue> | null> {
    const key = repo.toLowerCase();
    const cached = this.repos.get(key);
    if (cached !== undefined && this.now() - cached.at < REPO_LIST_MS) return cached.items;
    let items: Map<number, PrStateValue> | null = null;
    try {
      const list = await this.call("listItems", { kind: "pr", repo }, listItemsSchema);
      items = new Map();
      for (const item of list.items) {
        const state = item.kind === "pr" ? normalizeState(item.state) : null;
        if (state !== null) items.set(item.number, state);
      }
    } catch {
      items = null;
    }
    this.repos.set(key, { at: this.now(), items });
    return items;
  }

  private async lookup(pr: PrRef): Promise<PrStateResult> {
    const repo = `${pr.owner}/${pr.repo}`;
    // The synced list first: local, so a thread full of PR cards costs no GitHub requests.
    const fromSync = (await this.synced(repo))?.get(pr.number);
    if (fromSync !== undefined) return { available: true, state: fromSync };
    // Not synced (another org's repo, an old PR): ask GitHub through the plugin's `gh`.
    const live = await this.call("getPull", { repo, number: pr.number }, getPullSchema);
    const state = normalizeState(live.pull.state);
    return state === null ? { available: false, reason: "unknown-state" } : { available: true, state };
  }
}
