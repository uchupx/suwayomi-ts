import { MANGA_STATUS, UPDATE_STRATEGY, FilterList } from "../sdk/models.ts";
import type { Filter } from "../sdk/models.ts";
import * as db from "./db.ts";
import type {
  CategoryDataClass,
  ChapterDataClass,
  ExtensionDataClass,
  MangaDataClass,
  SourceDataClass,
} from "./types.ts";

/**
 * Every wire JSON shape is assembled here so contract §2 can be audited in
 * one file. Progress fields are dead constants (plan: client-owned).
 */

const STATUS_NAMES: Record<number, string> = Object.fromEntries(
  Object.entries(MANGA_STATUS).map(([k, v]) => [v, k]),
) as Record<number, string>;

const STRATEGY_NAMES: Record<number, string> = {
  [UPDATE_STRATEGY.ALWAYS_UPDATE]: "ALWAYS_UPDATE",
  [UPDATE_STRATEGY.ONLY_FETCH_ONCE]: "ONLY_FETCH_ONCE",
};

export interface SourceRow {
  source_id: string;
  pkg: string;
  name: string;
  lang: string;
  base_url: string;
  nsfw: number;
  has_cloudflare: number;
  supports_latest: number;
  is_configurable: number;
  enabled: number;
}

export interface MangaRow {
  id: number;
  source_id: string;
  url: string;
  title: string;
  artist: string | null;
  author: string | null;
  description: string | null;
  genre: string | null;
  status: number;
  thumbnail_url: string | null;
  initialized: number;
  in_library: number;
  in_library_at: number;
  last_fetched_at: number;
  chapters_last_fetched_at: number;
  update_strategy: number;
  thumbnail_fetched_at: number;
  version: number;
}

export interface ChapterRow {
  id: number;
  manga_id: number;
  url: string;
  name: string;
  scanlator: string | null;
  chapter_number: number;
  date_upload: number;
  fetched_at: number;
  idx: number;
  page_count: number;
  version: number;
}

export function sourceRow(sourceId: string | bigint): SourceRow | null {
  return (db.get().query(`SELECT * FROM sources WHERE source_id = ?`).get(String(sourceId)) as SourceRow | null) ?? null;
}

export function toSource(row: SourceRow): SourceDataClass {
  return {
    id: row.source_id,
    name: row.name,
    lang: row.lang,
    iconUrl: `/api/v1/extension/icon/${row.pkg}`,
    supportsLatest: row.supports_latest === 1,
    isConfigurable: row.is_configurable === 1,
    isNsfw: row.nsfw === 1,
    displayName: row.lang === "all" ? `${row.name} (ALL)` : `${row.name} (${row.lang.toUpperCase()})`,
    baseUrl: row.base_url,
  };
}

export function toManga(row: MangaRow, chapters?: ChapterDataClass[]): MangaDataClass {
  const src = sourceRow(row.source_id);
  const now = Math.floor(Date.now() / 1000);
  const genre = row.genre
    ? row.genre.split(",").map((g) => g.trim()).filter((g) => g !== "")
    : [];
  const chapterCount = chapters ? chapters.length : countChapters(row.id);
  return {
    id: row.id,
    sourceId: row.source_id,
    url: row.url,
    title: row.title,
    thumbnailUrl: `/api/v1/manga/${row.id}/thumbnail`,
    thumbnailUrlLastFetched: row.thumbnail_fetched_at === 0 ? null : row.thumbnail_fetched_at,
    initialized: row.initialized === 1,
    artist: row.artist,
    author: row.author,
    description: row.description,
    genre,
    status: STATUS_NAMES[row.status] ?? "UNKNOWN",
    inLibrary: row.in_library === 1,
    inLibraryAt: row.in_library_at,
    source: src ? toSource(src) : emptySource(row.source_id),
    realUrl: (src?.base_url ?? "") + row.url,
    lastFetchedAt: row.last_fetched_at,
    chaptersLastFetchedAt: row.chapters_last_fetched_at,
    updateStrategy: STRATEGY_NAMES[row.update_strategy] ?? "ALWAYS_UPDATE",
    freshData: false,
    unreadCount: 0,
    downloadCount: 0,
    chapterCount,
    lastReadAt: null,
    lastChapterRead: null,
    age: now - row.last_fetched_at,
    chaptersAge: now - row.chapters_last_fetched_at,
    trackers: [],
    lastModifiedAt: row.last_fetched_at,
    version: row.version,
    meta: db.metaGet("MANGA", String(row.id)),
    ...(chapters ? { chapters } : {}),
  };
}

export function toChapter(row: ChapterRow, manga: MangaRow, chapterCount: number): ChapterDataClass {
  const src = sourceRow(manga.source_id);
  return {
    id: row.id,
    url: row.url,
    name: row.name,
    uploadDate: row.date_upload,
    chapterNumber: row.chapter_number,
    scanlator: row.scanlator,
    mangaId: row.manga_id,
    read: false,
    bookmarked: false,
    lastPageRead: null,
    lastReadAt: null,
    index: 0, // filled by caller (display order)
    fetchedAt: row.fetched_at,
    // Suwayomi Chapter.getRealUrl(): baseUrl + chapter.url (chapter url is site-absolute path)
    realUrl: (src?.base_url ?? "") + row.url,
    downloaded: false,
    pageCount: row.page_count,
    lastModifiedAt: row.date_upload,
    version: row.version,
    chapterCount,
    meta: db.metaGet("CHAPTER", String(row.id)),
  };
}

export function toCategory(row: {
  id: number; name: string; sort_order: number; include_in_update: number;
  include_in_download: number; default: number; version: number; uid: number; last_modified_at: number;
}): CategoryDataClass {
  return {
    id: row.id,
    order: row.sort_order,
    name: row.name,
    default: row.default === 1,
    includeInUpdate: row.include_in_update,
    includeInDownload: row.include_in_download,
    version: row.version,
    uid: row.uid,
    lastModifiedAt: row.last_modified_at,
    size: (db.get().query(`SELECT COUNT(*) n FROM manga_categories WHERE category_id = ?`).get(row.id) as { n: number }).n,
    meta: db.metaGet("CATEGORY", String(row.id)),
  };
}

export function toExtension(c: {
  pkg: string; name: string; lang: string; nsfw: boolean;
  versionName?: string; versionCode?: number; apkName?: string; repo?: string; obsolete?: boolean;
  sourceCount?: number;
}): ExtensionDataClass {
  return {
    repo: c.repo ?? "",
    apkName: c.apkName ?? "",
    iconUrl: `/api/v1/extension/icon/${c.pkg}`,
    name: c.name,
    pkgName: c.pkg,
    versionName: c.versionName ?? "0",
    versionCode: c.versionCode ?? 0,
    lang: c.lang,
    isNsfw: c.nsfw,
    installed: true,
    hasUpdate: false,
    obsolete: c.obsolete ?? false,
  };
}

function emptySource(id: string): SourceDataClass {
  return { id, name: "Unknown", lang: "", iconUrl: "", supportsLatest: false, isConfigurable: false, isNsfw: false, displayName: id, baseUrl: "" };
}

function countChapters(mangaId: number): number {
  return (db.get().query(`SELECT COUNT(*) n FROM chapters WHERE manga_id = ?`).get(mangaId) as { n: number }).n;
}

// ---- Filters (§3.1 serialization, §3.2/§3.4 state changes)

export interface FilterChange {
  position: number;
  state: unknown;
}

export function serializeFilters(list: FilterList): unknown[] {
  return list.filters.map((f) => ({ type: f.kind, filter: serializeFilter(f, false) }));
}

function serializeFilter(f: Filter<unknown>, inline: boolean): Record<string, unknown> {
  const base: Record<string, unknown> = { name: f.name };
  switch (f.kind) {
    case "Group": {
      const children = (f.state as Filter<unknown>[] | null) ?? (f.values as Filter<unknown>[]);
      base.state = children.map((c) => serializeFilter(c, true));
      break;
    }
    case "Select": {
      base.values = (f.values as { displayName: string }[]).map((v) => v.displayName);
      base.state = f.state ?? 0;
      break;
    }
    case "Sort":
      base.values = f.values;
      base.state = f.state ?? { index: 0, ascending: true };
      break;
    case "CheckBox":
    case "TriState":
      base.value = (f.values[0] as string | undefined) ?? "";
      base.state = f.state ?? 0;
      break;
    case "Text":
      base.state = f.state ?? "";
      break;
    default:
      break;
  }
  if (inline) base.type = f.kind;
  return base;
}

/** Apply FilterChange[] (Suwayomi legacy: state may be a JSON string). Mutates list. */
export function applyFilterChanges(list: FilterList, changes: FilterChange[]): void {
  for (const ch of changes) applyOne(list.filters[ch.position] ?? null, ch.state, ch.position, list.filters);
}

function applyOne(f: Filter<unknown> | null, state: unknown, position: number, siblings: Filter<unknown>[]): void {
  void position; void siblings;
  if (!f) return;
  const raw = typeof state === "string" && state.startsWith("{") ? safeJson(state) : state;
  switch (f.kind) {
    case "Text":
      f.state = String(raw ?? "");
      break;
    case "Select":
      f.state = Number(typeof raw === "object" && raw !== null ? (raw as { state?: unknown }).state ?? 0 : raw);
      break;
    case "CheckBox":
      f.state = raw === true || raw === "true" || raw === 1 || raw === "1";
      break;
    case "TriState":
      f.state = Number(raw ?? 0);
      break;
    case "Sort": {
      const o = (typeof raw === "string" ? safeJson(raw) : raw) as { index?: number; ascending?: boolean } | null;
      f.state = { index: o?.index ?? 0, ascending: o?.ascending ?? true };
      break;
    }
    case "Group": {
      const o = (typeof raw === "string" ? safeJson(raw) : raw) as { position?: number; state?: unknown } | null;
      if (o && typeof o.position === "number") {
        const children = f.state as Filter<unknown>[] | null;
        applyOne(children?.[o.position] ?? null, o.state, o.position, children ?? []);
      }
      break;
    }
    default:
      break;
  }
}

function safeJson(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}
