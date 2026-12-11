import { describe, expect, it } from "vitest";
import { PrThreadIndex, prKey } from "../lib/pr-threads";

const threads = [
  { id: "thr_aaaa1111", environmentId: "env_wt1" },
  { id: "thr_bbbb2222", environmentId: "env_wt1" },
  { id: "thr_cccc3333", environmentId: "env_wt2" },
  { id: "thr_dddd4444", environmentId: null },
];

function rpc(fail: string[] = []) {
  const calls: string[] = [];
  const callRpc = async ({ pluginId, method, outputSchema }: { pluginId: string; method: string; outputSchema: { parse(v: unknown): unknown } }) => {
    calls.push(`${pluginId}.${method}`);
    if (fail.includes(pluginId)) throw new Error("down");
    if (method === "pullRequests") {
      return outputSchema.parse({
        env_wt1: { outcome: "available", pullRequest: { url: "https://github.com/example-org/widget/pull/12", state: "open", number: 12 } },
        env_wt2: { outcome: "absent" },
      });
    }
    return outputSchema.parse({
      links: {
        "pr:example-org/Widget#12": [{ kind: "pr", repo: "example-org/Widget", number: 12, threadId: "thr_eeee5555", createdAt: "x" }],
        "issue:example-org/widget#3": [{ kind: "issue", repo: "example-org/widget", number: 3, threadId: "thr_ffff6666", createdAt: "x" }],
      },
    });
  };
  return { calls, callRpc };
}

describe("PrThreadIndex", () => {
  it("finds the threads whose worktree opened the PR, and threads started for it", async () => {
    const { callRpc } = rpc();
    const index = new PrThreadIndex({
      callRpc: callRpc as never,
      listThreads: async () => threads,
      running: async () => ["bb--github-pr-status", "github"],
    });
    expect(await index.threadsFor("https://github.com/example-org/widget/pull/12/files")).toEqual({
      threads: ["thr_aaaa1111", "thr_bbbb2222", "thr_eeee5555"],
      pending: false,
    });
    expect((await index.threadsFor("https://github.com/example-org/widget/pull/13")).threads).toEqual([]);
    expect(await index.threadsFor("https://blog.example-news.dev/a")).toEqual({ threads: [], pending: false });
  });

  it("uses whichever plugin is there and survives a failing one", async () => {
    const { calls, callRpc } = rpc(["bb--github-pr-status"]);
    const index = new PrThreadIndex({
      callRpc: callRpc as never,
      listThreads: async () => threads,
      running: async () => ["bb--github-pr-status", "github"],
    });
    expect((await index.threadsFor("https://github.com/example-org/widget/pull/12")).threads).toEqual(["thr_eeee5555"]);
    expect(calls).toEqual(["bb--github-pr-status.pullRequests", "github.listLinks"]);
    const none = new PrThreadIndex({ callRpc: callRpc as never, listThreads: async () => threads, running: async () => [] });
    expect((await none.threadsFor("https://github.com/example-org/widget/pull/12")).threads).toEqual([]);
  });

  it("answers from the last build while a slow rebuild runs", async () => {
    let release!: () => void;
    let slow = false;
    const { calls, callRpc } = rpc();
    const gated = async (args: never) => {
      if (slow) await new Promise<void>((resolve) => (release = resolve));
      return callRpc(args);
    };
    let clock = 0;
    const index = new PrThreadIndex({ callRpc: gated as never, listThreads: async () => threads, running: async () => ["github"], now: () => clock });
    await index.threadsFor("https://github.com/example-org/widget/pull/12");
    expect(calls).toHaveLength(1);
    await index.threadsFor("https://github.com/example-org/widget/pull/12");
    expect(calls).toHaveLength(1);
    slow = true;
    clock += 5 * 60_000 + 1;
    const during = await index.threadsFor("https://github.com/example-org/widget/pull/12");
    expect(during).toEqual({ threads: ["thr_eeee5555"], pending: false });
    await new Promise((resolve) => setTimeout(resolve, 0));
    release();
  });

  it("says pending while the first build is slow", async () => {
    const index = new PrThreadIndex({
      callRpc: (() => new Promise(() => {})) as never,
      listThreads: async () => threads,
      running: async () => ["github"],
    });
    expect(await index.threadsFor("https://github.com/example-org/widget/pull/12", 10)).toEqual({ threads: [], pending: true });
  });

  it("keys a PR by its canonical URL", () => {
    expect(prKey("https://www.github.com/Example-Org/Widget/pull/12/checks")).toBe("https://github.com/example-org/widget/pull/12");
  });
});
