// Links other bb plugins already draw a card for. Unfurl leaves the hover
// (and the touch-screen card list) to them, so a link never gets two
// hovercards. A standalone link still gets its inline preview: that is not a
// hovercard, and the other plugin's card still opens on hover over the link.
import { compilePatterns, type CompiledPattern } from "./url-policy.js";

export interface KnownClaim {
  /** The other plugin's id, as `bb plugin list` prints it. */
  pluginId: string;
  name: string;
  source: string;
  patterns: string[];
}

export const KNOWN_CLAIMS: readonly KnownClaim[] = [
  {
    pluginId: "link-hovercards",
    name: "Link Hovercards",
    source: "https://github.com/bborn/bb-plugin-link-hovercards",
    // Mirrors its lib/links.ts: GitHub PRs and issues, Linear issues.
    patterns: [
      "/^https?:\\/\\/(?:www\\.)?github\\.com\\/[\\w.-]+\\/[\\w.-]+\\/(?:pull|issues)\\/\\d+(?:[/?#]|$)/i",
      "/^https?:\\/\\/linear\\.app\\/[\\w-]+\\/issue\\/[a-z][a-z0-9_]*-\\d+(?:[/?#]|$)/i",
    ],
  },
];

export interface ActiveClaim {
  pluginId: string;
  name: string;
  patterns: string[];
}

/** The claims of the plugins in `runningPluginIds`. */
export function activeClaims(runningPluginIds: Iterable<string>): ActiveClaim[] {
  const running = new Set(runningPluginIds);
  return KNOWN_CLAIMS.filter((claim) => running.has(claim.pluginId)).map(({ pluginId, name, patterns }) => ({
    pluginId,
    name,
    patterns,
  }));
}

export function compileClaims(claims: readonly ActiveClaim[]): CompiledPattern[] {
  return claims.flatMap((claim) => compilePatterns(claim.patterns));
}
