import * as db from "../db.ts";
import { chapterCount, chapterRows, mangaRow, sMangaFromRow, sourceFor, upsertChapters } from "./manga.ts";
import { toChapter, toManga, type ChapterRow, type MangaRow } from "../models.ts";
import { emit, setStatus } from "../events.ts";

/** §8 — library update runs + recent-chapter feed. */

export async function updateManga(r: MangaRow): Promise<ChapterRow[]> {
  const entry = sourceFor(r);
  if (!entry) return [];
  const before = new Set(chapterRows(r.id).map((c) => c.url));
  const list = await entry.instance.getChapterList(sMangaFromRow(r));
  upsertChapters(r.id, list);
  return chapterRows(r.id).filter((c) => !before.has(c.url));
}

function libraryRows(categoryId?: number): MangaRow[] {
  if (categoryId !== undefined) {
    return db.get()
      .query(
        `SELECT DISTINCT m.* FROM mangas m
         JOIN sources s ON s.source_id = m.source_id AND s.enabled = 1
         JOIN manga_categories mc ON mc.manga_id = m.id
         WHERE m.in_library = 1 AND m.update_strategy = 0 AND mc.category_id = ? ORDER BY m.id`,
      )
      .all(categoryId) as MangaRow[];
  }
  return db.get()
    .query(
      `SELECT m.* FROM mangas m
       JOIN sources s ON s.source_id = m.source_id AND s.enabled = 1
       WHERE m.in_library = 1 AND m.update_strategy = 0 ORDER BY m.id`,
    )
    .all() as MangaRow[];
}

let running = false;

export async function runAll(categoryId?: number): Promise<void> {
  if (running) return;
  running = true;
  setStatus({ running: true });
  emit("update:started", {});
  let newCount = 0;
  try {
    for (const r of libraryRows(categoryId)) {
      try {
        const freshChapters = await updateManga(r);
        for (const c of freshChapters) {
          newCount++;
          emit("chapter:added", { manga: toManga(r), chapter: toChapter(c, r, chapterCount(r.id)) });
        }
      } catch (err) {
        // per-manga failures don't abort the run (Suwayomi behavior) — but log them
        console.warn(`update: manga ${r.id} (${r.title}) failed: ${String(err)}`);
      }
    }
  } finally {
    setStatus({ running: false });
    emit("update:finished", { newChapters: newCount });
    running = false;
  }
}

export interface MangaChapterPair {
  manga: ReturnType<typeof toManga>;
  chapter: ReturnType<typeof toChapter>;
}

const PAGE_SIZE = 100;

export function recentChapters(pageNum: number): { mangaChapterList: MangaChapterPair[]; hasNextPage: boolean } {
  const offset = Math.max(0, pageNum) * PAGE_SIZE;
  const rows = db.get()
    .query(
      `SELECT c.* FROM chapters c JOIN mangas m ON m.id = c.manga_id
       WHERE m.in_library = 1 ORDER BY c.date_upload DESC, c.id DESC LIMIT ? OFFSET ?`,
    )
    .all(PAGE_SIZE + 1, offset) as ChapterRow[];
  const hasNextPage = rows.length > PAGE_SIZE;
  const pairs: MangaChapterPair[] = [];
  for (const c of rows.slice(0, PAGE_SIZE)) {
    const m = mangaRow(c.manga_id);
    if (!m) continue;
    pairs.push({ manga: toManga(m), chapter: { ...toChapter(c, m, chapterCount(m.id)), index: c.idx } });
  }
  return { mangaChapterList: pairs, hasNextPage };
}
