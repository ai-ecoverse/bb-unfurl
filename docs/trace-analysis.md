# Which links show up in agent chats

This file has three looks at the same person's threads. The first chose which
links get a card and where. The [second](#second-look-what-is-worth-a-card-of-its-own),
in December 2026, chose which pages deserve a source of their own. The
[third](#third-look-the-long-tail) is about all the others.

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

(The second look changed what is said here of GitHub and X.)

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

## Second look: what is worth a card of its own

The bb threads of ten weeks, October 19 to December 27, 2026: 40,313 links in
27,502 messages, 8,913 distinct. A link counts once per message, and links in
code do not count. By now there is a native app beside the web app, which
gives every link of a message a card.

Who wrote the message matters, so the columns are apart: **typed** by the
person, **clicked** (the text of a decision card the person answered),
**assistant**, **agents** (messages from other threads), and **automatic**
(reminders, CI callbacks and the like). Each has the last two weeks first,
then the eight before.

| Links to | Typed | Clicked | Assistant | Agents | Automatic | All | Distinct |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **All** | 68 / 378 | 271 / 0 | 12,288 / 11,459 | 1,096 / 2,176 | 3,519 / 9,058 | 40,313 | 8,913 |
| GitHub pull request | 4 / 28 | 270 / 0 | 9,713 / 7,306 | 309 / 440 | 2,794 / 5,076 | 25,940 | 3,661 |
| GitHub Actions run | 0 / 134 | 0 / 0 | 595 / 1,673 | 117 / 546 | 318 / 2,110 | 5,493 | 1,895 |
| GitHub issue | 1 / 5 | 0 / 0 | 1,108 / 1,017 | 89 / 43 | 146 / 313 | 2,722 | 822 |
| GitHub comment | 0 / 0 | 0 / 0 | 154 / 361 | 50 / 195 | 61 / 479 | 1,300 | 332 |
| GitHub Actions job | 2 / 40 | 0 / 0 | 105 / 150 | 80 / 128 | 70 / 230 | 805 | 418 |
| Own sites and tools | 15 / 48 | 0 / 0 | 69 / 160 | 76 / 397 | 3 / 22 | 790 | 244 |
| Lines of a file on GitHub | 0 / 0 | 0 / 0 | 72 / 40 | 7 / 46 | 49 / 309 | 523 | 322 |
| GitHub release | 1 / 12 | 0 / 0 | 93 / 183 | 41 / 40 | 13 / 27 | 410 | 271 |
| GitHub commit (also of a PR) | 0 / 4 | 0 / 0 | 21 / 140 | 1 / 2 | 10 / 244 | 422 | 246 |
| Private network, bb itself | 1 / 1 | 0 / 0 | 51 / 97 | 12 / 51 | 6 / 42 | 261 | 99 |
| Reserved names in tests | 0 / 2 | 0 / 0 | 0 / 1 | 31 / 128 | 0 / 6 | 168 | 109 |
| Slack | 10 / 55 | 0 / 0 | 14 / 30 | 0 / 0 | 0 / 0 | 109 | 95 |
| File on GitHub, no lines | 0 / 0 | 0 / 0 | 20 / 17 | 5 / 22 | 4 / 20 | 88 | 63 |
| Documentation sites | 5 / 3 | 0 / 0 | 14 / 25 | 3 / 5 | 6 / 26 | 87 | 57 |
| GitHub repository | 4 / 6 | 0 / 0 | 42 / 25 | 4 / 1 | 1 / 2 | 85 | 66 |
| Apple's documentation | 2 / 0 | 0 / 0 | 27 / 9 | 0 / 4 | 6 / 4 | 52 | 41 |
| File of a GitHub release | 0 / 0 | 0 / 0 | 6 / 8 | 26 / 1 | 6 / 1 | 48 | 22 |
| Sign-in pages | 0 / 0 | 0 / 0 | 19 / 2 | 0 / 22 | 0 / 3 | 46 | 16 |
| GitHub comparison | 0 / 0 | 0 / 0 | 0 / 15 | 0 / 13 | 0 / 8 | 36 | 11 |
| Hugging Face | 2 / 0 | 0 / 0 | 20 / 9 | 0 / 0 | 3 / 0 | 34 | 24 |
| npm | 0 / 0 | 0 / 0 | 3 / 24 | 0 / 2 | 3 / 0 | 32 | 17 |
| Post on X | 4 / 1 | 0 / 0 | 0 / 25 | 0 / 0 | 0 / 0 | 30 | 30 |
| Folder or branch on GitHub | 1 / 0 | 0 / 0 | 14 / 5 | 0 / 0 | 3 / 3 | 26 | 18 |
| Rest of GitHub (lists, settings, discussions, gists, people) | 2 / 6 | 1 / 0 | 49 / 20 | 11 / 18 | 13 / 18 | 138 | 40 |
| Everything else | 14 / 33 | 0 / 0 | 79 / 117 | 234 / 72 | 4 / 115 | 668 | 290 |

GitHub is 94% of it. Of the links the person typed in the last two weeks,
four of 68 were posts on X, as many as pull requests or repositories.

### What each got until now

From the plugin's own cache (103 previews) and 42 links tried once:

| Kind | Card until 0.2 |
| --- | --- |
| Everything on GitHub | the picture GitHub draws for every page, with title and the first words; no state, no checks, and for a file its name instead of its lines. The app leaves the picture away for pull requests |
| Private repository | none (404 without a session) |
| Post on X | the title "X" and the words without line breaks, no name. X no longer gives a bot any tags. The app took a photo of the login page |
| Apple's documentation | title and summary, often with one standard picture for all pages |
| Hugging Face, documentation, blogs | good: a picture of their own, title and summary |
| npm | good since the registry is asked |
| Slack, sign-in pages, private network | none, and rightly |

### Where the list was cut

Pull requests, runs, issues, comments, jobs, files, releases, commits and
repositories now come as facts from GitHub (`lib/github-facts.ts`), posts on X
from oEmbed (`lib/tweets.ts`), and Apple's documentation from the data its
pages are drawn from (`lib/apple-docs.ts`).

That is where it stops. GitHub comparisons, folders, discussions, gists,
people and lists are 200 links of 40,313, and their pages' own card serves.
Hugging Face, npm and the documentation sites are fine as they are. Own
tools and Slack are the largest group left, but they are behind a login. The
rest is a long tail in which no site has ten distinct pages a month.

### Sources for posts on X

| Source | What came back in December 2026 |
| --- | --- |
| `publish.x.com/oembed` | 200: name, handle, words, date. 404 for a deleted post. No account's picture, no photos; a post ends in a `pic.twitter.com` stub where it has some. Long posts are cut |
| `cdn.syndication.twimg.com/tweet-result`, behind embedded posts and `react-tweet` | 403 for this plugin's User-Agent, with the token and features the embeds send |
| The page itself | 200 without any tags; the title is "X" |

So it is oEmbed. `t.co` names the target of its links in a redirect, which
turns stubs into readable links and shows which post is quoted.

### Asking GitHub

Fifteen or twenty cards that show at once are one GraphQL request, which
costs one of the 5,000 points an hour. Runs, jobs and comments cost one each.
At the rate of these ten weeks those are some 40 distinct ones a day.

## Third look: the long tail

Among the 9,802 distinct links in the bb threads of late December 2026 are 273
hosts that have no source of their own. Of those, 165 are public sites with a
page to look at; the rest are private tools, sign-ins, APIs, files and typing
mistakes. One page of each was fetched once with the plugin's User-Agent and
kept, and the plugin was run on the kept pages before and after the change.

| Of 165 sites | Before | After |
| --- | ---: | ---: |
| A card | 147 | 148 |
| with words about the page | 117 | 135 |
| with a picture | 89 | 64 |
| whose picture was a logo or a standard one, by the rules below | 25 | 0 |
| with words, and no such picture | 94 | 135 |

What was missing, and what is read now:

- **Words** (18 sites): reference pages, wikis and government sites have no
  description, but a first paragraph that says what the page is.
  Reading stopped at `</head>`; now it stops there only when the head has a
  title, a description and a picture.
- **Pictures that say nothing** (25 sites): logos, icons and one standard
  picture for all pages. Fifteen give themselves away as a drawing or by a
  file name such as `logo` or `default`, ten by one such as `og-image.png`
  away from the page. By eye, nine more of the 64 left are standard ones with
  a name of their own. Those are found when a second page shows the same.
- **Authors and dates** in JSON-LD: 15 to 29 and 25 to 28 sites. A date is no
  longer taken from any `<time>` on the page.
- One site sends `text/html,text/html`, which was no HTML to the plugin.

Large touch icons do not stand in for a picture: at the size of one they say
less than no picture, and the native app has a photo of the page for that
case. A web manifest is only asked for behind a sign-in: eight pages of 165
would have learned their site's name from it, for one more request each.

No card: 12 sites refuse the plugin's User-Agent (401 or 403), three pages
were gone or broken (404, 500), one connection failed, and one page is drawn by script and has
no title without it. Thirteen cards have a title and no words, for source
files, directory listings and pages drawn by script.

## Reproducing

The extraction streamed each JSONL file line by line, kept only
`user`/`assistant` message text (skipping tool calls, tool results and
injected context), and opened `bb.db` read-only
(`file:…/bb.db?mode=ro`, table `thread_search_segments`). The probe used
the same User-Agent as the plugin. None of the scripts or their output are
committed; they ran in a `mktemp -d` directory.
