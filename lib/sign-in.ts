// Pages behind a sign-in: what may be said of one that nobody but its reader
// can see. The page itself stays unread. The site's name and icon come from
// its web manifest, which sites leave public because browsers ask for it
// without cookies, and the rest are words the link already has.
import type { SafeResponse } from "./net/safe-fetch.js";
import { cleanText, type PageMeta } from "./metadata.js";
import { emptyPreview, type StoredPreview } from "./preview.js";

/** Whether an answer is a sign-in page, or a refusal that asks for one, instead of the page. */
export function asksToSignIn(requested: string, response: SafeResponse, page: Pick<PageMeta, "title" | "type" | "asksPassword"> | null): boolean {
  if (response.status === 401) return response.headers["www-authenticate"] !== undefined;
  if (page?.title) {
    if (page.type !== "article" && /^(sign[ -]?in|log[ -]?in|login|sign up)\b/i.test(page.title)) return true;
    if (page.asksPassword && /\b(sign[ -]?in|log[ -]?in|login|anmelden|connexion)\b/i.test(page.title)) return true;
  }
  if (response.redirects.length === 0) return false;
  const from = new URL(requested);
  const to = new URL(response.url);
  const path = to.pathname.toLowerCase();
  const isLogin = /\/(login|signin|sign-in|sso|auth|oauth2?|authorize|session|accounts?)(\/|$)/.test(path) || /^(accounts|login|auth|sso)\./.test(to.hostname);
  return isLogin && (to.hostname !== from.hostname || path !== from.pathname.toLowerCase());
}

/** A page that only checks whether a person is there. */
export function isBotWall(title: string | null): boolean {
  return title !== null && /^(access denied|just a moment|attention required|are you a robot|verify you are human)/i.test(title);
}

export interface Site {
  name: string;
  icon: string | null;
  themeColor: string | null;
}

/** Where a manifest is when nothing says where it is. */
export const MANIFESTS = ["/manifest.webmanifest", "/site.webmanifest", "/manifest.json"];

export function parseManifest(json: unknown, url: string): Site | null {
  if (typeof json !== "object" || json === null) return null;
  const manifest = json as Record<string, unknown>;
  const name = cleanText(manifest.name, 80) ?? cleanText(manifest.short_name, 80);
  if (name === null) return null;
  const icons = (Array.isArray(manifest.icons) ? (manifest.icons as Record<string, unknown>[]) : [])
    .filter((icon) => typeof icon?.src === "string" && !/^(maskable|monochrome)$/.test(String(icon.purpose ?? "any").trim()))
    .map((icon) => ({ src: icon.src as string, size: Number.parseInt(String(icon.sizes ?? ""), 10) || 0 }))
    // The smallest that is sharp at the size of an icon.
    .sort((a, b) => Number(b.size >= 64) - Number(a.size >= 64) || a.size - b.size);
  let icon: string | null = null;
  try {
    const found = icons[0] === undefined ? null : new URL(icons[0].src, url);
    if (found !== null && /^https?:$/.test(found.protocol)) icon = found.toString();
  } catch {
    // Then without one.
  }
  const color = typeof manifest.theme_color === "string" && /^#[0-9a-f]{3,8}$/i.test(manifest.theme_color) ? manifest.theme_color : null;
  return { name, icon, themeColor: color };
}

const WORD = /^(?:\p{Lu}?\p{Ll}+|\p{Lu}{1,6}|\p{Lo}+)$/u;

/** The parts of an address that are words; ids, numbers and keys are not, nor are mail addresses. */
export function wordsOf(url: string): string[] {
  return new URL(url).pathname
    .split("/")
    .map((part) => {
      try {
        return decodeURIComponent(part);
      } catch {
        return "";
      }
    })
    .map((part) => {
      const words = part.replace(/^@/, "").replace(/\.(?:html?|php|aspx?)$/i, "").split(/[-_+. ]+/).filter(Boolean);
      const isWords = words.length > 0 && part.length <= 60 && words.every((word) => word.length <= 24 && WORD.test(word));
      return isWords ? `${part.startsWith("@") ? "@" : ""}${words.join(" ")}` : "";
    })
    .filter(Boolean)
    .slice(-4);
}

export function signInPreview(url: string, site: Site): StoredPreview {
  const words = wordsOf(url).join(" › ");
  return {
    ...emptyPreview(url, words === "" ? site.name : words.charAt(0).toUpperCase() + words.slice(1)),
    siteName: site.name,
    // Not `page`: an app would take a picture of the sign-in form.
    kind: "reference",
    favicon: site.icon ?? new URL("/favicon.ico", url).toString(),
    themeColor: site.themeColor,
    detail: "Sign-in needed",
  };
}
