/**
 * Port of lib-multisrc/galleryadults GalleryAdultsUtils.kt (@ main).
 * Extension functions on Element become plain functions so subclasses can call
 * them without receivers; names and regexes are kept identical to the Kotlin.
 */
import type { Element } from "../../sdk/jsoup.ts";

export const LANGUAGE_MULTI = "";
export const LANGUAGE_ENGLISH = "english";
export const LANGUAGE_JAPANESE = "japanese";
export const LANGUAGE_CHINESE = "chinese";
export const LANGUAGE_KOREAN = "korean";
export const LANGUAGE_SPANISH = "spanish";
export const LANGUAGE_FRENCH = "french";
export const LANGUAGE_GERMAN = "german";
export const LANGUAGE_RUSSIAN = "russian";
export const LANGUAGE_SPEECHLESS = "speechless";
export const LANGUAGE_TRANSLATED = "translated";

// any space except after a comma (we're going to replace spaces only between words)
export const regexSpaceNotAfterComma = /(?<!,)\s+/g;
// extract preceding minus (-) and term
export const regexExcludeTerm = /^(-?)"?(.+)"?/;

const regexDateSuffix = /\d(st|nd|rd|th)/;
const regexDate = /\d\D\D/;
const regexNotNumber = /\D/g;
const regexRelativeDateTime = /\d*[^0-9]*(\d+)/;

/**
 * jsoup imgAttr(): data-cfsrc > data-src > data-lazy-src > srcset > src.
 * Deviation: jsoup hasAttr() is true for an empty attribute, the adapter's attr()
 * returns "" — treated as absent here, which only skips a useless empty URL.
 */
export function imgAttr(el: Element): string {
  for (const name of ["data-cfsrc", "data-src", "data-lazy-src"]) {
    const v = el.attr(`abs:${name}`);
    if (v) return v;
  }
  const srcset = el.attr("abs:srcset");
  if (srcset) return srcset.split(" ")[0] ?? "";
  return el.attr("abs:src");
}

/** Kotlin String.thumbnailToFull(): "1t.webp" -> "1.webp" (replaces all). */
export function thumbnailToFull(url: string): string {
  const ext = url.slice(url.lastIndexOf(".") + 1);
  return url.split(`t.${ext}`).join(`.${ext}`);
}

/** Kotlin String?.toDate(formatter): formatter-less path == parseDate(). */
export function toDate(value: string | null | undefined): number {
  if (!value) return 0;
  const iso = instantTryParse(value);
  if (iso !== 0) return iso;

  const ci = (s: string) => s.toLowerCase();
  const startsWith = (date: string, words: string[]) => words.some((w) => ci(date).startsWith(ci(w)));
  const endsWith = (date: string, words: string[]) => words.some((w) => ci(date).endsWith(ci(w)));

  const midnight = (dayOffset: number) => {
    const d = new Date();
    d.setDate(d.getDate() + dayOffset);
    d.setHours(0, 0, 0, 0);
    return d.getTime();
  };

  if (startsWith(value, ["yesterday", "يوم واحد"])) return midnight(-1);
  if (startsWith(value, ["today", "just now"])) return midnight(0);
  if (startsWith(value, ["يومين"])) return midnight(-2);
  if (endsWith(value, ["ago", "atrás", "önce", "قبل"])) return parseRelativeDate(value);
  if (startsWith(value, ["hace"])) return parseRelativeDate(value);
  return 0;
}

/** Instant.tryParse: accept ISO-8601 only, so loose JS Date.parse can't invent epochs. */
export function instantTryParse(date: string): number {
  if (!/^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/.test(date)) return 0;
  const t = Date.parse(date.replace(" ", "T").replace(/([+-]\d{2})(\d{2})$/, "$1:$2"));
  return Number.isNaN(t) ? 0 : t;
}

/** Parses dates in this form: 21 hours ago OR "2 days ago (Updated 19 hours ago)". */
function parseRelativeDate(date: string): number {
  const number =
    Number(regexRelativeDateTime.exec(date)?.[1] ?? NaN) ||
    Number(date.split(" ")[0]?.replace("one", "1").replace("a", "1") ?? NaN) ||
    0;
  if (!number) return 0;

  const anyWordIn = (words: string[]) => words.some((w) => date.toLowerCase().includes(w.toLowerCase()));
  const ms = Date.now();
  const MIN = 60_000, HOUR = 3_600_000, DAY = 86_400_000;

  if (anyWordIn(["detik", "segundo", "second", "วินาที"])) return ms - number * 1_000;
  if (anyWordIn(["menit", "dakika", "min", "minute", "minuto", "นาที", "دقائق"])) return ms - number * MIN;
  if (anyWordIn(["jam", "saat", "heure", "hora", "hour", "ชั่วโมง", "giờ", "ore", "ساعة", "小时"])) return ms - number * HOUR;
  if (anyWordIn(["hari", "gün", "jour", "día", "dia", "day", "วัน", "ngày", "giorni", "أيام", "天"])) return ms - number * DAY;
  if (anyWordIn(["week", "semana"])) return ms - number * DAY * 7;
  if (anyWordIn(["month", "mes"])) {
    const d = new Date(ms);
    d.setMonth(d.getMonth() - number);
    return d.getTime();
  }
  if (anyWordIn(["year", "año"])) {
    const d = new Date(ms);
    d.setFullYear(d.getFullYear() - number);
    return d.getTime();
  }
  return 0;
}

export function toBinary(value: boolean): string {
  return value ? "1" : "0";
}

// ---- URL building -----------------------------------------------------------

/**
 * okhttp HttpUrl.QUERY_ENCODE_SET (" \"'<>#"): space/quote/angle/hash get percent
 * encoded, '+' , ',' and ':' stay literal — URLSearchParams would turn '+' into
 * %2B and a space into '+', which flips the galleries-adults search grammar.
 */
const QUERY_ENCODE_SET = ' "\'<>#';

export function encodeQuery(value: string): string {
  let out = "";
  for (const ch of value) {
    out += QUERY_ENCODE_SET.includes(ch) ? `%${ch.charCodeAt(0).toString(16).padStart(2, "0")}` : ch;
  }
  return out;
}

export type QueryParam = [name: string, value: string];

/** Append params the way HttpUrl.newBuilder().add*QueryParameter does. */
export function withQuery(url: string, params: QueryParam[]): string {
  if (!params.length) return url;
  const sep = url.includes("?") ? "&" : "?";
  return url + sep + params.map(([k, v]) => `${encodeQuery(k)}=${encodeQuery(v)}`).join("&");
}

/** Kotlin String.addPageUri(page). */
export function addPageUri(url: string, page: number): string {
  const trimmed = url.replace(/^\/+|\/+$/g, "");
  return `${trimmed}${trimmed.includes("?") ? "&" : "/?"}page=${page}`;
}
