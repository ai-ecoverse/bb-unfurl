// Apple's developer documentation. Its pages are drawn by script and share
// one standard picture; the JSON they are drawn from says what a symbol is,
// what it does and how it is declared.
import type { StoredPreview } from "./preview.js";
import { emptyPreview } from "./preview.js";
import { DESCRIPTION_MAX, TITLE_MAX, cleanText } from "./metadata.js";

const PAGE = /^https?:\/\/developer\.apple\.com\/((?:documentation|design\/human-interface-guidelines)\/[^?#]+?)\/?(?:[?#]|$)/i;
/** Pictures that say nothing about a page. */
export const STANDARD_PICTURES = /^https:\/\/(?:developer\.apple\.com\/tutorials\/developer-og(?:-twitter)?\.jpg|www\.apple\.com\/ac\/structured-data\/)/i;

export function appleDocsUrl(url: string): string | null {
  const path = PAGE.exec(url)?.[1];
  if (path === undefined) return null;
  // Chats leave the end of `…/onappear(perform:)` out of the link.
  const whole = path.includes("(") && !path.includes(")") ? `${path.replace(/:$/, "")}:)` : path;
  return `https://developer.apple.com/tutorials/data/${whole.toLowerCase()}.json`;
}

type Row = Record<string, unknown>;
const row = (value: unknown): Row => (typeof value === "object" && value !== null ? (value as Row) : {});
const rows = (value: unknown): Row[] => (Array.isArray(value) ? value.map(row) : []);
const string = (value: unknown): string => (typeof value === "string" ? value : "");

export function parseAppleDocs(url: string, json: unknown): StoredPreview | null {
  const page = row(json);
  const about = row(page.metadata);
  const title = cleanText(about.title, TITLE_MAX);
  if (title === null) return null;
  const names = row(page.references);
  const abstract = rows(page.abstract)
    .map((part) => string(part.text) || string(part.code) || string(row(names[string(part.identifier)]).title))
    .join("");
  const declaration = rows(page.primaryContentSections).find((section) => section.kind === "declarations" || Array.isArray(section.declarations));
  const code = rows(rows(declaration?.declarations)[0]?.tokens)
    .map((token) => string(token.text))
    .join("")
    .trim();
  const module = cleanText(rows(about.modules)[0]?.name, 60);
  const since = rows(about.platforms).find((platform) => platform.name === "iOS") ?? rows(about.platforms)[0];
  return {
    ...emptyPreview(url, title),
    description: cleanText(abstract, DESCRIPTION_MAX),
    siteName: "Apple Developer",
    kind: "reference",
    favicon: "https://developer.apple.com/favicon.ico",
    detail:
      [module === title ? null : module, cleanText(about.roleHeading, 40), since === undefined ? null : cleanText(`${string(since.name)} ${string(since.introducedAt)}`, 30)]
        .filter(Boolean)
        .join(" · ") || null,
    code: code === "" ? null : { path: "declaration.swift", from: null, lines: code.split("\n").slice(0, 8).map((line) => line.slice(0, 160)) },
  };
}
