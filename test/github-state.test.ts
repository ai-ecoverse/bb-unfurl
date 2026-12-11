import { describe, expect, it, vi } from "vitest";
import { prRef } from "../lib/actions";
import { GithubPrState, normalizeState } from "../lib/github-state";

const pr = (n: number, repo = "example-org/widget") => prRef(`https://github.com/${repo}/pull/${n}`)!;

function fake(items: { kind: string; number: number; state: string }[], live: Record<number, string> = {}) {
  const calls: string[] = [];
  const callRpc = vi.fn(async ({ method, input, outputSchema }: { method: string; input: { number?: number }; outputSchema: { parse(v: unknown): unknown } }) => {
    calls.push(method);
    if (method === "listItems") return outputSchema.parse({ items: items.map((item) => ({ ...item, title: "x", body: "long" })) });
    if (method === "getPull") {
      const state = live[input.number!];
      if (state === undefined) throw new Error("gh: not found");
      return outputSchema.parse({ pull: { state, files: [], comments: [] } });
    }
    throw new Error(`unknown ${method}`);
  });
  return { calls, callRpc };
}

describe("GithubPrState", () => {
  it("reads state from the GitHub plugin's synced list without asking GitHub", async () => {
    const { calls, callRpc } = fake([
      { kind: "pr", number: 1, state: "MERGED" },
      { kind: "pr", number: 2, state: "OPEN" },
      { kind: "issue", number: 3, state: "CLOSED" },
    ]);
    const github = new GithubPrState({ callRpc: callRpc as never, available: async () => true });
    expect(await github.state(pr(1))).toEqual({ available: true, state: "merged" });
    expect(await github.state(pr(2))).toEqual({ available: true, state: "open" });
    expect(calls).toEqual(["listItems"]);
  });

  it("falls back to a live lookup for PRs the plugin does not sync", async () => {
    const { calls, callRpc } = fake([], { 9: "CLOSED" });
    const github = new GithubPrState({ callRpc: callRpc as never, available: async () => true });
    expect(await github.state(pr(9, "other-org/tool"))).toEqual({ available: true, state: "closed" });
    expect(calls).toEqual(["listItems", "getPull"]);
    await github.state(pr(9, "other-org/tool"));
    expect(calls).toHaveLength(2);
  });

  it("says nothing when the plugin is not running or fails", async () => {
    const { calls, callRpc } = fake([]);
    const off = new GithubPrState({ callRpc: callRpc as never, available: async () => false });
    expect(await off.state(pr(1))).toEqual({ available: false, reason: "github-plugin-not-running" });
    expect(calls).toEqual([]);
    const broken = new GithubPrState({ callRpc: callRpc as never, available: async () => true });
    expect((await broken.state(pr(404))).available).toBe(false);
  });

  it("re-reads an open PR after a minute and after forget()", async () => {
    let clock = 0;
    const { calls, callRpc } = fake([{ kind: "pr", number: 2, state: "OPEN" }]);
    const github = new GithubPrState({ callRpc: callRpc as never, available: async () => true, now: () => clock });
    await github.state(pr(2));
    clock += 61_000;
    await github.state(pr(2));
    expect(calls).toEqual(["listItems", "listItems"]);
    github.forget(pr(2));
    await github.state(pr(2));
    expect(calls).toHaveLength(3);
  });

  it("normalizes states", () => {
    expect(normalizeState("OPEN")).toBe("open");
    expect(normalizeState("merged")).toBe("merged");
    expect(normalizeState("DRAFT")).toBeNull();
  });
});
