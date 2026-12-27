// The second way out of this plugin, beside safeFetch: GitHub's API through
// the `gh` that is signed in on the bb server.
//
// It asks one fixed host, only reads, and runs without a shell. Callers pass
// values that lib/github-ref.ts validated; they travel as GraphQL variables
// or as segments of a REST path, never as part of a query. Many agents share
// the account behind `gh`, so questions that come together go out as one
// GraphQL request, and a budget keeps this plugin to a few percent of
// GitHub's hourly limit.
import { experimental_execHostFileCallback as execFile } from "@get-bb/plugin-sdk/process";

export const GH_HOST = "github.com";

/** Runs `gh` and returns what it printed, also when it failed: GraphQL answers in part. */
export type GhRunner = (args: string[], timeoutMs: number) => Promise<{ stdout: string; failed: boolean }>;

export const runGh: GhRunner = (args, timeoutMs) =>
  new Promise((resolve, reject) => {
    execFile("gh", args, { timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024, encoding: "utf8" }, (error, stdout, stderr) => {
      if (error !== null && stdout.trim() === "") reject(new Error(`gh failed: ${stderr.trim().slice(0, 200) || error.message}`));
      else resolve({ stdout, failed: error !== null });
    });
  });

/** GitHub was not asked: out of budget, or `gh` recently did not work. */
export class GhUnavailable extends Error {}

const HOUR = 60 * 60_000;

export interface GhOptions {
  run?: GhRunner;
  now?: () => number;
  /** Requests an hour; GitHub allows the account 5,000. */
  hourly?: number;
  timeoutMs?: number;
}

/** One value for a query: its text, or a number GitHub wants as one. */
export type Variables = Record<string, string | number>;

export class Gh {
  private readonly run: GhRunner;
  private readonly now: () => number;
  private readonly hourly: number;
  private readonly timeoutMs: number;
  private readonly spent: number[] = [];
  private pausedUntil = 0;

  constructor(options: GhOptions = {}) {
    this.run = options.run ?? runGh;
    this.now = options.now ?? Date.now;
    this.hourly = options.hourly ?? 240;
    this.timeoutMs = options.timeoutMs ?? 15_000;
  }

  private spend(): void {
    const now = this.now();
    if (now < this.pausedUntil) throw new GhUnavailable("paused");
    while (this.spent.length > 0 && this.spent[0]! <= now - HOUR) this.spent.shift();
    if (this.spent.length >= this.hourly) throw new GhUnavailable("over budget");
    this.spent.push(now);
  }

  private async json(args: string[]): Promise<unknown> {
    this.spend();
    let stdout: string;
    try {
      ({ stdout } = await this.run(["api", "--hostname", GH_HOST, ...args], this.timeoutMs));
      return JSON.parse(stdout) as unknown;
    } catch (error) {
      // Not installed, not signed in, no network: the next card need not find out again.
      this.pausedUntil = this.now() + 60_000;
      throw new GhUnavailable(error instanceof Error ? error.message : String(error));
    }
  }

  /** One GraphQL request. Missing items are null in the answer. */
  async graphql(query: string, variables: Variables): Promise<Record<string, unknown>> {
    const args = ["graphql", "-f", `query=${query}`];
    for (const [name, value] of Object.entries(variables)) {
      // -f takes a value as it is; -F would read a file for "@name", so only numbers use it.
      args.push(typeof value === "number" ? "-F" : "-f", `${name}=${value}`);
    }
    const answer = (await this.json(args)) as { data?: Record<string, unknown> | null };
    const data = answer.data;
    if (typeof data !== "object" || data === null) throw new GhUnavailable("no data");
    const limit = data.rateLimit as { remaining?: unknown; resetAt?: unknown } | undefined;
    if (typeof limit?.remaining === "number" && limit.remaining < 1_000 && typeof limit.resetAt === "string") {
      // The others need what is left.
      this.pausedUntil = Date.parse(limit.resetAt) || this.now() + HOUR / 4;
    }
    return data;
  }

  /** One REST read, comments as plain text; null when GitHub has no such thing. */
  async rest(segments: (string | number)[]): Promise<Record<string, unknown> | null> {
    const path = segments.map((segment) => encodeURIComponent(String(segment))).join("/");
    const answer = await this.json(["--method", "GET", "-H", "Accept: application/vnd.github.text+json", path]);
    if (typeof answer !== "object" || answer === null || Array.isArray(answer)) return null;
    // An error comes as `{ message, documentation_url, status }`.
    return "documentation_url" in answer && "status" in answer && !("id" in answer) ? null : (answer as Record<string, unknown>);
  }
}
