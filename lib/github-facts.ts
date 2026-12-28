// Cards for GitHub links from facts, through `gh` (lib/gh.ts).
//
// Pull requests, issues, commits, releases, files and repositories that are
// asked for at about the same time share one GraphQL request, which costs one
// point however many they are. Runs, jobs and comments have no lookup by
// their id there, so each is one REST read.
import { load } from "cheerio";
import type { Code, GithubFacts, GithubState } from "../contract.js";
import { GhUnavailable, type Gh, type Variables } from "./gh.js";
import type { GithubRef } from "./github-ref.js";
import { DESCRIPTION_MAX, TITLE_MAX, cleanText } from "./metadata.js";
import { emptyPreview, type StoredPreview, type TimedPreview } from "./preview.js";
import { STATE_WORDS } from "./words.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const BATCH_MS = 40;
const BATCH_MAX = 20;
const CODE_LINES = 12;
const CODE_WIDTH = 160;
export const GITHUB_ICON = "https://github.githubassets.com/favicons/favicon.svg";

type Asked = Extract<GithubRef, { type: "repository" | "pull" | "issue" | "commit" | "release" | "file" }>;
type Row = Record<string, unknown>;

// ---------------------------------------------------------------------------
// Reading answers: every field may be missing.

const row = (value: unknown): Row | null => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Row) : null);
const at = (value: unknown, ...path: string[]): unknown => path.reduce<unknown>((inner, name) => row(inner)?.[name], value);
const text = (value: unknown): string | null => (typeof value === "string" && value.trim() !== "" ? value : null);
const count = (value: unknown): number | null => (typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null);
const list = (value: unknown): Row[] => (Array.isArray(value) ? value.map(row).filter((entry) => entry !== null) : []);
const date = (value: unknown): string | null => (typeof value === "string" && !Number.isNaN(Date.parse(value)) ? new Date(value).toISOString() : null);
const picture = (value: unknown): string | null => (typeof value === "string" && /^https:\/\/avatars\.githubusercontent\.com\//.test(value) ? value : null);

function checksOf(rollup: unknown): GithubFacts["checks"] {
  switch (at(rollup, "state")) {
    case "SUCCESS":
      return "success";
    case "FAILURE":
    case "ERROR":
      return "failure";
    case "PENDING":
    case "EXPECTED":
      return "pending";
    default:
      return null;
  }
}

/** The words of a release: its first paragraphs and points, without headings. */
export function firstWords(html: string | null): string | null {
  if (html === null) return null;
  const $ = load(html.slice(0, 40_000));
  $("h1, h2, h3, h4, h5, h6, pre, img, svg").remove();
  const words: string[] = [];
  $("p, li").each((_, element) => {
    if ($(element).parents("li").length > 0) return;
    const line = cleanText($(element).text(), DESCRIPTION_MAX);
    if (line !== null) words.push(line);
  });
  return cleanText(words.length > 0 ? words.join(" · ") : $.root().text(), DESCRIPTION_MAX);
}

/** The lines a link points to, or the file's first ones, moved to the left edge. */
export function codeOf(content: string, path: string, lines: { from: number; to: number } | null): Code | null {
  const all = content.replace(/\r\n?/g, "\n").split("\n");
  let start = (lines?.from ?? 1) - 1;
  if (lines === null) while (start < all.length && all[start]!.trim() === "") start++;
  const end = Math.min(lines?.to ?? all.length, start + CODE_LINES, all.length);
  const shown = all.slice(start, end).map((line) => line.replace(/\t/g, "  ").trimEnd());
  while (shown.length > 0 && shown.at(-1) === "") shown.pop();
  if (shown.length === 0) return null;
  const margin = Math.min(...shown.filter((line) => line !== "").map((line) => line.length - line.trimStart().length));
  return { path, from: start + 1, lines: shown.map((line) => line.slice(margin, margin + CODE_WIDTH)) };
}

// ---------------------------------------------------------------------------
// Asking

const PERSON = "login avatarUrl(size: 96)";
const LABELS = "labels(first: 4) { nodes { name color } }";
const ROLLUP = "statusCheckRollup { state }";
const FIELDS: Record<Asked["type"], string> = {
  repository: `description stargazerCount pushedAt primaryLanguage { name } owner { ${PERSON} }`,
  pull: "",
  issue: "",
  commit: `object(expression: $x) { ... on Commit { oid messageHeadline messageBody additions deletions changedFilesIfAvailable authoredDate author { name avatarUrl(size: 96) user { ${PERSON} } } ${ROLLUP} } }`,
  release: `release(tagName: $x) { name tagName isPrerelease publishedAt descriptionHTML author { ${PERSON} } releaseAssets(first: 1, name: $y) { nodes { name size } } }`,
  file: "object(expression: $x) { ... on Blob { byteSize isBinary text } }",
};
FIELDS.pull = FIELDS.issue = `issueOrPullRequest(number: $k) { __typename
  ... on PullRequest { number title state isDraft isInMergeQueue additions deletions changedFiles createdAt bodyText headRefName author { ${PERSON} } ${LABELS} comments { totalCount } commits(last: 1) { nodes { commit { ${ROLLUP} } } } }
  ... on Issue { number title state stateReason createdAt bodyText author { ${PERSON} } ${LABELS} comments { totalCount } } }`;

/** One request for all of `refs`; only the query's own text and our variable names are in it. */
export function buildQuery(refs: readonly Asked[]): { query: string; variables: Variables } {
  const variables: Variables = {};
  const declared: string[] = [];
  const parts = refs.map((ref, index) => {
    const add = (name: string, type: "String!" | "Int!", value: string | number) => {
      variables[`${name}${index}`] = value;
      declared.push(`$${name}${index}: ${type}`);
    };
    add("o", "String!", ref.owner);
    add("n", "String!", ref.repo);
    if (ref.type === "pull" || ref.type === "issue") add("k", "Int!", ref.number);
    if (ref.type === "commit") add("x", "String!", ref.sha);
    if (ref.type === "file") add("x", "String!", `${ref.ref}:${ref.path}`);
    if (ref.type === "release") {
      add("x", "String!", ref.tag);
      add("y", "String!", ref.asset ?? "");
    }
    const fields = FIELDS[ref.type].replace(/\$([kxy])\b/g, `$$$1${index}`);
    return `r${index}: repository(owner: $o${index}, name: $n${index}) { nameWithOwner ${fields} }`;
  });
  return { query: `query (${declared.join(", ")}) { rateLimit { remaining resetAt } ${parts.join("\n")} }`, variables };
}

function preview(url: string, title: string, facts: Partial<GithubFacts> & Pick<GithubFacts, "type" | "repo">, rest: Partial<StoredPreview> = {}): StoredPreview {
  const github: GithubFacts = {
    number: null,
    state: null,
    checks: null,
    additions: null,
    deletions: null,
    files: null,
    comments: null,
    stars: null,
    labels: [],
    ref: null,
    workflow: null,
    seconds: null,
    ...facts,
  };
  const name = github.repo.split("/")[1]!;
  return {
    ...emptyPreview(url, cleanText(title, TITLE_MAX) ?? github.repo),
    siteName: "GitHub",
    kind: github.type === "repository" ? "repository" : "github",
    favicon: GITHUB_ICON,
    // For apps that do not know `github` yet.
    detail: [github.number === null ? name : `${name} #${github.number}`, github.state === null ? github.ref : STATE_WORDS[github.state]].filter(Boolean).join(" · "),
    ...rest,
    github,
  };
}

function person(value: unknown): Pick<StoredPreview, "author" | "avatar"> {
  return { author: cleanText(at(value, "login"), 120), avatar: picture(at(value, "avatarUrl")) };
}

function itemPreview(repo: string, item: Row): TimedPreview | null {
  const number = count(item.number);
  const title = text(item.title);
  if (number === null || number === 0 || title === null) return null;
  const isPull = item.__typename === "PullRequest";
  const open = item.state === "OPEN";
  const state: GithubState = open
    ? item.isDraft === true
      ? "draft"
      : "open"
    : item.state === "MERGED"
      ? "merged"
      : isPull
        ? "closed"
        : item.stateReason === "NOT_PLANNED" || item.stateReason === "DUPLICATE"
          ? "not-planned"
          : "completed";
  // How the checks went says nothing any more once it is merged or closed.
  const checks = open ? checksOf(at(list(at(item, "commits", "nodes"))[0], "commit", "statusCheckRollup")) : null;
  const ttlMs = open ? (isPull ? 3 : 5) * MINUTE : 7 * DAY;
  return {
    ttlMs,
    preview: preview(
      `https://github.com/${repo}/${isPull ? "pull" : "issues"}/${number}`,
      title,
      {
        type: isPull ? "pull" : "issue",
        repo,
        number,
        state,
        ...(isPull && open && typeof item.isInMergeQueue === "boolean" ? { inMergeQueue: item.isInMergeQueue } : {}),
        checks,
        additions: count(item.additions),
        deletions: count(item.deletions),
        files: count(item.changedFiles),
        comments: count(at(item, "comments", "totalCount")),
        labels: list(at(item, "labels", "nodes")).flatMap((label) => {
          const color = String(label.color ?? "").toLowerCase();
          const name = cleanText(label.name, 50);
          return name !== null && /^[0-9a-f]{6}$/.test(color) ? [{ name, color }] : [];
        }),
        ref: cleanText(item.headRefName, 200),
      },
      {
        ...person(item.author),
        description: cleanText(item.bodyText, DESCRIPTION_MAX),
        publishedAt: date(item.createdAt),
        ...(open ? { refreshAfter: ttlMs / 1000 } : {}),
      },
    ),
  };
}

/** An issue or pull request as far as bb's GitHub plugin has it in its synced list. */
export function syncedPreview(repo: string, item: { kind: string; number: number; state: string; title: string; author: string; body: string }): StoredPreview | null {
  return (
    itemPreview(repo, {
      __typename: item.kind === "pr" ? "PullRequest" : "Issue",
      number: item.number,
      title: item.title,
      state: item.state.toUpperCase(),
      bodyText: item.body,
      author: { login: item.author.replace(/^app\//, "") },
    })?.preview ?? null
  );
}

/** The preview from one repository's part of the answer; null when there is no such thing. */
export function previewFrom(ref: Asked, answer: unknown): TimedPreview | null {
  const repository = row(answer);
  const repo = text(repository?.nameWithOwner);
  if (repository === null || repo === null) return null;
  const base = `https://github.com/${repo}`;
  switch (ref.type) {
    case "pull":
    case "issue": {
      const item = row(repository.issueOrPullRequest);
      return item === null ? null : itemPreview(repo, item);
    }
    case "repository":
      return {
        ttlMs: DAY,
        preview: preview(
          base,
          repo,
          { type: "repository", repo, stars: count(repository.stargazerCount) },
          {
            description: cleanText(repository.description, DESCRIPTION_MAX),
            avatar: picture(at(repository, "owner", "avatarUrl")),
            detail: cleanText(at(repository, "primaryLanguage", "name"), 40),
          },
        ),
      };
    case "commit": {
      const commit = row(repository.object);
      const oid = text(commit?.oid);
      if (commit === null || oid === null) return null;
      const checks = checksOf(commit.statusCheckRollup);
      const user = row(at(commit, "author", "user"));
      return {
        ttlMs: checks === "pending" ? 3 * MINUTE : 7 * DAY,
        preview: preview(
          `${base}/commit/${oid}`,
          text(commit.messageHeadline) ?? oid.slice(0, 7),
          {
            type: "commit",
            repo,
            checks,
            additions: count(commit.additions),
            deletions: count(commit.deletions),
            files: count(commit.changedFilesIfAvailable),
            ref: oid.slice(0, 7),
          },
          {
            ...person(user),
            author: cleanText(user?.login, 120) ?? cleanText(at(commit, "author", "name"), 120),
            description: cleanText(commit.messageBody, DESCRIPTION_MAX),
            publishedAt: date(commit.authoredDate),
            ...(checks === "pending" ? { refreshAfter: 180 } : {}),
          },
        ),
      };
    }
    case "release": {
      const release = row(repository.release);
      const tag = text(release?.tagName);
      if (release === null || tag === null) return null;
      const asset = list(at(release, "releaseAssets", "nodes"))[0];
      if (ref.asset !== null && asset === undefined) return null;
      const words = firstWords(text(release.descriptionHTML));
      return {
        ttlMs: DAY,
        preview: preview(
          `${base}/releases/tag/${encodeURIComponent(tag)}`,
          ref.asset ?? text(release.name) ?? tag,
          { type: "release", repo, ref: tag },
          {
            ...person(release.author),
            description: words,
            publishedAt: date(release.publishedAt),
            fileSize: ref.asset === null ? null : count(asset?.size),
          },
        ),
      };
    }
    case "file": {
      const blob = row(repository.object);
      if (blob === null || count(blob.byteSize) === null) return null;
      const content = blob.isBinary === false ? text(blob.text) : null;
      const exact = /^[\da-f]{40}$/i.test(ref.ref);
      const lines = ref.lines === null ? "" : ref.lines.from === ref.lines.to ? `:${ref.lines.from}` : `:${ref.lines.from}–${ref.lines.to}`;
      return {
        ttlMs: exact ? 30 * DAY : HOUR,
        preview: preview(
          `${base}/blob/${ref.ref}/${ref.path.split("/").map(encodeURIComponent).join("/")}`,
          `${ref.path.split("/").pop()!}${lines}`,
          { type: "file", repo, ref: exact ? ref.ref.slice(0, 7) : ref.ref },
          {
            description: ref.path.includes("/") ? ref.path : null,
            fileSize: count(blob.byteSize),
            code: content === null ? null : codeOf(content, ref.path, ref.lines),
          },
        ),
      };
    }
  }
}

function runState(status: unknown, conclusion: unknown): GithubState {
  if (status === "in_progress") return "running";
  if (status !== "completed") return "queued";
  switch (conclusion) {
    case "success":
      return "success";
    case "cancelled":
      return "cancelled";
    case "skipped":
    case "neutral":
    case "stale":
      return "skipped";
    case "action_required":
      return "queued";
    default:
      return "failure";
  }
}

/** A run or one of its jobs, from the REST API. */
export function runPreview(ref: Extract<GithubRef, { type: "run" | "job" }>, answer: Row): TimedPreview | null {
  const repo = text(at(answer, "repository", "full_name")) ?? `${ref.owner}/${ref.repo}`;
  const isJob = ref.type === "job";
  const title = text(isJob ? answer.name : answer.display_title) ?? text(answer.name);
  if (title === null || answer.status === undefined) return null;
  const state = runState(answer.status, answer.conclusion);
  const isOver = answer.status === "completed";
  const start = date(isJob ? answer.started_at : (answer.run_started_at ?? answer.created_at));
  const end = date(isJob ? answer.completed_at : answer.updated_at);
  const seconds = isOver && start !== null && end !== null ? Math.round((Date.parse(end) - Date.parse(start)) / 1000) : null;
  const failed = isJob ? list(answer.steps).find((step) => step.conclusion === "failure") : undefined;
  const actor = row(answer.triggering_actor) ?? row(answer.actor);
  return {
    // A finished one can still be run again.
    ttlMs: isOver ? DAY : MINUTE,
    preview: preview(
      isJob ? (text(answer.html_url) ?? `https://github.com/${repo}`) : `https://github.com/${repo}/actions/runs/${ref.id}`,
      title,
      {
        type: ref.type,
        repo,
        state,
        workflow: cleanText(isJob ? answer.workflow_name : answer.name, 100),
        ref: cleanText(answer.head_branch, 200),
        // Beyond a day it was run again rather than long.
        seconds: seconds !== null && seconds >= 0 && seconds < 86_400 ? seconds : null,
      },
      {
        author: cleanText(actor?.login, 120),
        avatar: picture(actor?.avatar_url),
        description: failed === undefined ? null : cleanText(failed.name, 200),
        publishedAt: start,
        ...(isOver ? {} : { refreshAfter: 60 }),
      },
    ),
  };
}

export class GithubCards {
  private waiting: { ref: Asked; settle: (answer: Promise<TimedPreview | null>) => void }[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly gh: Gh) {}

  /**
   * What GitHub says of `ref`; null when it has no such thing for this
   * account. Throws `GhUnavailable` when it could not be asked.
   */
  async preview(ref: GithubRef): Promise<TimedPreview | null> {
    const repo = ["repos", ref.owner, ref.repo];
    switch (ref.type) {
      case "run":
      case "job": {
        const answer = await this.gh.rest([...repo, "actions", ref.type === "run" ? "runs" : "jobs", ref.id]);
        return answer === null ? null : runPreview(ref, answer);
      }
      case "comment": {
        const parts = ref.of === "issue" ? ["issues", "comments", ref.id] : ref.of === "review-comment" ? ["pulls", "comments", ref.id] : ["pulls", ref.number, "reviews", ref.id];
        const [answer, parent] = await Promise.all([this.gh.rest([...repo, ...parts]), this.ask({ owner: ref.owner, repo: ref.repo, type: ref.on, number: ref.number })]);
        const about = parent?.preview.github;
        if (parent === null || !about) return null;
        const words = cleanText(answer?.body_text ?? answer?.body, DESCRIPTION_MAX);
        // An empty review, or a comment that was deleted: what it was about.
        if (answer === null || words === null) return parent;
        return {
          ttlMs: 6 * HOUR,
          preview: {
            ...parent.preview,
            url: text(answer.html_url) ?? parent.preview.url,
            description: words,
            author: cleanText(at(answer, "user", "login"), 120),
            avatar: picture(at(answer, "user", "avatar_url")),
            publishedAt: date(answer.created_at ?? answer.submitted_at),
            refreshAfter: null,
            github: { ...about, type: "comment", state: null, checks: null, additions: null, deletions: null, files: null, comments: null, labels: [] },
            detail: `${ref.repo} #${ref.number}`,
          },
        };
      }
      default:
        return this.ask(ref);
    }
  }

  private ask(ref: Asked): Promise<TimedPreview | null> {
    return new Promise((resolve) => {
      this.waiting.push({ ref, settle: resolve });
      if (this.waiting.length >= BATCH_MAX) this.send();
      else this.timer ??= setTimeout(() => this.send(), BATCH_MS);
    });
  }

  private send(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    const batch = this.waiting;
    this.waiting = [];
    if (batch.length === 0) return;
    const { query, variables } = buildQuery(batch.map((entry) => entry.ref));
    const answer = this.gh.graphql(query, variables);
    batch.forEach((entry, index) => entry.settle(answer.then((data) => previewFrom(entry.ref, data[`r${index}`]))));
  }
}

export { GhUnavailable };
