---
name: unfurl
description: "How links in bb chat turn into preview cards (Unfurl plugin), and the `bb unfurl` command to check or preview a URL and manage the preview cache."
---

# Unfurl: link previews in bb chat

Links in rendered messages unfurl on their own. Nothing about how you write
a message changes, and there is no directive to emit.

- A message's only link gets an inline preview card under the message on
  desktop, wherever it sits: image, title, description, site and favicon.
- In a message with several links, a link alone on its line (a bare URL,
  `<url>`, or `[text](url)` as the whole paragraph) gets the card under its
  paragraph. A link inside a sentence stays as it is; on desktop its card
  opens on hover. On touch screens, compact cards for links in running text
  are listed under the message (at most 4 per message by default).
- Links in code blocks and inline code never unfurl. Neither do localhost,
  private-network and `.local` hosts, `bb://` and other app schemes, bb
  thread links, bb connect port shares (`*.getbb.app`), sign-in links and
  URLs that carry tokens, nor hosts that are always behind a login (Slack,
  Jira, SharePoint, …).
- A page that says nothing about itself gets no card: the plain link stays.
- A page behind a sign-in gets a small card with the site's name and "Sign-in
  needed" if the site makes its name public. Unfurl never signs in.
- Links to GitHub get cards with facts through the server's `gh`: state and
  checks of a pull request, how a run went, the lines a file link points to
  (`#L10-L20`), a comment's words (`#issuecomment-…`). Link to exactly the
  lines or the comment you mean.

When you want the user to see a preview of a page, make it the message's
only link, or put its URL on its own line. Put at most three standalone
links in one message; later ones fall back to hover.

## Pull request quick actions

Pull request cards have **Merge** and **Close** buttons. A click does not
touch GitHub; it sends you a user message like:

```
Merge example-org/widget#1234: https://github.com/example-org/widget/pull/1234

(Sent with the **Merge** button on this pull request's link preview. The button only sends this message and changes nothing on GitHub, so merge it yourself.)
```

It is the user asking you to merge (or close) that pull request, the same
as if they had typed it; the user confirmed the click. Nothing happened on
GitHub when they clicked, so do not look for a merge or a failed click there:
merging or closing is your job. Check what you
normally check first (state, CI, review, merge queue) and say so when the PR
is already merged or closed, or cannot be merged yet. (Merged and closed PRs show no buttons, but the state can
be a few minutes old.) The message names the
PR exactly; never act on a different one.

## Commands

```sh
bb unfurl check <url>        # would this URL unfurl? (no request)
bb unfurl preview <url>      # fetch (or read from cache) and print the card's text
bb unfurl preview <url> --json
bb unfurl cache stats
bb unfurl cache clear        # refetch every link the next time it shows
```

`preview` exits 1 with the reason (`http-404`, `no-metadata`, `login-wall`,
`blocked-address`, …) when a URL gets no card.

## Settings

`bb plugin config unfurl` shows them: inline cards, hover cards, touch
cards, the per-message caps, `skipPatterns` (one host, URL prefix or
`/regex/` per line), `respectOtherPlugins` (leave GitHub and Linear hover
to Link Hovercards while it runs), `githubFacts` and `cacheHours`.
