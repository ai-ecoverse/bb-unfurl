// Message fixtures modelled on the links that show up in real agent threads
// (see docs/trace-analysis.md). Every name, host, repository, channel and ID
// is a placeholder that keeps the URL's shape: `example-org` for GitHub
// owners, `*.example-news.dev` for blogs, `customer-a.example` for hosts that
// must never resolve.

export interface MessageFixture {
  name: string;
  markdown: string;
  /** URLs that get an inline card, in order. */
  standalone: string[];
  /** URLs in running text (hovercard on desktop), de-duplicated, in order. */
  inline: string[];
  /** Touch-screen compact list with the default cap (4), claims from Link Hovercards applied. */
  compact?: string[];
}

export const MESSAGES: MessageFixture[] = [
  {
    name: "a link alone in its paragraph",
    markdown: "The release is out:\n\nhttps://github.com/example-org/widget/releases/tag/v2.4.0\n\nTell me if the notes need anything.",
    standalone: ["https://github.com/example-org/widget/releases/tag/v2.4.0"],
    inline: [],
  },
  {
    name: "a link on its own line after a soft break",
    markdown: "I opened the fix here:\nhttps://github.com/example-org/widget/pull/1234",
    standalone: ["https://github.com/example-org/widget/pull/1234"],
    inline: [],
  },
  {
    name: "links in running text (the common case: 97% of links in the traces)",
    markdown:
      "I rebased [PR #1234](https://github.com/example-org/widget/pull/1234) onto `main`, and the [CI run](https://github.com/example-org/widget/actions/runs/1234567890) is green. The flaky test is tracked in https://github.com/example-org/widget/issues/56.",
    standalone: [],
    inline: [
      "https://github.com/example-org/widget/pull/1234",
      "https://github.com/example-org/widget/actions/runs/1234567890",
      "https://github.com/example-org/widget/issues/56",
    ],
    // PR and issue belong to Link Hovercards.
    compact: ["https://github.com/example-org/widget/actions/runs/1234567890"],
  },
  {
    name: "a Markdown link with custom text, alone",
    markdown: "[Widget 2.4: faster builds and a new CLI](https://blog.example-news.dev/2026/11/widget-2-4)",
    standalone: ["https://blog.example-news.dev/2026/11/widget-2-4"],
    inline: [],
  },
  {
    name: "a bold standalone link and one with trailing punctuation",
    markdown: "**https://blog.example-news.dev/2026/11/widget-2-4**\n\n<https://docs.example-docs.dev/guide/install>.",
    standalone: ["https://blog.example-news.dev/2026/11/widget-2-4", "https://docs.example-docs.dev/guide/install"],
    inline: [],
  },
  {
    name: "several standalone links, capped at three cards",
    markdown: [
      "Reading list:",
      "",
      "https://blog.example-news.dev/a",
      "",
      "https://blog.example-news.dev/b",
      "",
      "https://x.com/example_user/status/2126516146522210459",
      "",
      "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      "",
      "https://www.reddit.com/r/example/comments/1abcde/a_thread_title/",
    ].join("\n"),
    standalone: [
      "https://blog.example-news.dev/a",
      "https://blog.example-news.dev/b",
      "https://x.com/example_user/status/2126516146522210459",
    ],
    inline: ["https://www.youtube.com/watch?v=dQw4w9WgXcQ", "https://www.reddit.com/r/example/comments/1abcde/a_thread_title/"],
  },
  {
    name: "links in lists stay inline",
    markdown: [
      "Open PRs:",
      "",
      "- https://github.com/example-org/widget/pull/1",
      "- https://github.com/example-org/widget/pull/2",
      "- [Install guide](https://docs.example-docs.dev/guide/install)",
      "1. https://www.npmjs.com/package/@example-org/widget",
    ].join("\n"),
    standalone: [],
    inline: [
      "https://github.com/example-org/widget/pull/1",
      "https://github.com/example-org/widget/pull/2",
      "https://docs.example-docs.dev/guide/install",
      "https://www.npmjs.com/package/@example-org/widget",
    ],
    compact: ["https://docs.example-docs.dev/guide/install", "https://www.npmjs.com/package/@example-org/widget"],
  },
  {
    name: "links in code blocks and inline code never unfurl",
    markdown: [
      "Run `curl https://api.example-service.dev/v1/status` first.",
      "",
      "```sh",
      "open https://github.com/example-org/widget/pull/1234",
      "```",
      "",
      "    indented https://blog.example-news.dev/indented",
    ].join("\n"),
    standalone: [],
    inline: [],
  },
  {
    name: "duplicates: one card, one compact entry",
    markdown: [
      "https://blog.example-news.dev/2026/11/widget-2-4",
      "",
      "As the [post](https://blog.example-news.dev/2026/11/widget-2-4?utm_source=chat) says, and [the docs](https://docs.example-docs.dev/guide) say, see [the docs](https://docs.example-docs.dev/guide/) again.",
      "",
      "https://blog.example-news.dev/2026/11/widget-2-4#comments",
    ].join("\n"),
    standalone: ["https://blog.example-news.dev/2026/11/widget-2-4"],
    inline: ["https://docs.example-docs.dev/guide"],
  },
  {
    name: "links that must never unfurl",
    markdown: [
      "Dev server: http://localhost:5173/ and http://127.0.0.1:38886/threads/thr_abc123.",
      "",
      "http://localhost:5173/",
      "",
      "Shared at https://someone--5173.getbb.app/ for review.",
      "",
      "Thread: [@thread:thr_abc123](/threads/thr_abc123), file [notes.md](file:///Users/someone/notes.md), [open](bb://thread/thr_abc123).",
      "",
      "https://example-org.slack.com/archives/C0000000000/p1790000000000000",
      "",
      "https://www.npmjs.com/login?next=/login/cli/00000000-0000-0000-0000-000000000000",
      "",
      "https://customer-a.example/products/widget",
    ].join("\n"),
    standalone: [],
    inline: [],
  },
  {
    name: "non-HTML targets are links like any other",
    markdown: [
      "https://cdn.example-files.dev/reports/q3-report.pdf",
      "",
      "Screenshot: https://cdn.example-files.dev/shots/before.png and the raw data https://api.example-service.dev/v1/data.json",
    ].join("\n"),
    standalone: ["https://cdn.example-files.dev/reports/q3-report.pdf"],
    inline: ["https://cdn.example-files.dev/shots/before.png", "https://api.example-service.dev/v1/data.json"],
  },
  {
    name: "a table keeps its links inline",
    markdown: "| PR | State |\n| --- | --- |\n| https://github.com/example-org/widget/pull/9 | merged |",
    standalone: [],
    inline: ["https://github.com/example-org/widget/pull/9"],
    compact: [],
  },
  {
    name: "a linked image is an image",
    markdown: "[![build](https://img.example-ci.dev/badge.svg)](https://ci.example-ci.dev/example-org/widget)",
    standalone: [],
    inline: [],
  },
  {
    name: "two links on one line are running text",
    markdown: "https://blog.example-news.dev/a https://blog.example-news.dev/b",
    standalone: [],
    inline: ["https://blog.example-news.dev/a", "https://blog.example-news.dev/b"],
  },
];
