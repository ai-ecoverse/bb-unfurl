// What a page says of itself in schema.org's words, as JSON-LD or microdata.
//
// A page often describes many things: its breadcrumbs, the company, related
// articles. Only the one it is about counts. A list of ten products is about
// none of them.
import type { CheerioAPI } from "cheerio";

export interface Item {
  title: string | null;
  description: string | null;
  images: string[];
  author: string | null;
  published: string | null;
  site: string | null;
  /** In og:type's words. */
  kind: "article" | "video" | null;
  /** A price, a day, a language: what one wants to know of such a thing first. */
  detail: string | null;
}

type Row = Record<string, unknown>;

const isRow = (value: unknown): value is Row => typeof value === "object" && value !== null && !Array.isArray(value);
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : value === undefined || value === null ? [] : [value]);
const text = (value: unknown): string | null => {
  const first = list(value)[0];
  if (typeof first === "string") return first.trim() || null;
  if (typeof first === "number") return String(first);
  return isRow(first) ? text(first["@value"] ?? first.name) : null;
};
const types = (row: Row): string[] => list(row["@type"]).map((type) => String(type).replace(/^.*[/:#]/, ""));

/** Things a page can be about. */
const THING =
  /(?:Article|Posting|^Report|^Product|^ProductGroup|^SoftwareSourceCode|Application|^VideoGame|Event|^VideoObject|^Movie|^Episode|^TVSeries|^PodcastEpisode|^MusicRecording|^MusicAlbum|^Book|^Recipe|^Course|^Dataset|^HowTo|^JobPosting|^Place|Restaurant|^Hotel|^TouristAttraction|^CreativeWork|^Question|^Review)$/;
const PAGE = /Page$/;

/** Flattens graphs, lists and what a page names as its subject. */
function rowsIn(value: unknown, depth = 0): Row[] {
  if (depth > 4) return [];
  return list(value).flatMap((entry) => {
    if (!isRow(entry)) return [];
    return [entry, ...rowsIn(entry["@graph"], depth + 1), ...rowsIn(entry.mainEntity, depth + 1)];
  });
}

function jsonLd($: CheerioAPI): Row[] {
  return $("script")
    .filter((_, element) => /^\s*application\/ld\+json/i.test(element.attribs.type ?? ""))
    .toArray()
    .flatMap((element) => {
      const source = $(element).text().replace(/^\s*(?:<!--|\/\*<!\[CDATA\[\*\/|<!\[CDATA\[)|(?:-->|\/\*\]\]>\*\/|\]\]>)\s*$/g, "");
      try {
        return rowsIn(JSON.parse(source));
      } catch {
        try {
          // Line breaks inside strings are the usual mistake.
          return rowsIn(JSON.parse(source.replace(/[\u0000-\u001f]+/g, " ")));
        } catch {
          return [];
        }
      }
    });
}

function microdata($: CheerioAPI): Row[] {
  const read = (scope: ReturnType<CheerioAPI>, depth: number): Row => {
    const row: Row = { "@type": (scope.attr("itemtype") ?? "").split(/\s+/)[0] };
    scope.find("[itemprop]").each((_, element) => {
      const property = $(element);
      if (property.parent().closest("[itemscope]")[0] !== scope[0]) return;
      const { content, datetime, src, href } = element.attribs;
      const value = property.is("[itemscope]") && depth < 3 ? read(property, depth + 1) : (content ?? datetime ?? src ?? href ?? property.text());
      for (const name of (element.attribs.itemprop ?? "").split(/\s+/)) row[name] = [...list(row[name]), value];
    });
    return row;
  };
  return $('[itemscope][itemtype*="schema.org"]')
    .not("[itemprop]")
    .toArray()
    .slice(0, 40)
    .map((element) => read($(element), 0));
}

function images(value: unknown): string[] {
  return list(value)
    .map((entry) => (isRow(entry) ? (text(entry.url) ?? text(entry.contentUrl)) : text(entry)))
    .filter((url): url is string => url !== null);
}

function detailOf(row: Row): string | null {
  const offer = list(row.offers).find(isRow);
  const price = offer && text(offer.price ?? offer.lowPrice ?? list(offer.priceSpecification).filter(isRow)[0]?.price);
  const currency = offer && text(offer.priceCurrency ?? list(offer.priceSpecification).filter(isRow)[0]?.priceCurrency);
  if (types(row).some((type) => /^Product/.test(type)) && price && Number(price) > 0 && currency) return `${price} ${currency}`;
  if (types(row).some((type) => /Event$/.test(type))) {
    const day = /^\d{4}-\d\d-\d\d/.exec(text(row.startDate) ?? "")?.[0];
    return [day, text(row.location)].filter(Boolean).join(" · ") || null;
  }
  return types(row).includes("SoftwareSourceCode") ? text(row.programmingLanguage) : null;
}

/** The one thing the page is about; null where it names none, or several. */
export function itemOf($: CheerioAPI): Item | null {
  const rows = [...jsonLd($), ...microdata($)];
  // `{ "@id": "#author" }` stands for what another place says of it.
  const known = new Map(rows.filter((row) => Object.keys(row).length > 2).map((row) => [row["@id"], row]));
  const whole = (value: unknown) => list(value).map((entry) => (isRow(entry) && entry["@id"] !== undefined && Object.keys(entry).length <= 2 ? (known.get(entry["@id"]) ?? entry) : entry));
  const named = (row: Row) => text(row.headline ?? row.name ?? row.title);
  const things = rows.filter((row) => types(row).some((type) => THING.test(type)) && named(row) !== null);
  // Plugins say the same thing twice; two of a kind with different names are a list.
  const first = things[0];
  const isList = first !== undefined && things.some((row) => named(row) !== named(first) && types(row).some((type) => types(first).includes(type)));
  const page = rows.find((row) => types(row).some((type) => PAGE.test(type)));
  const row = isList ? page : (first ?? page);
  const site = rows.find((entry) => types(entry).includes("WebSite"));
  if (row === undefined && site === undefined) return null;
  const about: Row = row ?? {};
  const kinds = types(about);
  return {
    title: named(about),
    description: text(about.description ?? about.abstract),
    images: [about.image, about.primaryImageOfPage, about.thumbnailUrl].flatMap((value) => images(whole(value))),
    author: text(whole(about.author ?? about.creator)),
    published: text(about.datePublished ?? about.uploadDate),
    site: text(site?.name) ?? text(whole(about.isPartOf)),
    kind: kinds.some((type) => /(?:Article|BlogPosting)$/.test(type)) ? "article" : kinds.includes("VideoObject") ? "video" : null,
    detail: detailOf(about),
  };
}
