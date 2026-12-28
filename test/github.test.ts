import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import { previewSchema } from "../contract";
import { MIGRATIONS, UnfurlCache } from "../lib/cache";
import { Gh, GhUnavailable, type GhRunner } from "../lib/gh";
import { GithubCards, buildQuery, codeOf, firstWords, syncedPreview } from "../lib/github-facts";
import { githubKey, githubRef } from "../lib/github-ref";
import { Unfurler, type StoredPreview } from "../lib/unfurler";
import { duration, place, short } from "../lib/words";

const base = "https://github.com/example-org/widget";
const person = { login: "example-user", avatarUrl: "https://avatars.githubusercontent.com/u/1?s=96" };
const pull = (more: object = {}) => ({
  __typename: "PullRequest",
  number: 12,
  title: "Fix the flaky widget test",
  state: "OPEN",
  isDraft: false,
  additions: 42,
  deletions: 7,
  changedFiles: 3,
  createdAt: "2026-11-18T08:30:00Z",
  bodyText: "The render test waited\nfor a timer.",
  headRefName: "fix/flaky",
  author: person,
  labels: { nodes: [{ name: "bug", color: "D73A4A" }, { name: "odd", color: "red; x" }] },
  comments: { totalCount: 4 },
  commits: { nodes: [{ commit: { statusCheckRollup: { state: "FAILURE" } } }] },
  ...more,
});

/** Stands in for `gh`: answers a GraphQL question by what each repository part asks for. */
function fakeGh(parts: Record<string, unknown>, rest: Record<string, unknown> = {}, now?: () => number) {
  const calls: string[][] = [];
  const run: GhRunner = async (args) => {
    calls.push(args);
    if (args[3] === "graphql") {
      const query = args.find((arg) => arg.startsWith("query="))!;
      const data: Record<string, unknown> = { rateLimit: { remaining: 4900, resetAt: "2026-12-01T00:00:00Z" } };
      for (const [, name, part] of query.matchAll(/(r\d+): repository\([^)]*\) \{ nameWithOwner ([\s\S]*?) \}(?=\n|$| \}$)/g)) {
        const found = Object.entries(parts).find(([key]) => part!.includes(key));
        data[name!] = found === undefined ? null : { nameWithOwner: "example-org/widget", ...(found[1] as object) };
      }
      return { stdout: JSON.stringify({ data }), failed: false };
    }
    const body = rest[args.at(-1)!];
    return body === undefined
      ? { stdout: JSON.stringify({ message: "Not Found", documentation_url: "https://docs", status: "404" }), failed: true }
      : { stdout: JSON.stringify(body), failed: false };
  };
  return { calls, cards: new GithubCards(new Gh({ run, now })) };
}

const card = async (cards: GithubCards, url: string) => {
  const timed = await cards.preview(githubRef(url)!);
  if (timed !== null) previewSchema.parse(timed.preview);
  return timed;
};

describe("githubRef", () => {
  it.each([
    ["", { type: "repository" }],
    ["/pull/12", { type: "pull", number: 12 }],
    ["/pull/12/files", { type: "pull", number: 12 }],
    ["/pull/12/commits/0123abc", { type: "commit", sha: "0123abc" }],
    ["/issues/56", { type: "issue", number: 56 }],
    ["/issues/56#issuecomment-99", { type: "comment", on: "issue", number: 56, of: "issue", id: "99" }],
    ["/pull/12#discussion_r77", { type: "comment", on: "pull", number: 12, of: "review-comment", id: "77" }],
    ["/pull/12/files#r77", { type: "comment", on: "pull", number: 12, of: "review-comment", id: "77" }],
    ["/pull/12#pullrequestreview-5", { type: "comment", on: "pull", number: 12, of: "review", id: "5" }],
    ["/actions/runs/123456789012", { type: "run", id: "123456789012" }],
    ["/actions/runs/1/job/22?pr=3#step:4:1", { type: "job", id: "22" }],
    ["/releases/tag/%40example%2Fwidget%402.4.0", { type: "release", tag: "@example/widget@2.4.0", asset: null }],
    ["/releases/download/v2.4.0/widget.zip", { type: "release", tag: "v2.4.0", asset: "widget.zip" }],
    ["/blob/main/src/widget.ts#L10-L14", { type: "file", ref: "main", path: "src/widget.ts", lines: { from: 10, to: 14 } }],
    ["/blob/main/src/widget.ts#L14C2-L10C1", { type: "file", ref: "main", path: "src/widget.ts", lines: { from: 10, to: 14 } }],
  ])("reads %s", (path, expected) => {
    expect(githubRef(base + path)).toEqual({ owner: "example-org", repo: "widget", ...expected });
  });

  it.each([
    "https://github.com/settings/tokens",
    "https://github.com/example-org",
    "https://github.com/-x/widget",
    "https://github.com/example-org/..%2f..",
    "https://github.com/example-org/$(id)",
    `${base}/pull/0`,
    `${base}/pull/12abc`,
    `${base}/pull/new/branch`,
    `${base}/commit/--help`,
    `${base}/actions/runs/1;id`,
    `${base}/releases/tag/--upload-pack`,
    `${base}/blob/main/..%2F..%2Fetc%2Fpasswd`,
    `${base}/blob/main/a%0Ab`,
    `${base}/compare/a...b`,
    "https://github.com.example.dev/example-org/widget",
    "https://github.com:8443/example-org/widget",
  ])("refuses %s", (url) => {
    expect(githubRef(url)).toBeNull();
  });

  it("gives the pages of one pull request one key, and each comment its own", () => {
    const key = (path: string) => githubKey(githubRef(base + path)!);
    expect(key("/pull/12/files")).toBe(key("/pull/12"));
    expect(key("/pull/12#issuecomment-1")).not.toBe(key("/pull/12"));
    expect(githubKey(githubRef("https://github.com/Example-Org/Widget/pull/12")!)).toBe(key("/pull/12"));
  });
});

describe("the question", () => {
  it("carries values as variables only", () => {
    const { query, variables } = buildQuery([
      { owner: "example-org", repo: "widget", type: "file", ref: "main", path: 'a") { x } #.ts', lines: null },
      { owner: "example-org", repo: "widget", type: "pull", number: 12 },
    ]);
    expect(query).not.toContain("a\")");
    expect(query).not.toContain("example-org");
    expect(variables).toEqual({ o0: "example-org", n0: "widget", x0: 'main:a") { x } #.ts', o1: "example-org", n1: "widget", k1: 12 });
  });

  it("asks one fixed host, and passes text raw so that `@file` is not read", async () => {
    const { calls, cards } = fakeGh({ "release(": { release: { tagName: "@example/x", descriptionHTML: "" } } });
    await card(cards, `${base}/releases/tag/%40example%2Fx`);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.slice(0, 4)).toEqual(["api", "--hostname", "github.com", "graphql"]);
    expect(calls[0]![calls[0]!.indexOf("x0=@example/x") - 1]).toBe("-f");
  });

  it("puts what is asked at the same time into one request", async () => {
    const { calls, cards } = fakeGh({ issueOrPullRequest: { issueOrPullRequest: pull() } });
    await Promise.all(Array.from({ length: 15 }, (_, index) => card(cards, `${base}/pull/${index + 1}`)));
    expect(calls).toHaveLength(1);
  });

  it("stops at its budget, and pauses when gh does not work or little is left", async () => {
    let now = 0;
    const answers: (() => string)[] = [];
    let ran = 0;
    const gh = new Gh({
      now: () => now,
      hourly: 2,
      run: async () => {
        ran++;
        return { stdout: (answers.shift() ?? (() => '{"id":1}'))(), failed: false };
      },
    });
    await gh.rest(["a"]);
    await gh.rest(["a"]);
    await expect(gh.rest(["a"])).rejects.toBeInstanceOf(GhUnavailable);
    expect(ran).toBe(2);
    now += 60 * 60_000 + 1;
    answers.push(() => {
      throw new Error("not signed in");
    });
    await expect(gh.rest(["a"])).rejects.toBeInstanceOf(GhUnavailable);
    await expect(gh.rest(["a"])).rejects.toThrow("paused");
    expect(ran).toBe(3);
    now += 60 * 60_000 + 1;
    answers.push(() => JSON.stringify({ data: { rateLimit: { remaining: 500, resetAt: new Date(now + 600_000).toISOString() } } }));
    await gh.graphql("query { x }", {});
    await expect(gh.rest(["a"])).rejects.toThrow("paused");
  });
});

describe("GithubCards", () => {
  it("knows an open pull request", async () => {
    const { cards } = fakeGh({ issueOrPullRequest: { issueOrPullRequest: pull() } });
    const timed = (await card(cards, `${base}/pull/12/files`))!;
    expect(timed.ttlMs).toBe(180_000);
    expect(timed.preview).toMatchObject({
      url: `${base}/pull/12`,
      title: "Fix the flaky widget test",
      description: "The render test waited for a timer.",
      author: "example-user",
      avatar: person.avatarUrl,
      kind: "github",
      image: null,
      detail: "widget #12 · Open",
      refreshAfter: 180,
      github: { type: "pull", state: "open", checks: "failure", additions: 42, deletions: 7, files: 3, comments: 4, labels: [{ name: "bug", color: "d73a4a" }] },
    });
  });

  it.each([
    [{ isDraft: true }, "draft", "failure"],
    [{ state: "MERGED" }, "merged", null],
    [{ state: "CLOSED" }, "closed", null],
    [{ __typename: "Issue", state: "CLOSED", stateReason: "NOT_PLANNED" }, "not-planned", null],
    [{ __typename: "Issue", state: "CLOSED", stateReason: "COMPLETED" }, "completed", null],
  ])("reads the state of %o", async (more, state, checks) => {
    const { cards } = fakeGh({ issueOrPullRequest: { issueOrPullRequest: pull(more) } });
    const timed = (await card(cards, `${base}/issues/12`))!;
    expect(timed.preview.github).toMatchObject({ state, checks });
    if (state !== "draft") {
      expect(timed.ttlMs).toBeGreaterThan(24 * 60 * 60_000);
      expect(timed.preview.refreshAfter).toBeUndefined();
    }
  });

  it.each([
    [{ isInMergeQueue: true }, { state: "open", inMergeQueue: true }],
    [{ isInMergeQueue: false }, { state: "open", inMergeQueue: false }],
    [{}, { state: "open" }],
    [{ state: "MERGED", isInMergeQueue: false }, { state: "merged" }],
    [{ __typename: "Issue" }, { state: "open" }],
  ])("tells of the merge queue for %o", async (more, told) => {
    const { cards } = fakeGh({ issueOrPullRequest: { issueOrPullRequest: pull(more) } });
    const { state, inMergeQueue } = (await card(cards, `${base}/pull/12`))!.preview.github!;
    expect({ state, inMergeQueue }).toEqual({ inMergeQueue: undefined, ...told });
  });

  it("shows the lines a link points to", async () => {
    const content = Array.from({ length: 30 }, (_, index) => `    line${index + 1}`).join("\n");
    const { cards } = fakeGh({ "... on Blob": { object: { byteSize: 300, isBinary: false, text: content } } });
    const timed = (await card(cards, `${base}/blob/main/src/widget.ts#L10-L12`))!;
    expect(timed.preview).toMatchObject({ title: "widget.ts:10–12", description: "src/widget.ts", code: { path: "src/widget.ts", from: 10, lines: ["line10", "line11", "line12"] } });
    const binary = fakeGh({ "... on Blob": { object: { byteSize: 300, isBinary: true, text: null } } });
    expect((await card(binary.cards, `${base}/blob/main/icon.png`))!.preview).toMatchObject({ title: "icon.png", code: null, fileSize: 300 });
  });

  it("knows commits, releases, their files, and repositories", async () => {
    const { cards } = fakeGh({
      "... on Commit": { object: { oid: "0123456789abcdef0123456789abcdef01234567", messageHeadline: "Wait for the frame", messageBody: "", additions: 3, deletions: 1, changedFilesIfAvailable: 1, authoredDate: "2026-11-18T08:30:00Z", author: { name: "Example User", user: null }, statusCheckRollup: { state: "SUCCESS" } } },
      "release(": { release: { name: "Widget 2.4", tagName: "v2.4.0", publishedAt: "2026-11-18T08:30:00Z", descriptionHTML: "<h2>What's new</h2><ul><li>Faster builds</li><li>A new CLI</li></ul>", author: person, releaseAssets: { nodes: [{ name: "widget.zip", size: 2048 }] } } },
      stargazerCount: { description: "Widgets.", stargazerCount: 1234, primaryLanguage: { name: "TypeScript" }, owner: person },
    });
    expect((await card(cards, `${base}/commit/0123456`))!.preview).toMatchObject({ title: "Wait for the frame", author: "Example User", github: { type: "commit", ref: "0123456", checks: "success" } });
    expect((await card(cards, `${base}/releases/tag/v2.4.0`))!.preview).toMatchObject({ title: "Widget 2.4", description: "Faster builds · A new CLI", github: { ref: "v2.4.0" } });
    expect((await card(cards, `${base}/releases/download/v2.4.0/widget.zip`))!.preview).toMatchObject({ title: "widget.zip", fileSize: 2048 });
    expect((await card(cards, base))!.preview).toMatchObject({ title: "example-org/widget", kind: "repository", detail: "TypeScript", github: { stars: 1234 } });
  });

  it("knows how a run and a job went", async () => {
    const run = { id: 1, name: "CI", display_title: "Fix the flaky test", status: "completed", conclusion: "success", head_branch: "main", run_started_at: "2026-11-18T08:30:00Z", updated_at: "2026-11-18T08:34:32Z", actor: { login: "example-user", avatar_url: person.avatarUrl }, repository: { full_name: "example-org/widget" } };
    const { cards } = fakeGh({}, {
      "repos/example-org/widget/actions/runs/1": run,
      "repos/example-org/widget/actions/runs/2": { ...run, status: "in_progress", conclusion: null },
      "repos/example-org/widget/actions/jobs/3": { id: 3, name: "test (node 26)", workflow_name: "CI", status: "completed", conclusion: "failure", head_branch: "main", html_url: `${base}/actions/runs/1/job/3`, started_at: "2026-11-18T08:30:00Z", completed_at: "2026-11-18T08:31:00Z", steps: [{ name: "Install", conclusion: "success" }, { name: "Run the tests", conclusion: "failure" }] },
    });
    expect((await card(cards, `${base}/actions/runs/1`))!.preview).toMatchObject({ title: "Fix the flaky test", github: { state: "success", workflow: "CI", ref: "main", seconds: 272 } });
    const running = (await card(cards, `${base}/actions/runs/2`))!;
    expect(running).toMatchObject({ ttlMs: 60_000, preview: { refreshAfter: 60, github: { state: "running", seconds: null } } });
    expect((await card(cards, `${base}/actions/runs/1/job/3`))!.preview).toMatchObject({ title: "test (node 26)", description: "Run the tests", github: { type: "job", state: "failure", seconds: 60 } });
    expect(await card(cards, `${base}/actions/runs/404`)).toBeNull();
  });

  it("shows a comment under the title it belongs to, and the issue when the comment is gone", async () => {
    const { cards } = fakeGh({ issueOrPullRequest: { issueOrPullRequest: pull() } }, {
      "repos/example-org/widget/issues/comments/99": { id: 99, body_text: "Works for me now.", html_url: `${base}/pull/12#issuecomment-99`, user: { login: "another-user", avatar_url: null }, created_at: "2026-11-19T08:30:00Z" },
    });
    expect((await card(cards, `${base}/pull/12#issuecomment-99`))!.preview).toMatchObject({ title: "Fix the flaky widget test", description: "Works for me now.", author: "another-user", avatar: null, github: { type: "comment", number: 12, state: null } });
    expect((await card(cards, `${base}/pull/12#issuecomment-98`))!.preview.github).toMatchObject({ type: "pull", state: "open" });
  });
});

describe("Unfurler with GitHub", () => {
  const page = { transport: () => new URL("http://127.0.0.1:9/"), resolve: async () => [{ address: "127.0.0.1", family: 4 as const }], allowAddress: () => true };
  const make = (run: GhRunner, known?: () => Promise<StoredPreview | null>) => {
    const db = new Database(":memory:");
    for (const statement of MIGRATIONS) db.exec(statement);
    const clock = { now: 1_800_000_000_000 };
    const cards = new GithubCards(new Gh({ run, now: () => clock.now }));
    return { clock, unfurler: new Unfurler({ cache: new UnfurlCache<StoredPreview>(db, () => clock.now), ttlMs: 86_400_000, net: page, github: () => cards, githubKnown: known }) };
  };

  it("keeps what is merged, and asks again for what is open", async () => {
    const { calls, cards } = fakeGh({ issueOrPullRequest: { issueOrPullRequest: pull() } });
    const db = new Database(":memory:");
    for (const statement of MIGRATIONS) db.exec(statement);
    let now = 1_800_000_000_000;
    const unfurler = new Unfurler({ cache: new UnfurlCache<StoredPreview>(db, () => now), ttlMs: 1, net: page, github: () => cards });
    await unfurler.unfurl(`${base}/pull/12`);
    await unfurler.unfurl(`${base}/pull/12/checks`);
    expect(calls).toHaveLength(1);
    now += 181_000;
    await unfurler.unfurl(`${base}/pull/12`);
    expect(calls).toHaveLength(2);
    unfurler.forget(githubRef(`${base}/pull/12`)!);
    await unfurler.unfurl(`${base}/pull/12`);
    expect(calls).toHaveLength(3);
  });

  it("falls back to the synced list, and only for minutes to nothing, while gh does not work", async () => {
    const broken: GhRunner = async () => {
      throw new Error("not signed in");
    };
    const synced = syncedPreview("example-org/widget", { kind: "pr", number: 12, state: "OPEN", title: "Fix it", author: "app/example-bot", body: "" });
    const known = make(broken, async () => synced);
    expect(await known.unfurler.unfurl(`${base}/pull/12`)).toMatchObject({ ok: true, preview: { title: "Fix it", author: "example-bot", github: { state: "open", checks: null, additions: null } } });

    let works = false;
    const { cards: _cards, calls } = fakeGh({});
    const later = make(async (args, timeout) => {
      calls.push(args);
      return works ? { stdout: JSON.stringify({ data: { r0: { nameWithOwner: "example-org/widget", issueOrPullRequest: pull() } } }), failed: false } : broken(args, timeout);
    });
    expect((await later.unfurler.unfurl(`${base}/pull/12`)).ok).toBe(false);
    works = true;
    later.clock.now += 5 * 60_000 + 1;
    expect((await later.unfurler.unfurl(`${base}/pull/12`)).ok).toBe(true);
  });
});

describe("words", () => {
  it("are short", () => {
    expect([0, 999, 1000, 1234, 45_600, 2_500_000].map(short)).toEqual(["0", "999", "1k", "1.2k", "46k", "2.5M"]);
    expect([5, 60, 272, 3_720].map(duration)).toEqual(["5s", "1m", "4m 32s", "1h 2m"]);
    expect(firstWords("<h1>Changes</h1><p>One</p><ul><li>Two<ul><li>Deep</li></ul></li></ul>")).toBe("One · TwoDeep");
    expect(place(syncedPreview("example-org/widget", { kind: "issue", number: 5, state: "CLOSED", title: "x", author: "a", body: "" })!.github!)).toBe("widget #5");
  });

  it("shows a file from its first line with something on it", () => {
    expect(codeOf("\n\n# Widget\n\n\ttext\n", "README.md", null)).toEqual({ path: "README.md", from: 3, lines: ["# Widget", "", "  text"] });
    expect(codeOf("a\nb", "x", { from: 90, to: 95 })).toBeNull();
    expect(codeOf("x".repeat(500), "x", null)!.lines[0]).toHaveLength(160);
  });
});
