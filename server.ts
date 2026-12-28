// bb-plugin-unfurl — backend entry.
//
// The browser finds links in rendered messages (app.tsx) and asks this server
// for previews over RPC. The server checks every URL against the same policy,
// fetches the page with an SSRF guard, reads its OpenGraph / Twitter Card /
// oEmbed metadata, caches the answer in the plugin's SQLite database, and
// serves preview images from its own HTTP route so they load through bb
// connect and on phones.
import { randomBytes } from "node:crypto";
import { PluginCliError, cliCommand, defineCli, experimental_PluginRpcRefusal, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { rpcContract, type Preview, type UnfurlConfig } from "./contract.js";
import { MIGRATIONS, UnfurlCache } from "./lib/cache.js";
import { actionMessage, prRef } from "./lib/actions.js";
import { activeClaims } from "./lib/claims.js";
import { Gh, type GhRunner } from "./lib/gh.js";
import { GithubCards, syncedPreview } from "./lib/github-facts.js";
import { githubRef } from "./lib/github-ref.js";
import { GITHUB_PLUGIN_ID, GithubPrState } from "./lib/github-state.js";
import { PrThreadIndex } from "./lib/pr-threads.js";
import { ImageProxy } from "./lib/image-proxy.js";
import { Unfurler, type NetSeams, type StoredPreview } from "./lib/unfurler.js";
import { checkUrl, compilePatterns } from "./lib/url-policy.js";

export { rpcContract };

const HOUR = 60 * 60 * 1000;
const IMAGE_CACHE_BYTES = 128 * 1024 * 1024;
const PLUGIN_LIST_TTL = 60_000;

/** Network seams; production passes none. Tests point every fetch at a local fixture server. */
export interface PluginDeps {
  net?: NetSeams;
  /** What stands in for `gh`. */
  gh?: GhRunner;
}

export function createPlugin(deps: PluginDeps = {}) {
  return (bb: BbPluginApi) => setup(bb, deps);
}

export default createPlugin();

async function setup(bb: BbPluginApi, deps: PluginDeps) {
  const settings = bb.settings.define({
    standalone: {
      type: "boolean",
      label: "Preview links that stand on their own line",
      description: "Show a preview card under a paragraph that is only a link.",
      default: true,
    },
    singleLinkCard: {
      type: "boolean",
      label: "Preview a message's only link",
      description:
        "On devices with hover, a message with exactly one link gets its card under the message, even when the link sits inside a sentence.",
      default: true,
    },
    hover: {
      type: "boolean",
      label: "Preview links in running text on hover",
      description: "Show the same card when the pointer rests on a link inside a sentence.",
      default: true,
    },
    touchCards: {
      type: "boolean",
      label: "List link previews under messages on touch screens",
      description: "Phones and tablets cannot hover, so links in running text get compact cards below the message.",
      default: true,
    },
    maxStandalone: {
      type: "number",
      label: "Preview cards per message",
      experimental_schema: z.number().int().min(0).max(10),
      default: 3,
    },
    maxCompact: {
      type: "number",
      label: "Compact cards per message on touch screens",
      experimental_schema: z.number().int().min(0).max(10),
      default: 4,
    },
    skipPatterns: {
      type: "string",
      label: "Never unfurl",
      description:
        "One pattern per line: a host (`*.corp.example.com`), a URL prefix without the scheme (`github.com/*/pull/*`), or `/regex/`. Lines starting with # are ignored.",
      experimental_multiline: true,
      experimental_schema: z.string().max(20_000),
      default: "",
    },
    prActions: {
      type: "boolean",
      label: "Merge and Close buttons on pull request cards",
      description:
        "A click tells the thread's agent which button you clicked; the agent does the merging or closing. Buttons ask for a second click to confirm.",
      default: true,
    },
    githubFacts: {
      type: "boolean",
      label: "GitHub cards from facts",
      description:
        "Ask GitHub through the `gh` signed in on the bb server: state, checks, lines changed, labels, the linked lines of a file. It also reads your private repositories, and everyone who uses this bb sees those cards. Off, cards show the picture GitHub draws.",
      default: true,
    },
    githubState: {
      type: "boolean",
      label: "Pull request state from the GitHub plugin",
      description:
        "When bb's GitHub plugin is installed, pull request cards show Open, Merged or Closed, and merged or closed ones get no Merge/Close buttons.",
      default: true,
    },
    respectOtherPlugins: {
      type: "boolean",
      label: "Leave hover to other link plugins",
      description:
        "When Link Hovercards is running, its GitHub and Linear links keep its hovercard and get no second one from Unfurl.",
      default: true,
    },
    cacheHours: {
      type: "number",
      label: "Keep previews for (hours)",
      experimental_schema: z.number().int().min(1).max(24 * 30),
      default: 24,
    },
  });

  const db = bb.storage.database();
  bb.storage.migrate(db, MIGRATIONS);
  const cache = new UnfurlCache<StoredPreview>(db);

  let key = await bb.storage.kv.get<string>("image-key");
  if (typeof key !== "string" || key.length < 32) {
    key = randomBytes(32).toString("base64");
    await bb.storage.kv.set("image-key", key);
  }
  const images = new ImageProxy({
    key: Buffer.from(key, "base64"),
    routePath: `/api/v1/plugins/${bb.pluginId}/http/img`,
    cache,
    net: deps.net,
  });

  let current = await settings.get();
  const cards = new GithubCards(new Gh({ run: deps.gh }));
  const makeUnfurler = (hours: number) =>
    new Unfurler({
      cache,
      ttlMs: hours * HOUR,
      net: deps.net,
      log: (message) => bb.log.warn(message),
      github: () => (current.githubFacts ? cards : null),
      githubKnown: async (ref) => {
        if (ref.type !== "pull" && ref.type !== "issue") return null;
        const repo = `${ref.owner}/${ref.repo}`;
        const item = await github.item(ref.type === "pull" ? "pr" : "issue", repo, ref.number);
        return item === null ? null : syncedPreview(repo, item);
      },
    });
  let unfurler = makeUnfurler(current.cacheHours);
  let skip = compilePatterns(current.skipPatterns);
  settings.onChange((next) => {
    current = next;
    skip = compilePatterns(next.skipPatterns);
    unfurler = makeUnfurler(next.cacheHours);
    bb.realtime.publish("config", {});
  });

  let running: { at: number; ids: string[] } | null = null;
  async function runningPlugins(): Promise<string[]> {
    if (running !== null && Date.now() - running.at < PLUGIN_LIST_TTL) return running.ids;
    try {
      const list = await bb.sdk.plugins.list();
      const ids = list.plugins
        .filter((entry) => entry.enabled && entry.status !== "disabled" && entry.status !== "error")
        .map((entry) => entry.id);
      running = { at: Date.now(), ids };
      return ids;
    } catch (error) {
      bb.log.warn(`could not list plugins: ${error instanceof Error ? error.message : String(error)}`);
      return running?.ids ?? [];
    }
  }

  const github = new GithubPrState({
    available: async () => current.githubState && (await runningPlugins()).includes(GITHUB_PLUGIN_ID),
    callRpc: (args) => bb.sdk.plugins.callRpc(args as never) as never,
    facts: async (pr) => {
      if (!current.githubFacts || !current.githubState) return null;
      // Shares the card's answer, so a card and its buttons cost one question.
      const outcome = await unfurler.unfurl(pr.url);
      const { state, inMergeQueue } = (outcome.ok ? outcome.preview.github : null) ?? {};
      if (state === "merged" || state === "closed") return { state };
      return state === "draft" || state === "open" ? { state: "open", ...(inMergeQueue === undefined ? {} : { inMergeQueue }) } : null;
    },
  });

  const prThreads = new PrThreadIndex({
    callRpc: (args) => bb.sdk.plugins.callRpc(args as never) as never,
    running: async () => (current.githubState ? runningPlugins() : []),
    log: (message) => bb.log.info(message),
    listThreads: async () => {
      const threads = await bb.sdk.threads.list({ limit: 200, archived: false });
      return threads.map((thread) => ({ id: thread.id, environmentId: thread.environmentId ?? null }));
    },
  });

  /** The preview the browser gets: images through the signed proxy route. */
  function present(preview: StoredPreview): Preview {
    return {
      ...preview,
      image: preview.image === null ? null : { ...preview.image, src: images.src(preview.image.src) },
      favicon: preview.favicon === null ? null : images.src(preview.favicon),
      ...(preview.avatar ? { avatar: images.src(preview.avatar) } : {}),
    };
  }

  async function config(): Promise<UnfurlConfig> {
    // A window opened: have the PR → thread index ready before its cards ask.
    if (current.prActions || current.githubState) prThreads.warm();
    const claims = current.respectOtherPlugins ? activeClaims(await runningPlugins()) : [];
    return {
      standalone: current.standalone,
      singleLinkCard: current.singleLinkCard,
      prActions: current.prActions,
      hover: current.hover,
      touchCards: current.touchCards,
      maxStandalone: current.maxStandalone,
      maxCompact: current.maxCompact,
      skip: skip.map((pattern) => pattern.source),
      claimed: claims.flatMap((claim) => claim.patterns),
      claimedBy: claims.map((claim) => claim.name),
    };
  }

  bb.rpc.register(rpcContract, {
    async unfurl({ url }) {
      const outcome = await unfurler.unfurl(url, { skip, allowedPorts: deps.net?.allowedPorts });
      return outcome.ok ? { ok: true as const, preview: present(outcome.preview) } : outcome;
    },
    config,
    async prState({ url }) {
      const pr = prRef(url);
      if (pr === null) return { state: null, threads: [], pending: false };
      const [state, owners] = await Promise.all([github.state(pr), prThreads.threadsFor(pr.url)]);
      if (!state.available) return { state: null, ...owners };
      return { state: state.state, ...(state.inMergeQueue === undefined ? {} : { inMergeQueue: state.inMergeQueue }), ...owners };
    },
    async prAction({ threadId, url, action }) {
      if (!current.prActions) throw new experimental_PluginRpcRefusal({ code: "forbidden", message: "Pull request actions are turned off." });
      const pr = prRef(url);
      if (pr === null) throw new experimental_PluginRpcRefusal({ code: "invalid", message: "Not a GitHub pull request URL." });
      // Queue behind a running turn rather than steering it: the agent finishes what it is doing first.
      const sent = await bb.sdk.threads.send({
        threadId,
        mode: "queue-if-active",
        input: [{ type: "text", text: actionMessage(action, pr), mentions: [] }],
        pluginSubmission: { pluginId: bb.pluginId, data: { kind: "pr-action", action, url: pr.url } },
      });
      // The agent is about to change it: the next read should not come from the cache.
      github.forget(pr);
      const ref = githubRef(pr.url);
      if (ref !== null) unfurler.forget(ref);
      prThreads.invalidate();
      return { delivery: sent.delivery };
    },
  });

  bb.http.route("GET", "/img", (c) => images.respond(c.req.url));

  bb.background.schedule("prune", "17 * * * *", async () => {
    const removed = cache.prune(IMAGE_CACHE_BYTES);
    if (removed.previews + removed.images > 0) {
      bb.log.info(`pruned ${removed.previews} previews and ${removed.images} images`);
    }
  });

  bb.cli.register(
    defineCli({
      name: "unfurl",
      summary: "Inspect link previews: what a URL unfurls to, and the preview cache.",
      commands: {
        preview: cliCommand({
          summary: "Show the preview a URL gets in chat (fetches it unless cached).",
          positionals: [{ name: "url", description: "An http(s) URL", required: true }],
          options: {
            json: { type: "boolean", description: "Print the preview as JSON" },
          },
          async run(input) {
            const url = input.positionals.url;
            const outcome = await unfurler.unfurl(url, { skip, allowedPorts: deps.net?.allowedPorts });
            if (input.options.json) return { exitCode: outcome.ok ? 0 : 1, stdout: `${JSON.stringify(outcome, null, 2)}\n` };
            if (!outcome.ok) {
              throw new PluginCliError(`no preview for ${url}: ${outcome.reason}`, {
                code: "no_preview",
                hint: "The link stays a plain link. `bb unfurl check <url>` shows whether the URL policy skips it.",
              });
            }
            const p = outcome.preview;
            const lines = [
              p.title,
              p.description ?? "",
              `${p.siteName ?? p.domain} · ${p.kind}${p.image ? " · image" : ""}${p.detail ? ` · ${p.detail}` : ""}`,
              p.url,
            ].filter((line) => line !== "");
            return { exitCode: 0, stdout: `${lines.join("\n")}\n` };
          },
        }),
        check: cliCommand({
          summary: "Say whether a URL may unfurl, without fetching it.",
          positionals: [{ name: "url", description: "An http(s) URL", required: true }],
          async run(input) {
            const verdict = checkUrl(input.positionals.url, { skip });
            const claims = activeClaims(current.respectOtherPlugins ? await runningPlugins() : []);
            const claimedBy = claims.find((claim) => compilePatterns(claim.patterns).some((pattern) => pattern.test(input.positionals.url)));
            const text = verdict.ok
              ? `unfurls${claimedBy ? ` (hover left to ${claimedBy.name})` : ""}: ${verdict.url}`
              : `skipped: ${verdict.reason}`;
            return { exitCode: 0, stdout: `${text}\n` };
          },
        }),
        "cache stats": cliCommand({
          summary: "Count cached previews, failures and images.",
          async run() {
            const stats = cache.stats();
            return {
              exitCode: 0,
              stdout: `${stats.previews} previews (${stats.failures} without a card), ${stats.images} images, ${(stats.imageBytes / 1024 / 1024).toFixed(1)} MiB\n`,
            };
          },
        }),
        "cache clear": cliCommand({
          summary: "Forget every cached preview and image; links refetch when next shown.",
          async run() {
            cache.clear();
            return { exitCode: 0, stdout: "cleared\n" };
          },
        }),
      },
    }),
  );
}
