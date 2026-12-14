import { api, binary, bodyForm, empty200, json, notFoundErr, qp } from "../http.ts";
import { cachedBinary } from "../images.ts";
import { chapterByIndex, chapterCount, chapterRows, mangaRow, sChapterFromRow, sMangaFromRow, setPageCount, sourceFor, upsertChapters, upsertManga } from "../services/manga.ts";
import { cachedPages, fetchImage, fetchPageList, putPages } from "../sources.ts";
import { toCategory, toChapter, toManga } from "../models.ts";
import { mangaThumbnail } from "../images.ts";
import type { Page } from "../../sdk/models.ts";
import * as db from "../db.ts";
import * as library from "../services/library.ts";
import type { ChapterRow, MangaRow } from "../models.ts";
import type { ChapterDataClass } from "../types.ts";

/** §4 — Manga & Chapter module. */

function row(c: { params: Record<string, string> }): MangaRow {
  const r = mangaRow(Number(c.params.mangaId));
  if (!r) throw notFoundErr();
  return r;
}

/**
 * DB copy is served immediately; the source refresh only blocks when the
 * client explicitly asked (onlineFetch). Otherwise it runs in the background —
 * an unreachable site must never wedge a read request.
 */
async function fresh(r: MangaRow, onlineFetch: boolean): Promise<MangaRow> {
  const entry = sourceFor(r);
  if (!entry) return r;
  const refresh = async () => {
    try {
      upsertManga(r.source_id, await entry.instance.getMangaDetails(sMangaFromRow(r)));
      db.get().run(`UPDATE mangas SET initialized = 1 WHERE id = ?`, [r.id]);
    } catch (err) {
      // DB copy stands, but say so — silent stale data reads like a broken UI
      console.warn(`manga ${r.id}: details refresh failed: ${String(err)}`);
    }
  };
  if (onlineFetch || r.initialized === 0) {
    // First details read blocks: browse-sourced rows carry no description or
    // genre, so returning the DB copy as-is leaves Mari's info pane empty
    // until the user manually pulls to refresh.
    await refresh();
    return mangaRow(r.id) ?? r;
  }
  return r;
}

async function ensureChapters(r: MangaRow, onlineFetch: boolean): Promise<ChapterRow[]> {
  const rows = chapterRows(r.id);
  const stale = Math.floor(Date.now() / 1000) - r.chapters_last_fetched_at > 6 * 3600;
  if ((rows.length === 0 || onlineFetch || stale) && sourceFor(r)) {
    const entry = sourceFor(r)!;
    const fetch = async () => {
      upsertChapters(r.id, await entry.instance.getChapterList(sMangaFromRow(r)));
      return chapterRows(r.id);
    };
    if (rows.length === 0 || onlineFetch) {
      try {
        await fetch();
      } catch (err) {
        console.warn(`manga ${r.id}: chapter list fetch failed: ${String(err)}`);
        if (rows.length === 0) throw new Error("chapter list unavailable");
      }
    } else {
      // stale refresh in background, serve DB now — but surface the failure
      void fetch().catch((err) => console.warn(`manga ${r.id}: background chapter refresh failed: ${String(err)}`));
    }
  }
  return chapterRows(r.id);
}

function chapterData(r: MangaRow, rows: ChapterRow[]): ChapterDataClass[] {
  const count = rows.length;
  return rows.map((cr) => ({ ...toChapter(cr, r, count), index: cr.idx ?? 0 }));
}

export function registerMangaRoutes(): void {
  api("GET", "/manga/:mangaId", async (c) => json(toManga(await fresh(row(c), qp(c.url, "onlineFetch") === "true"))));

  api("GET", "/manga/:mangaId/full", async (c) => {
    const r = await fresh(row(c), qp(c.url, "onlineFetch") === "true");
    const chapters = chapterData(r, await ensureChapters(r, qp(c.url, "onlineFetch") === "true"));
    return json(toManga(r, chapters));
  });

  api("GET", "/manga/:mangaId/thumbnail", async (c) => {
    const r = row(c);
    const img = await mangaThumbnail(r);
    db.get().run(`UPDATE mangas SET thumbnail_fetched_at = ? WHERE id = ?`, [Math.floor(Date.now() / 1000), r.id]);
    return binary(img.bytes, img.contentType);
  });

  api("PATCH", "/manga/:mangaId/meta", async (c) => {
    const form = await bodyForm(c.req);
    const key = form.get("key");
    if (!key) throw notFoundErr();
    const value = form.get("value");
    if (value === null || value === "") db.metaDelete("MANGA", c.params.mangaId!, key);
    else db.metaSet("MANGA", c.params.mangaId!, key, value);
    return empty200();
  });

  api("GET", "/manga/:mangaId/library", (c) => {
    library.setInLibrary(Number(c.params.mangaId), true);
    return empty200();
  });
  api("DELETE", "/manga/:mangaId/library", (c) => {
    library.setInLibrary(Number(c.params.mangaId), false);
    return empty200();
  });

  api("GET", "/manga/:mangaId/category", (c) => {
    const ids = library.categoriesOfManga(Number(c.params.mangaId));
    return json(ids.map((id) => library.categoryRow(id)).filter((r) => r !== null).map((r) => toCategory(r!)));
  });
  api("GET", "/manga/:mangaId/category/:categoryId", (c) => {
    library.addToCategory(Number(c.params.mangaId), Number(c.params.categoryId));
    return empty200();
  });
  api("DELETE", "/manga/:mangaId/category/:categoryId", (c) => {
    library.removeFromCategory(Number(c.params.mangaId), Number(c.params.categoryId));
    return empty200();
  });

  api("GET", "/manga/:mangaId/chapters", async (c) => {
    const r = row(c);
    return json(chapterData(r, await ensureChapters(r, qp(c.url, "onlineFetch") === "true")));
  });

  api("GET", "/manga/:mangaId/chapter/:chapterIndex", async (c) => {
    const r = row(c);
    let cr = chapterByIndex(r.id, Number(c.params.chapterIndex));
    if (!cr) throw notFoundErr();
    // Mari builds the reader's page list from pageCount alone (no page-list
    // endpoint), so the singular chapter fetch resolves it from the source —
    // cached in memory and persisted, never blocking reads of known chapters.
    if (cr.page_count <= 0) {
      const entry = sourceFor(r);
      if (entry) {
        try {
          const pages = cachedPages(cr.id) ?? (await fetchPageList(entry, sChapterFromRow(cr)));
          putPages(cr.id, pages);
          setPageCount(cr.id, pages.length);
          cr = { ...cr, page_count: pages.length };
        } catch (err) {
          // serve stored value, but never silently: -1 here means Mari renders
          // an empty reader, indistinguishable client-side from "never fetched"
          console.warn(`chapter ${cr.id} (manga ${r.id}): page list resolve failed: ${String(err)}`);
        }
      }
    }
    return json({ ...toChapter(cr, r, chapterCount(r.id)), index: cr.idx });
  });

  // progress = client-owned: accept the contract shape, change nothing
  api("PATCH", "/manga/:mangaId/chapter/:chapterIndex", () => empty200());
  api("PUT", "/manga/:mangaId/chapter/:chapterIndex", () => empty200());
  api("DELETE", "/manga/:mangaId/chapter/:chapterIndex", () => empty200()); // delete download: nothing exists

  // batch aliases: contract §4.4 spellings AND what Mari's code actually posts
  for (const path of ["/manga/:mangaId/chapter/batch", "/manga/:mangaId/chapters/batch"]) {
    api("POST", path, () => empty200());
  }
  for (const path of ["/chapter/batch", "/manga/chapters/batch", "/manga/chapter/batch"]) {
    api("POST", path, () => empty200());
  }

  api("GET", "/manga/:mangaId/chapter/:chapterIndex/page/:pageIndex", async (c) => {
    const r = row(c);
    const cr = chapterByIndex(r.id, Number(c.params.chapterIndex));
    if (!cr) throw notFoundErr();
    const entry = sourceFor(r);
    if (!entry) throw notFoundErr();
    let pages = cachedPages(cr.id);
    if (!pages) {
      pages = await fetchPageList(entry, sChapterFromRow(cr));
      putPages(cr.id, pages);
      setPageCount(cr.id, pages.length);
    }
    const page = pages[Number(c.params.pageIndex)];
    if (!page) throw notFoundErr();
    const img = await cachedPage(entry, cr.id, page);
    return binary(img.bytes, img.contentType, "max-age=3600");
  });
}

async function cachedPage(entry: Parameters<typeof fetchImage>[0], chapterId: number, page: Page) {
  return cachedBinary(`page:${chapterId}:${page.index}:${page.imageUrl ?? page.url}`, () => fetchImage(entry, page));
}
