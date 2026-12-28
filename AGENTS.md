# bb-unfurl

GitHub: https://github.com/ai-ecoverse/bb-unfurl
Package: `bb-plugin-unfurl` (not on npm; installs from git)
bb plugin id: `unfurl` (from the package name)
CLI: `bb unfurl check|preview|cache stats|cache clear`
Marketplace: self-service listing via the `bb-plugin` topic and `vX.Y.Z` tags. Nothing is tagged yet; do not tag or publish without asking the owner.

## Layout

| Path | What |
| --- | --- |
| `server.ts` | Factory: settings, SQLite cache, RPC (`unfurl`, `config`), signed image route `GET /img`, hourly prune, `bb unfurl` CLI. `createPlugin({ net })` takes network seams for tests. |
| `contract.ts` | Zod schemas shared by server and app (`Preview`, `UnfurlResult`, `UnfurlConfig`). |
| `app.tsx` | One `experimental_appOverlay`: MutationObserver over `[data-message-column] [data-markdown-preview]`, slots + portals for inline and touch cards, hovercards. |
| `components/preview-card.tsx` | `PreviewCard` (inline + hover), `CompactCard` (touch), skeleton. |
| `lib/url-policy.ts` | Pure URL policy shared by browser and server: schemes, private/reserved hosts, bb hosts, auth walls, sensitive URLs, ports, skip patterns, cache keys. |
| `lib/claims.ts` | URL patterns other plugins own (Link Hovercards). |
| `lib/dom-links.ts` | Pure DOM scan of one message: standalone vs inline, code exclusion, dedupe, caps. |
| `lib/net/ip.ts`, `lib/net/safe-fetch.ts` | SSRF guard and the only HTTP client. |
| `lib/metadata.ts` | A page's HTML to preview fields, with cheerio: every vocabulary, best kept first; character sets. Pure. |
| `lib/structured-data.ts` | The one thing a page is about, from JSON-LD or microdata. |
| `lib/sign-in.ts` | Pages behind a sign-in: how to tell, and the small card from the site's manifest and the address's words. |
| `lib/providers.ts` | oEmbed providers and the npm registry. |
| `lib/unfurler.ts` | Policy → cache → provider or page → parse; TTLs. |
| `lib/github-ref.ts` | Pure: what a github.com URL points at, strictly validated. |
| `lib/gh.ts` | The only other way out: reads GitHub's API through `gh`, with a budget and pauses. |
| `lib/github-facts.ts` | GitHub previews from facts: batched GraphQL, REST for runs, jobs and comments, how long each stays true. |
| `lib/tweets.ts`, `lib/apple-docs.ts` | Posts on X from oEmbed; Apple's documentation from its data. |
| `lib/words.ts`, `components/rich-cards.tsx` | How facts read, and the inside of GitHub, post and code cards. |
| `lib/image-proxy.ts` | HMAC-signed same-origin image route, image sniffing, inert headers. |
| `lib/cache.ts` | SQLite tables `previews`, `images` and `pictures` (which pages share one) (append-only `MIGRATIONS`). |
| `lib/actions.ts`, `components/pr-actions.tsx` | Merge/Close quick actions: PR URL parsing, the message the agent gets, the two-click button. The server's `prAction` RPC builds the text and calls `bb.sdk.threads.send` (`queue-if-active`). |
| `lib/github-state.ts` | PR state from bb's GitHub plugin over `bb.sdk.plugins.callRpc` (`listItems` first, `getPull` fallback). Optional: every failure is "unknown". |
| `lib/pr-threads.ts` | PR → thread index from `bb--github-pr-status` (`pullRequests` by environment) and `github` (`listLinks`); background rebuild every 5 min. |
| `lib/preview-store.ts` | Per-window client cache with a 4-request concurrency cap. |
| `docs/trace-analysis.md` | Why the defaults are what they are. |

## Rules

- All fetching goes through `safeFetch`, except GitHub's API, which goes through `Gh`. Never call `fetch`, `http.request` or a library that fetches on its own.
- `Gh` only reads, asks `github.com` alone, and runs `gh` without a shell. What goes into a call was validated by `githubRef` (owner, repository, number, id, commit, tag, path) and travels as a GraphQL variable (`-f`, never `-F` for text: that reads files) or an encoded path segment. Nothing from a page or a message is ever part of a query or a command.
- Many agents share the account behind `gh`: ask for GitHub things in batches, keep the answers, and stay inside `Gh`'s budget.
- The long tail gets rules that hold for every site. A rule for one host needs a source of its own, as in `lib/providers.ts`, and a reason in `docs/trace-analysis.md`.
- A sign-in card never says anything the site does not tell everyone or the link does not already say.
- A source that refuses this plugin's User-Agent is not a source. Never pose as a browser.
- New preview fields are optional, and old ones stay filled: the native app in use reads new answers, and a new app old ones. A provider that knows a page gives it a kind other than `page`, `article`, `post` or `video`, for which apps photograph the page.
- The server re-checks every URL with `checkUrl`; the browser's classification is not trusted.
- Images reach the browser only through `ImageProxy.src()`; never return a third-party image URL to the app.
- `MIGRATIONS` in `lib/cache.ts` is append-only.
- Other plugins are optional runtime peers (no manifest dependency exists): check `runningPlugins()`, parse only the fields you read, and treat any error as "not there".
- Quick actions never act on GitHub themselves. The server builds the message from a validated PR URL; the browser sends only `{ threadId, url, action }`.
- The overlay never edits or moves bb's nodes. It only inserts and removes its own `[data-bb-unfurl]` elements, and every scan skips them.
- Tests never touch the network: use `test/fixture-server.ts` (answers by Host header) and its `net` seams.
- Fixtures are anonymized: placeholders such as `example-org`, `*.example-news.dev`, `customer-a.example`. No real customer names, internal hosts, private repos, Slack/Jira IDs or tokens. Raw trace extracts never enter the repo; scratch work goes in `mktemp -d`.

## Verify

```sh
npm test
npm run typecheck
bb plugin build .
bb plugin install . --yes   # path install; then `bb plugin reload unfurl` after server changes
bb plugin publish --check
```

For UI changes, check a real thread at desktop width and at a 390–412 px touch viewport (`hasTouch`, `isMobile`): standalone card, hovercard, compact list, dark mode.

Commits: conventional messages, files added one by one (`git add -A` / `git add .` are blocked).
