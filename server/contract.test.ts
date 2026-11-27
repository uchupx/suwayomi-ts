import { expect, test, beforeAll } from "bun:test";
import { load as loadConfig } from "./config.ts";
import * as db from "./db.ts";
import { applyFilterChanges, serializeFilters, toCategory, toChapter, toManga, toSource } from "./models.ts";
import type { ChapterRow, MangaRow, SourceRow } from "./models.ts";
import MangaPill from "../sources/en/mangapill.ts";

/** Contract §2/§3 shapes — the JSON Mari parses. Deterministic, in-memory. */

const source: SourceRow = {
  source_id: "8448310129093543312",
  pkg: "eu.kanade.tachiyomi.extension.en.mangapill",
  name: "MangaPill",
  lang: "en",
  base_url: "https://mangapill.com",
  nsfw: 1,
  has_cloudflare: 1,
  supports_latest: 1,
  is_configurable: 1,
  enabled: 1,
};

const manga: MangaRow = {
  id: 1,
  source_id: source.source_id,
  url: "/manga/one-piece",
  title: "One Piece",
  artist: "Oda",
  author: "Oda",
  description: "Pirate king",
  genre: "Action, Adventure,,",
  status: 1,
  thumbnail_url: "https://x/t.jpg",
  initialized: 1,
  in_library: 1,
  in_library_at: 1726700000,
  last_fetched_at: 1726700000,
  chapters_last_fetched_at: 1726700000,
  update_strategy: 0,
  thumbnail_fetched_at: 1726700000,
  version: 3,
};

const chapter: ChapterRow = {
  id: 101,
  manga_id: 1,
  url: "/chapter/1",
  name: "Chapter 1",
  scanlator: null,
  chapter_number: 1,
  date_upload: 870000000000,
  fetched_at: 1726700000,
  idx: 0,
  page_count: 52,
  version: 1,
};

beforeAll(() => {
  loadConfig();
  const handle = db.open(":memory:");
  handle.run(
    `INSERT INTO sources VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [source.source_id, source.pkg, source.name, source.lang, source.base_url, 1, 1, 1, 1, 1],
  );
  handle.run(
    `INSERT INTO mangas (id, source_id, url, title, artist, author, description, genre, status, thumbnail_url,
      initialized, in_library, in_library_at, last_fetched_at, chapters_last_fetched_at, update_strategy, thumbnail_fetched_at, version)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [manga.id, manga.source_id, manga.url, manga.title, manga.artist, manga.author, manga.description,
      manga.genre, manga.status, manga.thumbnail_url, 1, 1, 1726700000, 1726700000, 1726700000, 0, 1726700000, 3],
  );
  handle.run(
    `INSERT INTO chapters (id, manga_id, url, name, scanlator, chapter_number, date_upload, fetched_at, page_count, idx, version)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [chapter.id, chapter.manga_id, chapter.url, chapter.name, null, 1, 870000000000, 1726700000, 52, 0, 1],
  );
});

test("SourceDataClass matches §2", () => {
  const s = toSource(source);
  expect(s).toEqual({
    id: "8448310129093543312",
    name: "MangaPill",
    lang: "en",
    iconUrl: "/api/v1/extension/icon/eu.kanade.tachiyomi.extension.en.mangapill",
    supportsLatest: true,
    isConfigurable: true,
    isNsfw: true,
    displayName: "MangaPill (EN)",
    baseUrl: "https://mangapill.com",
  });
});

test("MangaDataClass matches §2 incl. dead progress fields", () => {
  const m = toManga(manga);
  expect(m.sourceId).toBe(source.source_id);
  expect(m.thumbnailUrl).toBe("/api/v1/manga/1/thumbnail");
  expect(m.realUrl).toBe("https://mangapill.com/manga/one-piece");
  expect(m.genre).toEqual(["Action", "Adventure"]);
  expect(m.status).toBe("ONGOING");
  expect(m.updateStrategy).toBe("ALWAYS_UPDATE");
  expect(m.chapterCount).toBe(1);
  // progress = client-owned (plan): constants only, never stored
  expect(m.unreadCount).toBe(0);
  expect(m.downloadCount).toBe(0);
  expect(m.lastReadAt).toBeNull();
  expect(m.lastChapterRead).toBeNull();
  expect(m.inLibrary).toBe(true);
  expect(m.source.id).toBe(source.source_id);
  const required = ["id", "sourceId", "url", "title", "thumbnailUrl", "thumbnailUrlLastFetched", "initialized",
    "artist", "author", "description", "genre", "status", "inLibrary", "inLibraryAt", "source", "realUrl",
    "lastFetchedAt", "chaptersLastFetchedAt", "updateStrategy", "freshData", "unreadCount", "downloadCount",
    "chapterCount", "lastReadAt", "lastChapterRead", "age", "chaptersAge", "trackers", "lastModifiedAt", "version", "meta"];
  for (const k of required) expect(k in m).toBe(true);
});

test("ChapterDataClass matches §2 incl. dead progress fields", () => {
  const c = toChapter(chapter, manga, 1);
  expect(c.mangaId).toBe(1);
  expect(c.read).toBe(false);
  expect(c.bookmarked).toBe(false);
  expect(c.lastPageRead).toBeNull();
  expect(c.lastReadAt).toBeNull();
  expect(c.downloaded).toBe(false);
  expect(c.pageCount).toBe(52);
  expect(c.chapterCount).toBe(1);
  expect(c.realUrl).toBe("https://mangapill.com/chapter/1");
  // date_upload stored as epoch-ms (Mihon SChapter convention), passed through
  expect(c.uploadDate).toBe(870000000000);
  expect(c.meta).toEqual({});
});

test("CategoryDataClass matches §2", () => {
  const handle = db.get();
  handle.run(`INSERT INTO categories (id, name, sort_order, include_in_update, include_in_download, "default", version, uid, last_modified_at) VALUES (1, 'Default', 0, 1, 1, 1, 1, 123, 1726700000)`);
  const row = handle.query(`SELECT * FROM categories WHERE id = 1`).get() as Record<string, never>;
  const cat = toCategory(row as unknown as Parameters<typeof toCategory>[0]);
  expect(cat).toMatchObject({ id: 1, order: 0, name: "Default", default: true, includeInUpdate: 1, includeInDownload: 1, size: 0, meta: {} });
});

test("filter serialization matches §3.1 on a real ported source", () => {
  const src = new MangaPill();
  const list = src.getFilterList();
  const out = serializeFilters(list) as { type: string; filter: Record<string, unknown> }[];
  for (const f of out) {
    expect(["Header", "Text", "Select", "CheckBox", "TriState", "Sort", "Group", "Separator"].includes(f.type)).toBe(true);
    expect(typeof f.filter.name).toBe("string");
    if (f.type === "Select") expect(Array.isArray(f.filter.values)).toBe(true);
    if (f.type === "Group") {
      expect(Array.isArray(f.filter.state)).toBe(true);
      for (const child of f.filter.state as { type: string }[]) expect(typeof child.type).toBe("string");
    }
  }
});

test("FilterChange application (§3.2)", () => {
  const src = new MangaPill();
  const list = src.getFilterList();
  const selIdx = list.filters.findIndex((f) => f.kind === "Select");
  expect(selIdx).toBeGreaterThanOrEqual(0);
  applyFilterChanges(list, [{ position: selIdx, state: "2" }]);
  expect(list.filters[selIdx]?.state).toBe(2);
  const groupIdx = list.filters.findIndex((f) => f.kind === "Group");
  if (groupIdx >= 0) {
    const group = list.filters[groupIdx]!;
    const children = group.state as { kind: string; state: number }[];
    applyFilterChanges(list, [{ position: groupIdx, state: JSON.stringify({ position: 0, state: "1" }) }]);
    expect(children[0]?.state).toBe(1);
  }
});
