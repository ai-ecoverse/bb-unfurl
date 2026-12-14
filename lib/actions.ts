// Quick actions on pull request cards. A click does not touch GitHub: it
// asks the thread's agent to merge or close the PR, and the agent acts.
// Pure, so the server (which builds the message) and the app share it.

export const PR_ACTIONS = ["merge", "close"] as const;
export type PrAction = (typeof PR_ACTIONS)[number];

export const PR_ACTION_LABELS: Record<PrAction, { label: string; confirm: string; sent: string }> = {
  merge: { label: "Merge", confirm: "Confirm merge", sent: "Asked to merge" },
  close: { label: "Close", confirm: "Confirm close", sent: "Asked to close" },
};

export interface PrRef {
  owner: string;
  repo: string;
  number: number;
  /** `https://github.com/<owner>/<repo>/pull/<number>`, without sub-pages. */
  url: string;
}

const PR_URL = /^https?:\/\/(?:www\.)?github\.com\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)(?:[/?#]|$)/i;

/** The pull request a URL points at (sub-pages like `/files` included), or null. */
export function prRef(url: string): PrRef | null {
  const match = PR_URL.exec(url);
  if (match === null) return null;
  const number = Number(match[3]);
  if (!Number.isSafeInteger(number) || number <= 0) return null;
  const [owner, repo] = [match[1]!, match[2]!];
  if (owner === "." || owner === ".." || repo === "." || repo === "..") return null;
  return { owner, repo, number, url: `https://github.com/${owner}/${repo}/pull/${number}` };
}

/**
 * What the agent reads: an instruction, as if the user had typed it. The
 * second paragraph says the button did nothing on GitHub; agents shown a bare
 * "Clicked Merge" took it for GitHub's own button and went looking for a merge
 * that never happened ("your click didn't go through").
 */
export function actionMessage(action: PrAction, pr: PrRef): string {
  const ref = `${pr.owner}/${pr.repo}#${pr.number}`;
  const label = PR_ACTION_LABELS[action].label;
  const ask = action === "merge" ? `Merge ${ref}: ${pr.url}` : `Close ${ref} without merging it: ${pr.url}`;
  const yourself = action === "merge" ? "merge it yourself" : "close it yourself";
  return `${ask}\n\n(Sent with the **${label}** button on this pull request's link preview. The button only sends this message and changes nothing on GitHub, so ${yourself}.)`;
}

const ACTION_TEXT = [
  /^\s*(?:Merge|Close) [\w.-]+\/[\w.-]+#\d+(?: without merging it)?: https:\/\/\S+\s*\(Sent with the \*{0,2}(?:Merge|Close)\*{0,2} button on this pull request's link preview\./,
  // Earlier versions: "Clicked **Merge** on the link preview for owner/repo#1: url".
  /^\s*Clicked \*{0,2}(?:Merge|Close)\*{0,2} on the link preview for /,
];

/** A message this plugin sent for a click (Markdown or rendered text): it gets no card, the user just saw one. */
export function isActionMessage(text: string | null | undefined): boolean {
  return typeof text === "string" && ACTION_TEXT.some((pattern) => pattern.test(text));
}

/** The bb thread a rendered message belongs to, from its timeline row; null outside a thread timeline. */
export function threadIdOf(element: Element | null): string | null {
  const row = element?.closest("[data-timeline-row-id]")?.getAttribute("data-timeline-row-id");
  const id = row?.split(":")[0] ?? "";
  return THREAD_ID.test(id) ? id : null;
}

export const THREAD_ID = /^thr_[a-z0-9]{4,40}$/;
