import { SManga, SChapter } from "../../sdk/models.ts";
import { parseChapterNumber } from "../../sdk/chapterrecognition.ts";
import * as db from "../db.ts";
import { byId, type SourceEntry } from "../sources.ts";
import type { ChapterRow, MangaRow } from "../models.ts";

/**
 * Manga/chapter persistence + row helpers.
 * Rows store SManga/SChapter fields verbatim (status/update_strategy numeric).
 * chapters.idx = position in the source's own list order (contract display index).
 */

/** One-time startup pass: re-run ChapterRecognition on rows stored as -1. */
export function backfillChapterNumbers(): void {
  const rows = db.get().query(
    `SELECT c.id, c.name, m.title FROM chapters c JOIN mangas m ON m.id = c.manga_id WHERE c.chapter_number = -1`,
  ).all() as { id: number; name: string; title: string }[];
  if (rows.length === 0) return;
  const stmt = db.get().query(`UPDATE chapters SET chapter_number = ? WHERE id = ?`);
  for (const r of rows) {
    const n = parseChapterNumber(r.title, r.name, -1);
    if (n > -1) stmt.run(n, r.id);
  }
}

export function mangaRow(id: number): MangaRow | null {
  return (db.get().query(`SELECT * FROM mangas WHERE id = ?`).get(id) as MangaRow | null) ?? null;
}

export function mangaRowBySourceUrl(sourceId: string, url: string): MangaRow | null {
  return (db.get().query(`SELECT * FROM mangas WHERE source_id = ? AND url = ?`).get(sourceId, url) as MangaRow | null) ?? null;
}

/** Suwayomi upsertManga: browse results always land in DB before serialization. */
export function upsertManga(sourceId: string, m: SManga): MangaRow {
  const now = Math.floor(Date.now() / 1000);
  return db
    .get()
    .query(
      `INSERT INTO mangas (source_id, url, title, artist, author, description, genre, status, thumbnail_url,
          initialized, update_strategy, last_fetched_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (source_id, url) DO UPDATE SET
         title = CASE WHEN excluded.title != '' THEN excluded.title ELSE mangas.title END,
         artist = COALESCE(NULLIF(excluded.artist, ''), mangas.artist),
         author = COALESCE(NULLIF(excluded.author, ''), mangas.author),
         description = COALESCE(NULLIF(excluded.description, ''), mangas.description),
         genre = COALESCE(excluded.genre, mangas.genre),
         status = CASE WHEN excluded.status != 0 THEN excluded.status ELSE mangas.status END,
         thumbnail_url = COALESCE(NULLIF(excluded.thumbnail_url, ''), mangas.thumbnail_url),
         initialized = MAX(mangas.initialized, excluded.initialized),
         update_strategy = excluded.update_strategy,
         last_fetched_at = excluded.last_fetched_at,
         version = mangas.version + 1
       RETURNING *`,
    )
    .get(
      sourceId, m.url, m.title, m.artist, m.author, m.description, m.genre,
      m.status, m.thumbnail_url, m.initialized ? 1 : 0, m.update_strategy, now,
    ) as MangaRow;
}

export function upsertChapters(mangaId: number, list: SChapter[]): void {
  const now = Math.floor(Date.now() / 1000);
  const stmt = db.get().query(
    `INSERT INTO chapters (manga_id, url, name, scanlator, chapter_number, date_upload, fetched_at, page_count, idx, version)
     VALUES (?, ?, ?, ?, ?, ?, ?, -1, ?, 1)
     ON CONFLICT (manga_id, url) DO UPDATE SET
       name = excluded.name,
       scanlator = excluded.scanlator,
       chapter_number = excluded.chapter_number,
       date_upload = excluded.date_upload,
       fetched_at = excluded.fetched_at,
       idx = excluded.idx,
       version = chapters.version + 1`,
  );
  const title = (db.get().query(`SELECT title FROM mangas WHERE id = ?`).get(mangaId) as { title: string } | null)?.title ?? "";
  // idx is 1-based Suwayomi sourceOrder, matching imported rows
  list.forEach((c, i) => {
    // Upstream Chapter.kt:157: server-side recognition when the source left -1.
    c.chapter_number = parseChapterNumber(title, c.name, c.chapter_number);
    stmt.run(mangaId, c.url, c.name, c.scanlator, c.chapter_number, c.date_upload, now, i + 1);
  });
  const urls = list.map((c) => c.url);
  if (urls.length > 0) {
    db.get().run(
      `DELETE FROM chapters WHERE manga_id = ? AND url NOT IN (${urls.map(() => "?").join(",")})`,
      [mangaId, ...urls],
    );
  }
  db.get().run(`UPDATE mangas SET chapters_last_fetched_at = ?, version = version + 1 WHERE id = ?`, [now, mangaId]);
}

/** Persist a freshly resolved page list length (Mari's reader gates on pageCount>0). */
export function setPageCount(chapterId: number, n: number): void {
  db.get().run(`UPDATE chapters SET page_count = ? WHERE id = ?`, [n, chapterId]);
}

export function chapterRows(mangaId: number): ChapterRow[] {
  return db.get().query(`SELECT * FROM chapters WHERE manga_id = ? ORDER BY idx`).all(mangaId) as ChapterRow[];
}

export function chapterByIndex(mangaId: number, index: number): ChapterRow | null {
  return (db.get().query(`SELECT * FROM chapters WHERE manga_id = ? AND idx = ?`).get(mangaId, index) as ChapterRow | null) ?? null;
}

export function chapterCount(mangaId: number): number {
  return (db.get().query(`SELECT COUNT(*) n FROM chapters WHERE manga_id = ?`).get(mangaId) as { n: number }).n;
}

export function sMangaFromRow(row: MangaRow): SManga {
  const m = new SManga();
  m.url = row.url;
  m.title = row.title;
  m.artist = row.artist;
  m.author = row.author;
  m.description = row.description;
  m.genre = row.genre;
  m.status = row.status;
  m.thumbnail_url = row.thumbnail_url;
  m.update_strategy = row.update_strategy;
  m.initialized = row.initialized === 1;
  return m;
}

export function sChapterFromRow(row: ChapterRow): SChapter {
  const c = new SChapter();
  c.url = row.url;
  c.name = row.name;
  c.scanlator = row.scanlator;
  c.chapter_number = row.chapter_number;
  c.date_upload = row.date_upload;
  return c;
}

export function sourceFor(row: MangaRow): SourceEntry | null {
  return byId(row.source_id);
}
