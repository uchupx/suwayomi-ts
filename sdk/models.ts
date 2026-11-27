import { createHash } from "node:crypto";

/** Mirror of eu.kanade.tachiyomi.source.model.* (SManga.kt, SChapter.kt, Page.kt). */

export const MANGA_STATUS = {
  UNKNOWN: 0,
  ONGOING: 1,
  COMPLETED: 2,
  PAUSED: 3,
  CANCELLED: 4,
  PUBLISHING: 5,
  ON_HIATUS: 6,
} as const;

export const UPDATE_STRATEGY = { ALWAYS_UPDATE: 0, ONLY_FETCH_ONCE: 1 } as const;

/** HttpSource.setUrlWithoutDomain: strip scheme+host, keep path?query#fragment. */
function urlWithoutDomain(url: string): string {
  try {
    const u = new URL(url);
    return u.pathname + u.search + u.hash;
  } catch {
    return url;
  }
}

export class SManga {
  url = "";
  title = "";
  artist: string | null = null;
  author: string | null = null;
  description: string | null = null;
  /** SManga.kt:23 — comma-separated string upstream, not an array. */
  genre: string | null = null;
  status: number = MANGA_STATUS.UNKNOWN;
  thumbnail_url: string | null = null;
  update_strategy: number = UPDATE_STRATEGY.ALWAYS_UPDATE;
  initialized = false;
  /** Suwayomi tachiyomix-1.6 extension scratch field (kotlinx JsonObject). */
  memo: Record<string, unknown> | null = null;

  static create(): SManga {
    return new SManga();
  }

  /** HttpSource.setUrlWithoutDomain: strip scheme+host, keep path?query#fragment. */
  setUrlWithoutDomain(url: string): void {
    this.url = urlWithoutDomain(url);
  }
}

export class SChapter {
  url = "";
  name = "";
  scanlator: string | null = null;
  chapter_number = -1;
  date_upload = 0;
  memo: Record<string, unknown> | null = null;

  static create(): SChapter {
    return new SChapter();
  }

  setUrlWithoutDomain(url: string): void {
    this.url = urlWithoutDomain(url);
  }
}

export class Page {
  constructor(
    public index: number,
    public url: string = "",
    public imageUrl?: string,
  ) {}
}

export class MangasPage {
  constructor(
    public mangas: SManga[],
    public hasNextPage: boolean,
  ) {}
}

export class SMangaUpdate {
  constructor(
    public manga: SManga | null = null,
    public chapters: SChapter[] | null = null,
  ) {}
}

/** Filter hierarchy, Filter.kt — minimal faithful set for ported sources. */
export abstract class Filter<T> {
  abstract readonly kind: string;
  constructor(
    public name: string,
    public values: unknown[] = [],
    public state: T | null = null,
  ) {}
}
export class TextFilter extends Filter<string> {
  readonly kind = "Text";
  constructor(name: string, override state: string | null = "") {
    super(name, [], state);
  }
}
export class SelectFilter extends Filter<number> {
  readonly kind = "Select";
  constructor(
    name: string,
    values: string[],
    displayValues: string[],
    override state: number | null = 0,
  ) {
    super(name, values.map((value, i) => ({ value, displayName: displayValues[i] ?? value })), state);
  }
}
export class CheckBoxFilter extends Filter<boolean> {
  readonly kind = "CheckBox";
  constructor(
    name: string,
    public value: string,
    override state: boolean | null = false,
  ) {
    super(name, [value], state);
  }
}
export class SortFilter extends Filter<{ index: number; ascending: boolean }> {
  readonly kind = "Sort";
  constructor(
    name: string,
    values: string[],
    valuesAsc: string[],
    override state: { index: number; ascending: boolean } | null = { index: 0, ascending: true },
  ) {
    super(
      name,
      [values, valuesAsc],
      state ?? { index: 0, ascending: true },
    );
  }
  get activeSortAsc() {
    return this.state!.ascending;
  }
}
export class TriStateFilter extends Filter<number> {
  readonly kind = "TriState";
  static readonly STATE_IGNORE = 0;
  static readonly STATE_INCLUDE = 1;
  static readonly STATE_EXCLUDE = 2;
  constructor(
    name: string,
    public value: string,
    override state: number | null = 0,
  ) {
    super(name, [value], state);
  }
}
export class GroupFilter extends Filter<Filter<unknown>[]> {
  readonly kind = "Group";
  constructor(name: string, children: Filter<unknown>[]) {
    super(name, children, children);
  }
}
export class HeaderFilter extends Filter<null> {
  readonly kind = "Header";
  constructor(name: string) {
    super(name, [], null);
  }
}
export class SeparatorFilter extends Filter<null> {
  readonly kind = "Separator";
  constructor(public label = "") {
    super("", [], null);
  }
}

export class FilterList {
  filters: Filter<unknown>[];
  constructor(...filters: Filter<unknown>[]) {
    this.filters = filters;
  }
  [Symbol.iterator]() {
    return this.filters[Symbol.iterator]();
  }
}

/**
 * eu.kanade.tachiyomi.source.online.HttpSource.generateId
 *   key = "${name.lowercase()}/$lang/$versionId"
 *   (bytes[0..7] big-endian) and Long.MAX_VALUE
 * Bit-identical so migrated DB rows keep their source ids.
 */
export function generateId(name: string, lang: string, versionId = 1): bigint {
  const digest = createHash("md5").update(`${name.toLowerCase()}/${lang}/${versionId}`, "utf8").digest();
  let id = 0n;
  for (let i = 0; i < 8; i++) id = (id << 8n) | BigInt(digest[i]! & 0xff);
  return id & 0x7fffffffffffffffn;
}
