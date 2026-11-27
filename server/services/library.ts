import * as db from "../db.ts";
import { mangaRow, upsertManga } from "./manga.ts";
import { emit } from "../events.ts";
import { toManga } from "../models.ts";

/** Library membership + category membership (§4.2, §5). */

export function setInLibrary(mangaId: number, inLibrary: boolean): void {
  const now = Math.floor(Date.now() / 1000);
  db.get().run(
    `UPDATE mangas SET in_library = ?, in_library_at = CASE WHEN ? THEN ? ELSE in_library_at END, version = version + 1 WHERE id = ?`,
    [inLibrary ? 1 : 0, inLibrary ? 1 : 0, now, mangaId],
  );
  if (inLibrary) {
    db.get().run(`INSERT OR IGNORE INTO manga_categories (manga_id, category_id) SELECT ?, id FROM categories WHERE "default" = 1`, [mangaId]);
    const row = mangaRow(mangaId);
    if (row) emit("manga:added", { manga: toManga(row) });
  } else {
    emit("manga:removed", { mangaId });
  }
}

export function inLibrary(mangaId: number): boolean {
  return (db.get().query(`SELECT in_library FROM mangas WHERE id = ?`).get(mangaId) as { in_library: number } | null)?.in_library === 1;
}

export function addToCategory(mangaId: number, categoryId: number): void {
  db.get().run(`INSERT OR IGNORE INTO manga_categories (manga_id, category_id) VALUES (?, ?)`, [mangaId, categoryId]);
  bumpCategory(categoryId);
}

export function removeFromCategory(mangaId: number, categoryId: number): void {
  db.get().run(`DELETE FROM manga_categories WHERE manga_id = ? AND category_id = ?`, [mangaId, categoryId]);
  bumpCategory(categoryId);
}

export function categoriesOfManga(mangaId: number): number[] {
  return (db.get().query(`SELECT category_id FROM manga_categories WHERE manga_id = ?`).all(mangaId) as { category_id: number }[]).map(
    (r) => r.category_id,
  );
}

export function categoryRow(id: number) {
  return db.get().query(`SELECT * FROM categories WHERE id = ?`).get(id) as
    | { id: number; name: string; sort_order: number; include_in_update: number; include_in_download: number; default: number; version: number; uid: number; last_modified_at: number }
    | null;
}

function bumpCategory(id: number): void {
  db.get().run(`UPDATE categories SET version = version + 1, last_modified_at = ? WHERE id = ?`, [Math.floor(Date.now() / 1000), id]);
}

export function ensureDefaultCategory(): void {
  const count = (db.get().query(`SELECT COUNT(*) n FROM categories`).get() as { n: number }).n;
  if (count === 0) {
    db.get().run(
      `INSERT INTO categories (name, sort_order, include_in_update, include_in_download, "default", uid, last_modified_at) VALUES ('Default', 0, -1, -1, 1, ?, ?)`,
      [Math.floor(Math.random() * 2 ** 31), Math.floor(Date.now() / 1000)],
    );
  }
}

export { upsertManga };
