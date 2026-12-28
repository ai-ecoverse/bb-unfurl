import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { createPlugin } from "../server";
import type { UnfurlConfig, UnfurlResult } from "../contract";
import { site, startFixtureServer, type FixtureServer } from "./fixture-server";

let server: FixtureServer;
beforeAll(async () => {
  server = await startFixtureServer();
  server.file("blog.example-news.dev/2026/11/widget-2-4", "blog-article.html", "text/html");
  server.file("blog.example-news.dev/images/widget-2-4-cover.jpg", "image.png", "image/png");
  server.file("blog.example-news.dev/favicon-32.png", "image.png", "image/png");
});
afterAll(() => server.close());

let dispose: (() => Promise<void>) | null = null;
afterEach(async () => {
  await dispose?.();
  dispose = null;
});

/** No GitHub unless a test brings one. */
let gh: (args: string[]) => Promise<{ stdout: string; failed: boolean }> = async () => {
  throw new Error("no gh");
};

async function host(
  settings: Record<string, string | number | boolean> = {},
  running: string[] = [],
  callRpc: (args: { pluginId: string; method: string; outputSchema: { parse(v: unknown): unknown } }) => Promise<unknown> = async () => {
    throw new Error("no plugin");
  },
) {
  const { bb, harness } = createFakePluginHost({
    pluginId: "unfurl",
    settings,
    sdk: {
      threads: {
        send: async () => ({ ok: true, delivery: "sent", messageSequence: 7 }) as never,
      },
      plugins: {
        list: async () => ({ plugins: running.map((id) => ({ id, enabled: true, status: "running" })) }) as never,
        callRpc: callRpc as never,
      },
    },
  });
  await createPlugin({ net: server.net, gh })(bb);
  dispose = () => harness.lifecycle.dispose();
  return harness;
}

describe("server", () => {
  it("unfurls over RPC and serves the card's images from its own route", async () => {
    const harness = await host();
    const result = (await harness.behavior.callRpc("unfurl", { url: "https://blog.example-news.dev/2026/11/widget-2-4" })) as UnfurlResult;
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.preview.title).toBe("Widget 2.4: faster builds and a new CLI");
    const src = result.preview.image!.src;
    expect(src.startsWith("/api/v1/plugins/unfurl/http/img?u=")).toBe(true);
    expect(result.preview.favicon!.startsWith("/api/v1/plugins/unfurl/http/img?u=")).toBe(true);
    const response = (await harness.behavior.fetchHttp("GET", `/img${src.slice(src.indexOf("?"))}`)) as Response;
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/png");
    expect(Buffer.from(await response.arrayBuffer())).toEqual(site("image.png"));
  });

  it("shows a pull request from facts, its author's picture through the image route, and its state without the GitHub plugin", async () => {
    let asked = 0;
    const none = gh;
    gh = async () => {
      asked++;
      const item = { __typename: "PullRequest", number: 7, title: "Fix it", state: "MERGED", author: { login: "example-user", avatarUrl: "https://avatars.githubusercontent.com/u/1" } };
      return { stdout: JSON.stringify({ data: { r0: { nameWithOwner: "example-org/widget", issueOrPullRequest: item } } }), failed: false };
    };
    const url = "https://github.com/example-org/widget/pull/7";
    try {
      const harness = await host();
      const [result, state] = await Promise.all([harness.behavior.callRpc("unfurl", { url }), harness.behavior.callRpc("prState", { url })]);
      expect(result).toMatchObject({ ok: true, preview: { title: "Fix it", github: { state: "merged" } } });
      expect((result as Extract<UnfurlResult, { ok: true }>).preview.avatar).toMatch(/^\/api\/v1\/plugins\/unfurl\/http\/img\?u=/);
      expect(state).toMatchObject({ state: "merged" });
      expect(asked).toBe(1);
      await dispose?.();
      const off = await host({ githubFacts: false });
      await off.behavior.callRpc("unfurl", { url });
      expect(asked).toBe(1);
    } finally {
      gh = none;
    }
  });

  it("re-applies the URL policy to whatever the browser sends", async () => {
    const harness = await host({ skipPatterns: "*.example-news.dev" });
    for (const url of ["http://127.0.0.1:38886/", "file:///etc/passwd", "https://someone--5173.getbb.app/", "https://blog.example-news.dev/x"]) {
      const result = (await harness.behavior.callRpc("unfurl", { url })) as UnfurlResult;
      expect(result.ok, url).toBe(false);
    }
  });

  it("reports settings and the links another running plugin claims", async () => {
    const without = await host();
    const plain = (await without.behavior.callRpc("config", null)) as UnfurlConfig;
    expect(plain).toMatchObject({ standalone: true, singleLinkCard: true, prActions: true, hover: true, touchCards: true, maxStandalone: 3, maxCompact: 4, claimed: [], claimedBy: [] });
    await dispose?.();
    const withHovercards = await host({ maxCompact: 2 }, ["link-hovercards"]);
    const config = (await withHovercards.behavior.callRpc("config", null)) as UnfurlConfig;
    expect(config.maxCompact).toBe(2);
    expect(config.claimedBy).toEqual(["Link Hovercards"]);
    expect(config.claimed.length).toBeGreaterThan(0);
    await dispose?.();
    const off = await host({ respectOtherPlugins: false }, ["link-hovercards"]);
    expect(((await off.behavior.callRpc("config", null)) as UnfurlConfig).claimed).toEqual([]);
  });

  it("asks the thread's agent to act on the pull request", async () => {
    const harness = await host();
    const result = await harness.behavior.callRpc("prAction", {
      threadId: "thr_abc123def4",
      url: "https://github.com/example-org/widget/pull/1234/files",
      action: "merge",
    });
    expect(result).toEqual({ delivery: "sent" });
    const calls = harness.inspection.sdk.callsTo("threads.send");
    expect(calls).toHaveLength(1);
    const args = calls[0]![0] as { threadId: string; mode: string; input: { text: string }[]; pluginSubmission: unknown };
    expect(args.threadId).toBe("thr_abc123def4");
    expect(args.mode).toBe("queue-if-active");
    expect(args.input[0]!.text).toMatch(
      /^Merge example-org\/widget#1234: https:\/\/github\.com\/example-org\/widget\/pull\/1234\n\n\(Sent with the \*\*Merge\*\* button .* changes nothing on GitHub, so merge it yourself\.\)$/,
    );
    expect(args.pluginSubmission).toEqual({
      pluginId: "unfurl",
      data: { kind: "pr-action", action: "merge", url: "https://github.com/example-org/widget/pull/1234" },
    });
  });

  it("refuses actions for anything but a pull request, bad thread ids, or when turned off", async () => {
    const harness = await host();
    await expect(
      harness.behavior.callRpc("prAction", { threadId: "thr_abc123def4", url: "https://github.com/example-org/widget/issues/5", action: "close" }),
    ).rejects.toThrow();
    await expect(
      harness.behavior.callRpc("prAction", { threadId: "../x", url: "https://github.com/example-org/widget/pull/5", action: "close" }),
    ).rejects.toThrow();
    await expect(
      harness.behavior.callRpc("prAction", { threadId: "thr_abc123def4", url: "https://github.com/example-org/widget/pull/5", action: "delete" }),
    ).rejects.toThrow();
    await dispose?.();
    const off = await host({ prActions: false });
    await expect(
      off.behavior.callRpc("prAction", { threadId: "thr_abc123def4", url: "https://github.com/example-org/widget/pull/5", action: "close" }),
    ).rejects.toThrow();
    expect(harness.inspection.sdk.callsTo("threads.send")).toHaveLength(0);
  });

  it("says whether an open pull request waits in the merge queue", async () => {
    const none = gh;
    gh = async () => {
      const item = { __typename: "PullRequest", number: 8, title: "Fix it", state: "OPEN", isDraft: false, isInMergeQueue: true };
      return { stdout: JSON.stringify({ data: { r0: { nameWithOwner: "example-org/widget", issueOrPullRequest: item } } }), failed: false };
    };
    try {
      const harness = await host();
      expect(await harness.behavior.callRpc("prState", { url: "https://github.com/example-org/widget/pull/8" })).toEqual({
        state: "open",
        inMergeQueue: true,
        threads: [],
        pending: false,
      });
    } finally {
      gh = none;
    }
  });

  it("reports pull request state through bb's GitHub plugin when it runs", async () => {
    const asked: string[] = [];
    const harness = await host({}, ["github"], async ({ pluginId, method, outputSchema }) => {
      asked.push(`${pluginId}.${method}`);
      if (method === "listLinks") {
        return outputSchema.parse({ links: { "pr:example-org/widget#1234": [{ threadId: "thr_owner12345" }] } });
      }
      return outputSchema.parse({ items: [{ kind: "pr", number: 1234, state: "MERGED" }] });
    });
    expect(await harness.behavior.callRpc("prState", { url: "https://github.com/example-org/widget/pull/1234/files" })).toEqual({
      state: "merged",
      threads: ["thr_owner12345"],
      pending: false,
    });
    expect(asked).toContain("github.listItems");
    expect(await harness.behavior.callRpc("prState", { url: "https://blog.example-news.dev/a" })).toEqual({ state: null, threads: [], pending: false });
    await dispose?.();
    const without = await host();
    expect(await without.behavior.callRpc("prState", { url: "https://github.com/example-org/widget/pull/1" })).toEqual({ state: null, threads: [], pending: false });
  });

  it("has a CLI for checking and previewing links", async () => {
    const harness = await host();
    const check = await harness.behavior.runCli(["check", "http://localhost:3000/"]);
    expect(check.stdout).toContain("skipped: private-host");
    const preview = await harness.behavior.runCli(["preview", "https://blog.example-news.dev/2026/11/widget-2-4"]);
    expect(preview.exitCode).toBe(0);
    expect(preview.stdout).toContain("Widget 2.4: faster builds and a new CLI");
    const stats = await harness.behavior.runCli(["cache", "stats"]);
    expect(stats.stdout).toMatch(/1 previews/);
    const cleared = await harness.behavior.runCli(["cache", "clear"]);
    expect(cleared.stdout).toContain("cleared");
  });
});
