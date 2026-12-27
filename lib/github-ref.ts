// What a github.com URL points at. Pure and strict: these values end up as
// variables of a `gh` call, so anything that is not plainly an owner, a
// repository, a number, a tag or a path is refused, and the link falls back
// to the page's own metadata.

interface Repo {
  owner: string;
  repo: string;
}

export type GithubRef = Repo &
  (
    | { type: "repository" }
    | { type: "pull"; number: number }
    | { type: "issue"; number: number }
    /** A comment on an issue or pull request, by its REST id. */
    | { type: "comment"; on: "pull" | "issue"; number: number; of: "issue" | "review-comment" | "review"; id: string }
    | { type: "commit"; sha: string }
    | { type: "release"; tag: string; asset: string | null }
    | { type: "run"; id: string }
    | { type: "job"; id: string }
    | { type: "file"; ref: string; path: string; lines: { from: number; to: number } | null }
  );

const OWNER = /^[a-z\d](?:[a-z\d-]{0,38})$/i;
const REPO = /^(?!\.{1,2}$)[\w.-]{1,100}$/;
const ID = /^[1-9]\d{0,18}$/;
/** Git's own rules, tightened: no control characters, spaces, `..`, `:`, `~`, `^`, `@{` or a leading dash. */
const REF = /^(?!-)(?!.*(?:\.\.|@\{))[\w.@+/#=,-]{1,200}$/;
/** First path segments that are GitHub's own pages, not an account. */
const NOT_OWNERS = new Set(
  "about apps codespaces collections contact customer-stories enterprise enterprises events explore features issues login marketplace new notifications orgs organizations pricing pulls search security sessions settings signup site sponsors stars team topics trending users".split(" "),
);

/** The fragments that say which part of a page is meant; the URL policy keeps them. */
export const GITHUB_FRAGMENT = /^#(?:L\d+(?:C\d+)?(?:-L?\d+(?:C\d+)?)?|issuecomment-\d+|discussion_r\d+|r\d+|pullrequestreview-\d+)$/;

function number(value: string | undefined): number | null {
  if (value === undefined || !ID.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed < 2 ** 31 ? parsed : null;
}

function decoded(parts: string[]): string | null {
  try {
    const text = parts.map(decodeURIComponent).join("/");
    // eslint-disable-next-line no-control-regex
    return text === "" || text.length > 1000 || /[\u0000-\u001f\u007f\\]|(?:^|\/)\.{1,2}(?:\/|$)/.test(text) ? null : text;
  } catch {
    return null;
  }
}

export function githubRef(href: string): GithubRef | null {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  if (!/^(?:www\.)?github\.com$/i.test(url.hostname) || url.port !== "") return null;
  const [owner, repo, page, ...rest] = url.pathname.split("/").filter(Boolean);
  if (owner === undefined || repo === undefined || !OWNER.test(owner) || !REPO.test(repo)) return null;
  if (NOT_OWNERS.has(owner.toLowerCase())) return null;
  const at: Repo = { owner, repo: repo.replace(/\.git$/i, "") };
  if (!REPO.test(at.repo)) return null;
  if (page === undefined) return { ...at, type: "repository" };
  const fragment = url.hash.slice(1);

  if (page === "pull" || page === "issues") {
    const n = number(rest[0]);
    if (n === null) return null;
    const on = page === "pull" ? ("pull" as const) : ("issue" as const);
    const comment = /^(issuecomment-|discussion_r|r|pullrequestreview-)(\d+)$/.exec(fragment);
    if (comment !== null && ID.test(comment[2]!)) {
      const of = comment[1] === "issuecomment-" ? "issue" : comment[1] === "pullrequestreview-" ? "review" : "review-comment";
      return { ...at, type: "comment", on, number: n, of, id: comment[2]! };
    }
    // One commit of a pull request is that commit.
    if (on === "pull" && rest[1] === "commits" && /^[\da-f]{7,40}$/i.test(rest[2] ?? "")) return { ...at, type: "commit", sha: rest[2]!.toLowerCase() };
    return { ...at, type: on, number: n };
  }
  if (page === "commit") return /^[\da-f]{7,40}$/i.test(rest[0] ?? "") ? { ...at, type: "commit", sha: rest[0]!.toLowerCase() } : null;
  if (page === "actions" && rest[0] === "runs") {
    const [, run, kind, job] = rest;
    if (run === undefined || !ID.test(run)) return null;
    return (kind === "job" || kind === "jobs") && job !== undefined && ID.test(job) ? { ...at, type: "job", id: job } : { ...at, type: "run", id: run };
  }
  if (page === "releases" && (rest[0] === "tag" || rest[0] === "download")) {
    const asset = rest[0] === "download" ? decoded(rest.slice(-1)) : null;
    const tag = decoded(rest[0] === "download" ? rest.slice(1, -1) : rest.slice(1));
    return tag !== null && REF.test(tag) && (rest[0] === "tag" || asset !== null) ? { ...at, type: "release", tag, asset } : null;
  }
  if (page === "blob") {
    const ref = decoded(rest.slice(0, 1));
    const path = decoded(rest.slice(1));
    if (ref === null || path === null || !REF.test(ref)) return null;
    const lines = /^L(\d{1,7})(?:C\d+)?(?:-L?(\d{1,7})(?:C\d+)?)?$/.exec(fragment);
    const [from, to] = lines === null ? [0, 0] : [Number(lines[1]), Number(lines[2] ?? lines[1])].sort((a, b) => a - b);
    return { ...at, type: "file", ref, path, lines: from! > 0 ? { from: from!, to: to! } : null };
  }
  return null;
}

/** One key per thing, so `/pull/1`, `/pull/1/files` and `/pull/1/checks` share an answer. */
export function githubKey(ref: GithubRef): string {
  const repo = `${ref.owner}/${ref.repo}`.toLowerCase();
  const { owner: _owner, repo: _repo, type, ...rest } = ref;
  return `github:${type}:${repo}:${JSON.stringify(rest)}`;
}
