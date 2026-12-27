// How facts read on a card. Pure, so tests can hold it to its words.
import type { GithubFacts, GithubState } from "../contract.js";

export const STATE_WORDS: Record<GithubState, string> = {
  open: "Open",
  draft: "Draft",
  merged: "Merged",
  closed: "Closed",
  completed: "Closed",
  "not-planned": "Not planned",
  success: "Passed",
  failure: "Failed",
  running: "Running",
  queued: "Waiting",
  cancelled: "Cancelled",
  skipped: "Skipped",
};

export const CHECK_WORDS = { success: "Checks passed", failure: "Checks failed", pending: "Checks running" } as const;

/** `1234` → `1.2k`. */
export function short(count: number): string {
  if (count < 1000) return String(count);
  const thousands = count / 1000;
  return thousands < 1000 ? `${thousands < 10 ? thousands.toFixed(1).replace(/\.0$/, "") : Math.round(thousands)}k` : `${(thousands / 1000).toFixed(1).replace(/\.0$/, "")}M`;
}

/** `272` → `4m 32s`. */
export function duration(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return seconds % 60 === 0 ? `${minutes}m` : `${minutes}m ${seconds % 60}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

/** Where it is: `widget #12`, `widget · v2.4.0`. The owner is in the link. */
export function place(github: GithubFacts): string {
  const name = github.repo.split("/")[1] ?? github.repo;
  if (github.number !== null) return `${name} #${github.number}`;
  if (github.type === "repository") return "GitHub";
  return github.ref === null ? name : `${name} · ${github.ref}`;
}
