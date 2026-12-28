Links in bb chat become cards you can read without opening them: the page's
image, title, description, site and favicon, laid out like Slack's unfurls.
It works on every message, written by you or by an agent, with nothing to
type differently.

## What you get

- **Inline cards** under a link that stands on its own line, a bare URL or a
  Markdown link with its own text.
- **A card for a message's only link** on desktop, even when it sits inside a
  sentence, which is the most common case in agent replies.
- **Hovercards** for the links in a message with several: rest the pointer
  on one and its card opens.
- **Compact cards on phones and tablets**, which cannot hover: the links in
  a message's running text are listed under it, and a tap opens the link.
- **Merge and Close buttons on pull request cards.** A click asks the
  thread's agent to merge or close the PR, and the agent does the work. Each button
  asks for a second click to confirm. With bb's GitHub plugin installed,
  the card also shows whether the PR is open, merged or closed, merged or
  closed PRs get no buttons, and a pill jumps to the bb thread working on
  the PR.
- **GitHub cards with facts** instead of a picture: state, checks, lines
  changed and labels of a pull request or issue, whether a run passed, the
  lines a file link points to, a release's first words.
- **Posts on X** as posts: name, handle, the words with readable links, and
  the post they quote.
- Cards for YouTube, Vimeo, Reddit, Spotify and TikTok through oEmbed,
  Apple's documentation, npm packages through the registry, and file cards for PDFs and
  images.

## How it works

Previews are fetched by your bb server, never by the browser, so they work
through bb connect and on an iPhone. Images load from the plugin's own
route, so nothing is hot-linked. Every request goes through an SSRF guard:
public addresses only (checked after DNS and after every redirect), a
timeout, a size cap and a redirect cap. Results, including failures, are
cached in the plugin's database. GitHub alone is asked through `gh`, for
reading only.

Links that should not leave your machine never do: localhost, private
networks, `.local` hosts, `bb://` and file links, bb thread links, bb connect
port shares, sign-in links and URLs that carry tokens. Links in code never
unfurl. A page that says nothing keeps its plain link; one behind a sign-in
shows its site's name and icon at most, and Unfurl never signs in.

## Works with Link Hovercards

While [Link Hovercards](https://github.com/bborn/bb-plugin-link-hovercards)
runs, its GitHub pull request, issue and Linear links keep its hovercard, so
no link gets two.

## Settings and commands

Caps per message, which card types to show, your own never-unfurl patterns
and the cache lifetime are in the plugin's settings. `bb unfurl check <url>`
and `bb unfurl preview <url>` show what a link would get; `bb unfurl cache
clear` refetches everything.

## Requirements

None: no account, no API key, no external service. The bb server needs
outbound internet access to read the pages it previews. GitHub cards show
facts when `gh` is signed in there, and then private repositories, too.
