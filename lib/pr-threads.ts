// Which bb threads work on a pull request, from the plugins that know.
//
// - bb's GitHub PR Status plugin (`bb--github-pr-status`) knows the pull
//   request of each environment's branch; threads link environments. A
//   thread whose worktree opened the PR is the thread that owns it.
// - bb's GitHub plugin (`github`) records the threads it started for a PR
//   (Start work / Start review) in `listLinks`.
//
// Both are optional runtime peers. The index is rebuilt at most once a
// minute, parsed loosely, and any failure leaves it as it was.
import { z } from "zod";
import { prRef } from "./actions.js";

export const PR_STATUS_PLUGIN_ID = "bb--github-pr-status";
const GITHUB_PLUGIN_ID = "github";

type CallRpc = <T>(args: { pluginId: string; method: string; input: unknown; outputSchema: z.ZodType<T>; signal?: AbortSignal }) => Promise<T>;

export interface ThreadRow {
  id: string;
  environmentId: string | null;
}

export interface PrThreadIndexOptions {
  callRpc: CallRpc;
  /** Recent, unarchived threads, most recent first. */
  listThreads: () => Promise<ThreadRow[]>;
  running: () => Promise<string[]>;
  now?: () => number;
  log?: (message: string) => void;
}

const pullRequestsSchema = z.record(
  z.string(),
  z.object({ outcome: z.string(), pullRequest: z.object({ url: z.string(), state: z.string().optional() }).optional() }),
);
const listLinksSchema = z.object({ links: z.record(z.string(), z.array(z.object({ threadId: z.string() }))) });

/**
 * The PR Status plugin re-checks stale rows on GitHub before it answers a
 * plugin's read, so a full build can take half a minute. It runs in the
 * background, at most every five minutes, and answers come from the last build.
 */
const REBUILD_MS = 5 * 60_000;
const BATCH = 20;
const BATCH_TIMEOUT_MS = 70_000;
const MAX_THREADS_PER_PR = 3;

/** One key per pull request, whatever the URL's case or sub-page. */
export function prKey(url: string): string | null {
  return prRef(url)?.url.toLowerCase() ?? null;
}

export class PrThreadIndex {
  private map = new Map<string, string[]>();
  private builtAt = Number.NEGATIVE_INFINITY;
  private building: Promise<void> | null = null;
  private readonly now: () => number;

  constructor(private readonly options: PrThreadIndexOptions) {
    this.now = options.now ?? Date.now;
  }

  /**
   * Threads working on `url`, most recent first. Never waits for a slow
   * rebuild: `pending` says the first build has not finished, so ask again soon.
   */
  async threadsFor(url: string, waitMs = 1_500): Promise<{ threads: string[]; pending: boolean }> {
    const key = prKey(url);
    if (key === null) return { threads: [], pending: false };
    const never = this.builtAt === Number.NEGATIVE_INFINITY;
    this.warm();
    if (never && this.building !== null) {
      await Promise.race([this.building, new Promise((resolve) => setTimeout(resolve, waitMs))]);
    }
    return { threads: this.map.get(key) ?? [], pending: this.builtAt === Number.NEGATIVE_INFINITY };
  }

  /** Rebuild now (tests, and after a quick action). */
  async build(): Promise<void> {
    const started = Date.now();
    const running = new Set(await this.options.running().catch(() => [] as string[]));
    const next = new Map<string, string[]>();
    const add = (url: string, threadId: string) => {
      const key = prKey(url);
      if (key === null) return;
      const list = next.get(key) ?? [];
      if (!list.includes(threadId) && list.length < MAX_THREADS_PER_PR) list.push(threadId);
      next.set(key, list);
    };

    if (running.has(PR_STATUS_PLUGIN_ID)) {
      try {
        const threads = await this.options.listThreads();
        const byEnv = new Map<string, string[]>();
        for (const thread of threads) {
          if (thread.environmentId === null) continue;
          const list = byEnv.get(thread.environmentId) ?? [];
          list.push(thread.id);
          byEnv.set(thread.environmentId, list);
        }
        const envs = [...byEnv.keys()];
        const batches: string[][] = [];
        for (let i = 0; i < envs.length; i += BATCH) batches.push(envs.slice(i, i + BATCH));
        // Small batches in parallel, each with its own deadline: a slow batch
        // (rows the plugin re-checks on GitHub first) does not hold up the rest.
        const results = await Promise.allSettled(
          batches.map((keys) =>
            this.options.callRpc({
              pluginId: PR_STATUS_PLUGIN_ID,
              method: "pullRequests",
              input: { keys },
              outputSchema: pullRequestsSchema,
              signal: AbortSignal.timeout(BATCH_TIMEOUT_MS),
            }),
          ),
        );
        let failed = 0;
        for (const result of results) {
          if (result.status === "rejected") {
            failed++;
            continue;
          }
          for (const [env, row] of Object.entries(result.value)) {
            if (row.outcome !== "available" || row.pullRequest === undefined) continue;
            for (const threadId of byEnv.get(env) ?? []) add(row.pullRequest.url, threadId);
          }
        }
        if (failed > 0) this.options.log?.(`PR status: ${failed} of ${batches.length} batches failed`);
      } catch (error) {
        this.options.log?.(`PR status lookup failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    }

    if (running.has(GITHUB_PLUGIN_ID)) {
      try {
        const { links } = await this.options.callRpc({
          pluginId: GITHUB_PLUGIN_ID,
          method: "listLinks",
          input: null,
          outputSchema: listLinksSchema,
          signal: AbortSignal.timeout(10_000),
        });
        for (const [key, rows] of Object.entries(links)) {
          const match = /^pr:([\w.-]+\/[\w.-]+)#(\d+)$/.exec(key);
          if (match === null) continue;
          for (const row of rows) add(`https://github.com/${match[1]}/pull/${match[2]}`, row.threadId);
        }
      } catch {
        /* optional */
      }
    }

    this.map = next;
    this.builtAt = this.now();
    this.options.log?.(`indexed ${next.size} pull requests to threads in ${Date.now() - started} ms`);
  }

  /** Start a rebuild in the background if the index is stale; the first build can take seconds. */
  warm(): void {
    if (this.now() - this.builtAt < REBUILD_MS || this.building !== null) return;
    this.building = this.build().finally(() => {
      this.building = null;
    });
  }

  /** Rebuild on the next read (after a quick action); keeps answering from the last build meanwhile. */
  invalidate(): void {
    if (this.builtAt !== Number.NEGATIVE_INFINITY) this.builtAt = this.now() - REBUILD_MS;
  }
}
