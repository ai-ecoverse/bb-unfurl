// Which links may be unfurled at all. Pure: the browser uses it to decide
// which links to look at (no request for a link that can never unfurl), and
// the server applies it again to every URL it is asked about, because the
// browser's word is not trusted.
import { GITHUB_FRAGMENT } from "./github-ref.js";
import { isIpLiteral, isPublicAddress } from "./net/ip.js";

export type SkipReason =
  | "invalid"
  | "scheme"
  | "credentials"
  | "same-origin"
  | "private-host"
  | "reserved-host"
  | "bb-host"
  | "sensitive-url"
  | "auth-walled"
  | "port"
  | "skip-pattern";

export type PolicyResult =
  | { ok: true; url: string; key: string; host: string }
  | { ok: false; reason: SkipReason };

/** Ports the server will connect to. Anything else is an internal service more often than a page. */
export const ALLOWED_PORTS: ReadonlySet<number> = new Set([80, 443, 8080, 8443]);

/** Hostname suffixes that never name a public site (RFC 2606, RFC 6761, RFC 8375, common LAN names). */
const PRIVATE_SUFFIXES = [
  "localhost",
  "local",
  "internal",
  "intranet",
  "lan",
  "home",
  "corp",
  "home.arpa",
  "localdomain",
];
const RESERVED_SUFFIXES = ["test", "example", "invalid", "onion", "example.com", "example.net", "example.org"];

/**
 * Hosts whose pages sit behind a login for every bot: asking costs a request
 * and always ends in a sign-in page. Suffix match.
 */
export const AUTH_WALLED_HOSTS = [
  "slack.com",
  "slack-edge.com",
  "atlassian.net",
  "jira.com",
  "teams.microsoft.com",
  "teams.live.com",
  "sharepoint.com",
  "onedrive.live.com",
  "outlook.office.com",
  "outlook.office365.com",
  "outlook.live.com",
  "mail.google.com",
  "calendar.google.com",
  "meet.google.com",
  "chat.google.com",
  "console.cloud.google.com",
  "console.aws.amazon.com",
  "portal.azure.com",
  "app.datadoghq.com",
  "zoom.us",
  "app.box.com",
  "figma.com",
  "miro.com",
  // Bot walls rather than logins: always a captcha or an empty shell.
  "amazon.com",
  "amazon.de",
  "amazon.co.uk",
  "amazon.fr",
  "amazon.co.jp",
];

/** Path segments that mark a sign-in or one-time auth link. */
const SENSITIVE_SEGMENTS = new Set([
  "login",
  "logout",
  "signin",
  "sign-in",
  "signout",
  "sign-out",
  "signup",
  "sign-up",
  "oauth",
  "oauth2",
  "authorize",
  "sso",
  "saml",
  "saml2",
  "callback",
  "adminconsent",
  "consent",
  "magic-link",
  "reset-password",
  "verify-email",
]);

/** Query parameters that carry a secret: a link holding one is never sent anywhere. */
const SENSITIVE_PARAMS = new Set([
  "token",
  "access_token",
  "id_token",
  "refresh_token",
  "auth",
  "authorization",
  "client_secret",
  "password",
  "passwd",
  "pwd",
  "secret",
  "sig",
  "signature",
  "x-amz-signature",
  "x-amz-credential",
  "x-amz-security-token",
  "x-goog-signature",
  "x-goog-credential",
  "apikey",
  "api_key",
  "api-key",
  "key",
  "code",
  "otp",
  "session",
  "sessionid",
  "jwt",
]);

/** Tracking parameters dropped from the cache key, so one page caches once. */
const TRACKING_PARAMS = /^(utm_[a-z]+|fbclid|gclid|dclid|msclkid|mc_[a-z]+|igshid|ref_src|ref_url|s_cid|_hsenc|_hsmi)$/i;

function hasSuffix(host: string, suffix: string): boolean {
  return host === suffix || host.endsWith(`.${suffix}`);
}

export interface PolicyOptions {
  /** The bb app's own origin: links back into bb are bb's business. */
  appOrigin?: string | null;
  /** User and plugin skip patterns, already compiled. */
  skip?: readonly CompiledPattern[];
  /** Ports the server may connect to; tests add their fixture server's. */
  allowedPorts?: ReadonlySet<number>;
}

/** Drops the fragment, unless it says which lines or which comment on GitHub is meant. */
function trimFragment(url: URL): void {
  if (!/^(?:www\.)?github\.com$/i.test(url.hostname) || !GITHUB_FRAGMENT.test(url.hash)) url.hash = "";
}

/**
 * Decide whether `href` can unfurl. Returns the URL to ask about (fragment
 * dropped, but see `trimFragment`) and the cache key (tracking parameters
 * dropped, too).
 */
export function checkUrl(href: string, options: PolicyOptions = {}): PolicyResult {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return { ok: false, reason: "invalid" };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return { ok: false, reason: "scheme" };
  if (url.username !== "" || url.password !== "") return { ok: false, reason: "credentials" };
  if (options.appOrigin && url.origin === options.appOrigin) return { ok: false, reason: "same-origin" };
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (host === "") return { ok: false, reason: "invalid" };
  if (isIpLiteral(host)) {
    if (!isPublicAddress(host)) return { ok: false, reason: "private-host" };
  } else {
    if (!host.includes(".")) return { ok: false, reason: "private-host" };
    if (PRIVATE_SUFFIXES.some((suffix) => hasSuffix(host, suffix))) return { ok: false, reason: "private-host" };
    if (RESERVED_SUFFIXES.some((suffix) => hasSuffix(host, suffix))) return { ok: false, reason: "reserved-host" };
    // bb's own hosts: bb connect port shares (<name>--<port>.getbb.app) and
    // remote app URLs sit behind bb's sign-in.
    if (host.endsWith(".getbb.app")) return { ok: false, reason: "bb-host" };
  }
  const port = url.port === "" ? (url.protocol === "https:" ? 443 : 80) : Number(url.port);
  if (!(options.allowedPorts ?? ALLOWED_PORTS).has(port)) return { ok: false, reason: "port" };
  if (AUTH_WALLED_HOSTS.some((suffix) => hasSuffix(host, suffix))) return { ok: false, reason: "auth-walled" };
  if (isSensitive(url)) return { ok: false, reason: "sensitive-url" };
  trimFragment(url);
  const fetchUrl = url.toString();
  if (options.skip?.some((pattern) => pattern.test(fetchUrl))) return { ok: false, reason: "skip-pattern" };
  return { ok: true, url: fetchUrl, key: cacheKey(url), host };
}

function isSensitive(url: URL): boolean {
  const segments = url.pathname.toLowerCase().split("/").filter(Boolean);
  if (segments.some((segment) => SENSITIVE_SEGMENTS.has(segment))) return true;
  // `/auth/…` as the first segment is an auth endpoint (`/auth/cli/<id>`);
  // deeper, as in `/docs/auth`, it is usually a page about auth.
  if (segments[0] === "auth") return true;
  if (url.pathname.toLowerCase().includes("/cdn-cgi/access/")) return true;
  for (const name of url.searchParams.keys()) {
    if (SENSITIVE_PARAMS.has(name.toLowerCase())) return true;
  }
  return false;
}

/** The cache key for a URL: lower-case host, no fragment, no tracking parameters, sorted query. */
export function cacheKey(input: URL | string): string {
  const url = new URL(input.toString());
  trimFragment(url);
  url.hostname = url.hostname.toLowerCase();
  const kept = [...url.searchParams.entries()].filter(([name]) => !TRACKING_PARAMS.test(name));
  kept.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  url.search = new URLSearchParams(kept).toString();
  // `https://a.example/x/` and `https://a.example/x` are one page far more often than two.
  if (url.pathname.length > 1 && url.pathname.endsWith("/")) url.pathname = url.pathname.slice(0, -1);
  return url.toString();
}

// ---------------------------------------------------------------------------
// Skip patterns: one per line, `#` starts a comment.
//
//   *.corp.example.com           a host and its subdomains
//   github.com/*/pull/*          a URL prefix without the scheme, `*` = any run of characters
//   /^https:\/\/x\.com\//i       a regular expression against the whole URL

export interface CompiledPattern {
  source: string;
  test(url: string): boolean;
}

function globToRegExp(glob: string): RegExp {
  const escaped = glob.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
  return new RegExp(`^${escaped}`, "i");
}

export function compilePattern(line: string): CompiledPattern | null {
  const source = line.trim();
  if (source === "" || source.startsWith("#")) return null;
  const regex = /^\/(.+)\/([a-z]*)$/.exec(source);
  if (regex !== null) {
    try {
      const re = new RegExp(regex[1]!, regex[2]!.replace(/[gy]/g, ""));
      return { source, test: (url) => re.test(url) };
    } catch {
      return null;
    }
  }
  const bare = source.replace(/^https?:\/\//i, "");
  if (!bare.includes("/")) {
    // A host: matches it and its subdomains. `*.` in front means the same;
    // a `*` anywhere else is a wildcard over the whole host name.
    const host = bare.toLowerCase().replace(/^\*\./, "");
    const glob = host.includes("*") ? new RegExp(`${globToRegExp(host).source}$`, "i") : null;
    return {
      source,
      test(url) {
        let hostname: string;
        try {
          hostname = new URL(url).hostname.toLowerCase();
        } catch {
          return false;
        }
        return glob !== null ? glob.test(hostname) : hasSuffix(hostname, host);
      },
    };
  }
  const re = globToRegExp(bare);
  return {
    source,
    test(url) {
      return re.test(url.replace(/^https?:\/\//i, ""));
    },
  };
}

export function compilePatterns(text: string | readonly string[]): CompiledPattern[] {
  const lines = typeof text === "string" ? text.split(/\r?\n/) : text;
  return lines.map(compilePattern).filter((pattern): pattern is CompiledPattern => pattern !== null);
}
