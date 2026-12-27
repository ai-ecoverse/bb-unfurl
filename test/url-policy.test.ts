import { describe, expect, it } from "vitest";
import { activeClaims, compileClaims } from "../lib/claims";
import { cacheKey, checkUrl, compilePattern, compilePatterns } from "../lib/url-policy";

const reason = (href: string, options = {}) => {
  const verdict = checkUrl(href, options);
  return verdict.ok ? "ok" : verdict.reason;
};

describe("checkUrl", () => {
  it("accepts ordinary public links", () => {
    for (const href of [
      "https://github.com/example-org/widget/pull/1234",
      "https://github.com/example-org/widget/actions/runs/1234567890",
      "https://www.npmjs.com/package/@example-org/widget",
      "https://developer.mozilla.org/en-US/docs/Web/API/IntersectionObserver",
      "http://blog.example-news.dev/2026/11/widget-2-4",
      "https://news.example-news.dev:8443/post",
    ]) {
      expect(reason(href), href).toBe("ok");
    }
  });

  it.each([
    ["http://localhost:5173/", "private-host"],
    ["http://127.0.0.1:38886/threads/thr_abc", "private-host"],
    ["http://[::1]/", "private-host"],
    ["http://10.1.2.3/admin", "private-host"],
    ["http://169.254.169.254/latest/meta-data/", "private-host"],
    ["http://2130706433/", "private-host"], // 127.0.0.1 as a decimal
    ["http://0x7f.1/", "private-host"],
    ["http://printer.local/", "private-host"],
    ["http://dev.localhost:3000/", "private-host"],
    ["http://vault/", "private-host"],
    ["http://build.internal/", "private-host"],
    ["https://customer-a.example/page", "reserved-host"],
    ["https://ordinary.test/", "reserved-host"],
    ["https://example.com/", "reserved-host"],
    ["https://someone--5173.getbb.app/", "bb-host"],
    ["https://someone.getbb.app/threads/thr_x", "bb-host"],
    ["bb://thread/thr_abc", "scheme"],
    ["file:///Users/someone/notes.md", "scheme"],
    ["vscode://file/Users/someone/x.ts", "scheme"],
    ["mailto:someone@example-org.dev", "scheme"],
    ["javascript:alert(1)", "scheme"],
    ["https://user:pass@github.com/", "credentials"],
    ["https://example-org.slack.com/archives/C0000000/p1700000000000000", "auth-walled"],
    ["https://app.slack.com/client/T000/C000", "auth-walled"],
    ["https://example-org.atlassian.net/browse/PROJ-123", "auth-walled"],
    ["https://example-org.sharepoint.com/sites/x", "auth-walled"],
    ["https://www.amazon.com/dp/B000000000", "auth-walled"],
    ["https://www.npmjs.com/login?next=/login/cli/00000000-0000-0000-0000-000000000000", "sensitive-url"],
    ["https://www.npmjs.com/auth/cli/00000000-0000-0000-0000-000000000000", "sensitive-url"],
    ["https://accounts.example-idp.dev/o/oauth2/auth?client_id=abc&response_type=code", "sensitive-url"],
    ["https://bucket.s3.amazonaws.com/file.pdf?X-Amz-Signature=abc&X-Amz-Credential=x", "sensitive-url"],
    ["https://api.example-service.dev/v1/export?token=secret", "sensitive-url"],
    ["https://team.example-access.dev/cdn-cgi/access/callback", "sensitive-url"],
    ["https://news.example-news.dev:9000/post", "port"],
    ["not a url", "invalid"],
  ])("refuses %s (%s)", (href, expected) => {
    expect(reason(href)).toBe(expected);
  });

  it("keeps auth pages apart from pages about auth", () => {
    expect(reason("https://docs.example-docs.dev/guides/auth")).toBe("ok");
    expect(reason("https://docs.example-docs.dev/auth/overview")).toBe("sensitive-url");
  });

  it("skips the app's own origin", () => {
    expect(reason("https://bb.example-org.dev/threads/thr_1", { appOrigin: "https://bb.example-org.dev" })).toBe("same-origin");
  });

  it("drops the fragment from the URL it fetches", () => {
    const verdict = checkUrl("https://github.com/example-org/widget/blob/main/README.md#install");
    expect(verdict.ok && verdict.url).toBe("https://github.com/example-org/widget/blob/main/README.md");
  });

  it("keeps the fragment that says which lines or comment on GitHub is meant", () => {
    const lines = checkUrl("https://github.com/example-org/widget/blob/main/a.ts#L10-L12");
    expect(lines.ok && [lines.url, lines.key]).toEqual(Array(2).fill("https://github.com/example-org/widget/blob/main/a.ts#L10-L12"));
    const comment = checkUrl("https://github.com/example-org/widget/pull/1#issuecomment-9");
    expect(comment.ok && comment.key).toBe("https://github.com/example-org/widget/pull/1#issuecomment-9");
    const elsewhere = checkUrl("https://docs.example-docs.dev/a#L10");
    expect(elsewhere.ok && elsewhere.url).toBe("https://docs.example-docs.dev/a");
  });

  it("applies skip patterns", () => {
    const skip = compilePatterns("# internal hosts\n*.corp-a.dev\ngithub.com/example-org/secret-*\n/\\/private\\//\n");
    expect(reason("https://wiki.corp-a.dev/page", { skip })).toBe("skip-pattern");
    expect(reason("https://corp-a.dev/page", { skip })).toBe("skip-pattern");
    expect(reason("https://github.com/example-org/secret-repo/pull/1", { skip })).toBe("skip-pattern");
    expect(reason("https://github.com/example-org/widget/pull/1", { skip })).toBe("ok");
    expect(reason("https://blog.example-news.dev/private/draft", { skip })).toBe("skip-pattern");
  });
});

describe("cacheKey", () => {
  it("ignores tracking parameters, fragments, parameter order and a trailing slash", () => {
    expect(cacheKey("https://Blog.Example-News.dev/post/?utm_source=x&b=2&a=1#top")).toBe(
      "https://blog.example-news.dev/post?a=1&b=2",
    );
    expect(cacheKey("https://blog.example-news.dev/post/")).toBe(cacheKey("https://blog.example-news.dev/post"));
    expect(cacheKey("https://blog.example-news.dev/")).toBe("https://blog.example-news.dev/");
  });
});

describe("compilePattern", () => {
  it("ignores blank lines, comments and broken regular expressions", () => {
    expect(compilePattern("")).toBeNull();
    expect(compilePattern("  # note")).toBeNull();
    expect(compilePattern("/([/")).toBeNull();
  });

  it("matches host globs", () => {
    const pattern = compilePattern("docs-*.example-docs.dev")!;
    expect(pattern.test("https://docs-v2.example-docs.dev/x")).toBe(true);
    expect(pattern.test("https://www.example-docs.dev/x")).toBe(false);
  });
});

describe("claims", () => {
  it("claims GitHub PRs, issues and Linear issues only while Link Hovercards runs", () => {
    expect(activeClaims(["github", "usage"])).toEqual([]);
    const patterns = compileClaims(activeClaims(["link-hovercards"]));
    const claimed = (url: string) => patterns.some((pattern) => pattern.test(url));
    expect(claimed("https://github.com/example-org/widget/pull/1234")).toBe(true);
    expect(claimed("https://github.com/example-org/widget/pull/1234/files")).toBe(true);
    expect(claimed("https://github.com/example-org/widget/issues/56")).toBe(true);
    expect(claimed("https://linear.app/example-org/issue/ENG-42/fix-it")).toBe(true);
    expect(claimed("https://github.com/example-org/widget/actions/runs/1")).toBe(false);
    expect(claimed("https://github.com/example-org/widget")).toBe(false);
  });
});
