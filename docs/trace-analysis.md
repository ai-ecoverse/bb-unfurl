# Which links show up in agent chats

Unfurl is tuned to the links that actually appear in one heavy user's agent
threads. This is the analysis behind its defaults. Only aggregate numbers
are here: the raw extracts stayed in a scratch directory and are not part of
this repository, and no host below is a private one.

## Sources

| Source | Messages read | Messages with a link¹ |
| --- | ---: | ---: |
| bb threads (`bb.db`, user and assistant messages) | 159,221 | 28,188 |
| Codex sessions | 2,394 | 1,453 |
| Claude Code sessions | 259,074 | 89 |
| pi sessions | 1,480 | 24 |

¹ After de-duplicating identical message texts across sources: most Claude
Code sessions are bb threads run by the Claude Code provider, so 9,168
messages appeared twice.

Only user and assistant message text counts. Tool calls and tool results do
not: they are not rendered as chat Markdown.

That leaves **49,662 link occurrences** (11,371 distinct URLs), 56% in
assistant messages and 44% in user messages.

## Where a link sits

Each occurrence was classified from the message's Markdown the way the
plugin classifies the rendered DOM:

| Position | Occurrences | Share |
| --- | ---: | ---: |
| Inside running text | 45,021 | 90.7% |
| In a code block or inline code | 4,221 | 8.5% |
| Alone on its line (paragraph) | 260 | 0.5% |
| Alone in a list item | 160 | 0.3% |

Almost every link is inline, usually as a Markdown link with custom text
(36,692 of them; only 36 used the URL itself as the text). Standalone links
are rare and mostly pasted by the user (232 of 420). So:

- **Running-text links carry most of the value.** A plugin that only
  unfurled standalone links would miss 99% of links. On desktop, a
  message's only link gets a card (see below); other inline links get
  hovercards. On touch screens they get the compact list.
- Standalone cards must be capped: a message that pastes a reading list
  should not turn into a wall of cards. The default cap is 3 per message.
- List items stay inline. Lists of 5–20 PR links are common in status
  reports, and a card per item would bury the text.

### Links per message

Counted over the bb threads alone (159,221 user and assistant messages),
the way the plugin counts: each link passed through the URL policy, links in
code left out, and a URL repeated in one message counted once (by cache
key).

| Unfurlable links in the message | Messages |
| --- | ---: |
| 1 | 17,167 |
| 2 | 5,593 |
| 3 | 1,763 |
| 4 | 719 |
| 5–9 | 554 |
| 10 or more | 71 |

One link is by far the most common shape: 66% of messages with a link, and
about 11% of all messages. Those links are almost never standalone, so a
standalone-only rule would show about 420 cards where this shape asks for
17,000. Hence the desktop rule: **on devices with hover, a message with
exactly one unfurlable link gets its inline card under the message**,
wherever the link sits. Of those messages, 74% link a GitHub pull request
and 14% a GitHub Actions run; no URL shape is exempt. Messages with two or
more links keep standalone cards (up to 3) and hover for the rest.

Touch screens keep the compact list, at most 4 cards, which covers 97.6% of
messages with a link completely.

## What the links point at

| Category | Occurrences | Distinct | Standalone | Inline | In code |
| --- | ---: | ---: | ---: | ---: | ---: |
| GitHub pull request | 27,291 | 3,903 | 158 | 27,114 | 19 |
| GitHub Actions run | 7,709 | 2,405 | 12 | 7,693 | 4 |
| Other sites | 6,234 | 1,477 | 84 | 2,965 | 3,185 |
| GitHub issue | 2,632 | 867 | 47 | 2,493 | 92 |
| GitHub blob/tree | 1,032 | 565 | 7 | 1,018 | 7 |
| localhost / private network | 1,016 | 323 | 0 | 638 | 378 |
| bb (connect port shares, app links) | 464 | 184 | 18 | 443 | 3 |
| GitHub commit | 425 | 205 | 0 | 425 | 0 |
| GitHub repository | 393 | 162 | 7 | 355 | 31 |
| GitHub release | 377 | 229 | 0 | 362 | 15 |
| Slack | 201 | 175 | 30 | 167 | 4 |
| npm / CDN | 198 | 83 | 23 | 117 | 58 |
| GitHub PR sub-page (`/files`, `/checks`) | 196 | 81 | 1 | 195 | 0 |
| Cloud consoles and infra | 140 | 78 | 0 | 107 | 33 |
| Documentation sites | 136 | 83 | 5 | 123 | 8 |
| Raw files (`.json`, `.md`, `.txt`, …) | 118 | 50 | 3 | 61 | 54 |
| PDF | 98 | 34 | 0 | 96 | 2 |
| AEM / Adobe hosts | 133 | 57 | 5 | 61 | 67 |
| GitHub Pages | 64 | 26 | 0 | 60 | 4 |
| X / Twitter | 61 | 47 | 5 | 54 | 2 |
| Blogs | 19 | 13 | 3 | 14 | 2 |
| Images | 16 | 11 | 0 | 14 | 2 |
| Reddit, LinkedIn, YouTube, Hacker News, Wikipedia | 23 | 16 | 1 | 19 | 3 |
| Jira, Confluence, Google Docs, SharePoint | 0 | 0 | 0 | 0 | 0 |

GitHub is 81% of all links, and pull requests alone are 55%. "Other sites"
are a long tail; their in-code share is high because agents write test
fixtures with placeholder hosts (`*.test`, `example.com`, single-label
names), which the URL policy refuses as reserved or private.

Slack links are almost always pasted by the user, standalone, and always
behind a login.

## What a server-side fetch gets

A sample of up to 15 distinct URLs per category (60 for "other"), fetched
once with the plugin's User-Agent and no cookies:

| Category | Sampled | 2xx | og:title | og/twitter image | `<title>` only | Not HTML | Failed |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| GitHub PR, issue, release, commit, compare, blob | 90 | 89 | 89 | 89 | 0 | 0 | 1 |
| GitHub Actions run | 15 | 14 | 14 | 14 | 0 | 0 | 1 |
| GitHub repository | 15 | 13 | 13 | 13 | 0 | 0 | 2 |
| X / Twitter status | 15 | 15 | 15 | 15 | 0 | 0 | 0 |
| Blogs | 12 | 12 | 12 | 12 | 0 | 0 | 0 |
| Documentation sites | 15 | 15 | 10 | 7 | 5 | 0 | 0 |
| Other sites | 60 | 41 | 14 | 17 | 26 | 1 | 19 |
| npm | 15 | 8 | 3 | 3 | 0 | 5 | 7 (403 bot wall) |
| YouTube | 5 | 5 | 0² | 0² | 0 | 0 | 0 |
| Reddit | 4 | 4 | 0 | 0 | 4 | 0 | 0 |
| GitHub Pages | 15 | 13 | 0 | 0 | 13 | 0 | 2 |
| PDFs, images, raw files | 40 | 34 | 1 | 1 | 4 | 29 | 6 |

² YouTube's meta tags sit after more than 512 KB of inline script.

Median response times were 0.5–1.3 s for GitHub and 0.1–0.7 s elsewhere.
About 10% of GitHub links in the sample were private (404 without a
session).

## What the plugin does with this

- **GitHub** (81%): OpenGraph is complete and the card images are good.
  Unfurl them. PRs and issues are also what Link Hovercards shows with live
  state, CI and review: while it runs, Unfurl leaves hover and the touch list
  for those links to it (70% of eligible inline links in these traces) and
  only draws its own card for standalone ones and for a message's only
  link. Actions runs, commits,
  releases, blobs and repositories are Unfurl's alone.
- **Private repositories** answer 404 to a server without a session. That
  is cached as "no card" for a day; the link stays plain.
- **localhost, private networks, `.local`, reserved TLDs, single-label
  hosts, `*.getbb.app` port shares, `bb://` and file links**: refused before
  any request (about 1,800 occurrences, 4% of non-code links).
- **Slack, Jira/Confluence, SharePoint, Teams, Zoom, Amazon, …**: never
  fetched (they always end at a login or bot wall).
- **Sign-in and token URLs** (npm CLI login links, OAuth consent pages,
  signed S3 URLs, `?token=`): never fetched (264 occurrences).
- **YouTube, Reddit, Vimeo, Spotify, TikTok**: oEmbed first, the page never.
  **X**: OpenGraph, with oEmbed when the page refuses.
- **npm package pages**: the registry's JSON API, since the page sits behind
  a bot challenge.
- **Pages with only a `<title>`** (documentation, GitHub Pages, much of the
  long tail): a card without an image is still useful, so a title is enough.
- **PDFs and images**: a small file card (name, type, size) or the image
  itself, from the response headers alone. JSON and other files get no card.
- Fetches stop reading at `</head>`, so the typical page costs one round
  trip and a few kilobytes.

## Reproducing

The extraction streamed each JSONL file line by line, kept only
`user`/`assistant` message text (skipping tool calls, tool results and
injected context), and opened `bb.db` read-only
(`file:…/bb.db?mode=ro`, table `thread_search_segments`). The probe used
the same User-Agent as the plugin. None of the scripts or their output are
committed; they ran in a `mktemp -d` directory.
