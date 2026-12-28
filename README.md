# bb-unfurl

Link previews for [bb](https://getbb.app) chat. Links in rendered messages
turn into Slack-style cards built from OpenGraph, Twitter Card and oEmbed
metadata. Nothing about how a message is written changes: no directive, no
special syntax, no setup.

- **A link alone on its line** (a bare URL, `<url>`, or `[text](url)` as the
  whole paragraph) gets an inline card under it: image, title, description,
  site name, favicon and domain.
- **A message's only link** gets the same card under the message on
  devices with hover, wherever the link sits; the sentence stays as it is.
  That is the most common case: about 11% of messages in the traces have
  exactly one link.
- **Links inside the text of a message with two or more links** stay as they
  are. On desktop each card opens on hover.
- **On touch screens**, which cannot hover, compact cards for the links in a
  message's running text are listed under the message. Tapping one opens the
  link. Touch is detected with `matchMedia('(hover: none), (pointer: coarse)')`,
  never the user agent.

![A message's only link](docs/screenshots/single-link.png)

![Inline cards](docs/screenshots/inline-cards-light.png)

| Hover on desktop | Compact cards on a phone |
| --- | --- |
| ![Hovercard](docs/screenshots/hovercard.png) | ![Touch cards](docs/screenshots/touch-cards.png) |

## Install

```sh
bb plugin install git:https://github.com/ai-ecoverse/bb-unfurl.git@^0.2.0
```

or find **Unfurl** in the bb plugin store.

or from a checkout: `npm install && bb plugin install .`

## What unfurls and what does not

The defaults come from an analysis of about 50,000 links in real agent
threads ([docs/trace-analysis.md](docs/trace-analysis.md)): 91% of links sit
inside running text, 81% point at GitHub, and standalone links are rare
and mostly pasted by the user.

Never unfurled (the link stays a plain link, and no request is made):

- links in code blocks and inline code, and linked images;
- `localhost`, private and link-local addresses, `.local`/`.internal`/`.lan`
  and other LAN names, single-label hosts, reserved TLDs (`.test`,
  `.example`, `.invalid`, `example.com`);
- `bb://`, `file:`, `vscode:` and every other non-http scheme; links back
  into bb itself (same origin, `@thread:` links) and bb connect port shares
  (`*.getbb.app`);
- sign-in and one-time auth links (`/login`, `/oauth`, npm CLI auth, …) and
  URLs carrying secrets (`?token=`, signed S3/GCS URLs, …);
- hosts that always end at a login or bot wall: Slack, Atlassian, Teams,
  SharePoint, Outlook, Google Mail/Calendar/Meet, Zoom, Figma, Amazon, …;
- anything matching your own skip patterns.

A page that says nothing gets no card. A page with only a `<title>` gets a
card without an image.

A page behind a sign-in gets a small card when its site tells everyone its
name, in its web manifest or on its own sign-in page: the name and icon, the
words of the link's address (no ids, numbers or mail addresses) and "Sign-in
needed". Unfurl never signs in, and never shows the sign-in page.

Per message: at most 3 inline cards (later standalone links fall back to
hover) and 4 compact cards on touch screens. Duplicate links (same URL up to
tracking parameters, fragment and trailing slash) get one card.

"A message's only link" counts distinct links by that same cache key, after
the URL policy and your skip patterns: links in code, linked images and
skipped links do not count, and a link repeated three times is still one
link. Touch screens keep the compact list instead.

### GitHub

Most links in agent chats go to GitHub, and the picture GitHub draws for each
page says less than the page. So these cards show facts:

| Link to | Card |
| --- | --- |
| Pull request, issue | number, title, first words, state, checks, lines added and removed, comments, author, labels |
| Comment, review | what it says and who wrote it, under the title it belongs to |
| Actions run, job | whether it passed, how long it took, workflow and branch, the step that failed |
| File | the lines the link points to, or the first ones |
| Commit | message, checks, lines, author |
| Release, or a file of it | its first words, or the file's size |
| Repository | description, language, stars |

![GitHub cards](docs/screenshots/github-cards.png)

They come from GitHub's API through the `gh` that is signed in on the bb
server, so private repositories have cards, too, for everyone who uses that
bb. Cards that show at the same time share one request. Answers are kept for
minutes while something can still change, and for days once it is merged,
closed or over. The plugin allows itself 240 requests an hour (GitHub allows
the account 5,000) and pauses when little of the account's limit is left.
Without `gh`, over that budget, or with `githubFacts` off, a card shows what
bb's GitHub plugin has synced, or else the page's own metadata.

### Sites that say little to bots

| Site | What Unfurl asks instead |
| --- | --- |
| YouTube, Vimeo, Reddit, Spotify, TikTok | oEmbed, without loading the page |
| X / Twitter | oEmbed: name, handle, words with readable links, a quoted post, the date. A deleted or protected post gets no card |
| Apple's developer documentation | the data its pages are drawn from: summary, declaration, platform |
| npm package pages | the registry's JSON API (the page has a bot challenge) |
| Any page advertising `application/json+oembed` | that endpoint, when the page lacks an image or description |
| PDFs and images | a file card from the response headers (name, type, size) or the image itself |
| JSON and other files | no card |

### Pull request quick actions

Cards for GitHub pull requests have **Merge** and **Close** buttons, in
inline cards, hovercards and the touch-screen list. A button does not touch
GitHub. It sends the thread's agent a message asking it to merge or close
the PR, and saying the button itself changed nothing:

```
Merge example-org/widget#1234: https://github.com/example-org/widget/pull/1234

(Sent with the **Merge** button on this pull request's link preview. The button only sends this message and changes nothing on GitHub, so merge it yourself.)
```

The agent decides what to do, with its own credentials and judgement (it
may check CI first, or say the PR is already merged). The first click arms
the button (**Confirm merge**) and the second sends, so a stray tap on a
phone does nothing. If the agent is busy, the message is queued after its
current turn instead of interrupting it. Buttons appear only on cards inside
a thread's timeline, and the click messages themselves get no card. Turn
them off with the `prActions` setting.

![Pull request actions](docs/screenshots/pr-actions.png)

### With bb's GitHub plugin

bb has no declared plugin dependencies: a plugin finds another at runtime
and calls its RPC. When bb's own **GitHub** plugin (`bb plugin install
github`) is running, Unfurl asks it for each pull request card's state:

- cards show **Open**, **Merged** or **Closed**;
- merged and closed pull requests get no Merge/Close buttons;
- when a bb thread works on the pull request, the card has a pill with that
  thread's title that jumps to it. A Merge or Close click still goes to the
  thread you are looking at; the pill is how you get to the one that owns
  the PR.

The state comes from the GitHub plugin's synced list of pull requests for
your projects' repositories, read locally, so a thread full of PR cards
costs no GitHub requests. A PR it does not sync is looked up once through
its `gh` login (or comes from the card's own facts). Open PRs are re-read after a minute, and right after a quick
action. Where the facts come from GitHub's API, both the card and `prState` also
say whether an open pull request waits in the merge queue (`inMergeQueue`), for
apps that show it.

The owning thread comes from bb's **GitHub PR Status** plugin (the pull
request of each thread's worktree branch) and from the threads the GitHub
plugin started for a PR. Unarchived threads only. That index is rebuilt in
the background at most every five minutes; the first build after bb starts
can take half a minute, and the pills appear when it is done. Without the
GitHub plugin the state comes from the card's facts, and there are no pills. The GitHub plugin's methods are not a published API yet, so
this degrades quietly if they change. Turn it off with `githubState`.

![Pull request state and the owning thread](docs/screenshots/pr-thread-jump.png)

### Coexisting with Link Hovercards

[Link Hovercards](https://github.com/bborn/bb-plugin-link-hovercards) shows
live state for GitHub pull requests, issues and Linear issues on hover.
While it runs, Unfurl leaves hover and the touch list for those links to it,
so a link never gets two hovercards. Standalone links, and a claimed link
that is a message's only link, still get Unfurl's inline card. Turn this off with the `respectOtherPlugins` setting.

## How it works

The frontend is one `experimental_appOverlay`. It watches bb's rendered
Markdown (`[data-message-column] [data-markdown-preview]`) with a
MutationObserver, waits until a message has stopped changing (streaming
replies), reads the links bb rendered, and inserts small
`<div data-bb-unfurl>` slots after standalone paragraphs and at the end of
the message. The cards are React portals into those slots. It never moves or
edits bb's own nodes, and a preview is fetched only once its link scrolls
into view.

The server does all fetching, because of CORS, bb connect and phones:

- **Reading a page** (`lib/metadata.ts`, `lib/structured-data.ts`): cheerio
  parses the HTML, and each field takes the first of these that has an
  answer: OpenGraph, Twitter Card, plain HTML (`<title>`, the description),
  JSON-LD and microdata, Dublin Core, and at last the page's own first
  heading and paragraph. No site needs to be known for that. A page about
  one product or event also says its price or day; a list of ten does not.
- **Pictures that are the site's** and not the page's are left out: drawings
  (SVG), tiny ones, files named `logo`, `default` or, away from the page,
  `og-image`, and any picture that two pages with different titles share.
  The site's first page keeps its picture.
- **SSRF guard** (`lib/net/safe-fetch.ts`): http and https only, ports 80,
  443, 8080 and 8443, no credentials in URLs. Every address DNS returns must
  be public (no loopback, RFC 1918, CGNAT, link-local/metadata, multicast,
  ULA, documentation ranges, or IPv4 inside IPv6), checked inside the lookup
  the socket connects with, so DNS rebinding cannot swap the address.
  Redirects are followed by hand (at most 5), each hop checked again.
  8-second deadline, 1.5 MB HTML cap after decompression (reading stops at
  `</head>` when the head has a title, a description and a picture, and
  otherwise goes on for at most 2.5 seconds), 5 MB image cap. No cookies; the User-Agent is
  `Mozilla/5.0 (compatible; bb-unfurl/0.2; +https://github.com/ai-ecoverse/bb-unfurl) (DoubbleVision Unfurler +https://github.com/trieloff/bb)`.
  A site behind a sign-in can answer it with the tags of a page and nothing
  else. It proves nothing, since anybody can send it: only what may be public
  belongs in such an answer.
- **Images** never hot-link. The card loads them from the plugin's own route
  (`/api/v1/plugins/unfurl/http/img?u=…&s=…`), which only serves URLs the
  server signed (HMAC), fetches them through the same guard, checks the
  bytes really are an image, caches them, and serves them with `nosniff` and
  a sandboxing CSP. Same-origin images work through bb connect and on
  phones: no mixed content, no third-party cookies or referrers, no hotlink
  protection.
- **GitHub's API** (`lib/gh.ts`) is the one thing not asked through that
  guard: `gh` runs without a shell, for `github.com` only, and only reads.
  Owner, repository, number, tag and path are validated and passed as
  variables.
- **Cache:** the plugin's SQLite database keeps previews (24 hours by
  default; GitHub's as long as they stay true; those of pages that say
  `no-store` or a shorter `max-age` that long, but at least 10 minutes; those
  of sign-ins an hour), failures (15 minutes for timeouts and 5xx, 24 hours for 4xx,
  login walls and pages that say nothing), and images (7 days, at most
  128 MiB, least recently shown dropped first). An hourly schedule prunes it.

## Settings

`bb plugin config unfurl` or Settings → Installed plugins → Unfurl:

| Setting | Default | |
| --- | --- | --- |
| `standalone` | on | Inline cards for links on their own line |
| `singleLinkCard` | on | On devices with hover, a card under a message whose only link sits inside a sentence |
| `hover` | on | Hovercards for links in running text (desktop) |
| `touchCards` | on | Compact cards under messages on touch screens |
| `maxStandalone` | 3 | Inline cards per message |
| `maxCompact` | 4 | Compact cards per message |
| `skipPatterns` | empty | One per line: a host (`*.corp.example.com`), a URL prefix without the scheme (`github.com/*/pull/*`), or `/regex/` |
| `prActions` | on | Merge and Close buttons on pull request cards |
| `githubFacts` | on | GitHub cards from facts, through the bb server's `gh` |
| `githubState` | on | Pull request state and owning threads from bb's GitHub plugins, when they run |
| `respectOtherPlugins` | on | Leave GitHub/Linear hover to Link Hovercards while it runs |
| `cacheHours` | 24 | How long a preview is kept |

## CLI

```sh
bb unfurl check <url>          # would this URL unfurl? (no request)
bb unfurl preview <url>        # the card's text, fetched or from the cache
bb unfurl preview <url> --json
bb unfurl cache stats
bb unfurl cache clear
```

## Development

```sh
npm install
npm test              # vitest: policy, DOM scanning, SSRF guard, parsers, GitHub, server
npm run typecheck
bb plugin install .   # once
bb plugin dev         # rebuild and reload on save
```

Server tests run against local HTML fixtures served from 127.0.0.1 (the
fixture server answers by Host header); nothing touches the network. The
message fixtures in `test/fixtures/messages.ts` are modelled on real trace
shapes, with every name, host and ID replaced by a placeholder.

## Known limits

- Pages that render their metadata with JavaScript (some single-page apps,
  private Notion pages) have nothing to read without a browser and get no
  card.
- X does not tell other sites a post's photos or the account's picture
  without a key, so a card says "Photo" and shows a letter. Long posts are
  cut where X cuts them.
- Private GitHub repositories need a `gh` that may read them; without it
  those links stay plain.
- Cards appear once their metadata arrives, so a message can grow a little
  after it first renders. Cached previews render at once.

## More bb plugins from ai-ecoverse

- [bb-preservere](https://github.com/ai-ecoverse/bb-preservere) switches a thread to the next model in your preference chain when a content filter stops it.
- [bb-boat](https://github.com/ai-ecoverse/bb-boat) runs bb threads on boat.dev sandboxes (a machine provider).
- [bb-auggie](https://github.com/ai-ecoverse/bb-auggie) adds Augment Code's Auggie CLI as a coding-agent provider.
- [bb-droid](https://github.com/ai-ecoverse/bb-droid) adds Factory's droid CLI as a coding-agent provider.
- [bb-gh-copilot](https://github.com/ai-ecoverse/bb-gh-copilot) adds GitHub Copilot CLI as a coding-agent provider.

## License

MIT
