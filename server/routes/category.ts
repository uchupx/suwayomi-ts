import { api, badRequest, bodyForm, empty200, json, notFoundErr } from "../http.ts";
import * as db from "../db.ts";
import { toCategory, toManga } from "../models.ts";
import { mangaRow } from "../services/manga.ts";

/** §5 — Category module. */

interface CategoryRow {
  id: number; name: string; sort_order: number; include_in_update: number;
  include_in_download: number; default: number; version: number; uid: number; last_modified_at: number;
}

function now(): number {
  return Math.floor(Date.now() / 1000);
}

export function registerCategoryRoutes(): void {
  api("GET", "/category", () => {
    const rows = db.get().query(`SELECT * FROM categories ORDER BY sort_order`).all() as CategoryRow[];
    return json(rows.map(toCategory));
  });

  api("POST", "/category", async (c) => {
    const name = (await bodyForm(c.req)).get("name")?.trim();
    if (!name) throw badRequest("Category name cannot be empty");
    const dup = db.get().query(`SELECT id FROM categories WHERE name = ?`).get(name);
    if (dup) throw badRequest("Category already exists");
    const order = ((db.get().query(`SELECT COALESCE(MAX(sort_order), -1) m FROM categories`).get() as { m: number }).m) + 1;
    db.get().run(
      `INSERT INTO categories (name, sort_order, include_in_update, include_in_download, "default", uid, last_modified_at) VALUES (?, ?, -1, -1, 0, ?, ?)`,
      [name, order, Math.floor(Math.random() * 2 ** 31), now()],
    );
    const row = db.get().query(`SELECT * FROM categories WHERE name = ?`).get(name) as CategoryRow;
    return json(toCategory(row));
  });

  api("PATCH", "/category/reorder", async (c) => {
    const form = await bodyForm(c.req);
    const from = Number(form.get("from"));
    const to = Number(form.get("to"));
    const rows = db.get().query(`SELECT id FROM categories ORDER BY sort_order`).all() as { id: number }[];
    if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < 0 || from >= rows.length || to >= rows.length) {
      throw badRequest();
    }
    const ids = rows.map((r) => r.id);
    const [moved] = ids.splice(from, 1);
    ids.splice(to, 0, moved!);
    ids.forEach((id, i) => db.get().run(`UPDATE categories SET sort_order = ?, version = version + 1 WHERE id = ?`, [i, id]));
    return empty200();
  });

  api("GET", "/category/:categoryId", (c) => {
    const id = Number(c.params.categoryId);
    if (!db.get().query(`SELECT id FROM categories WHERE id = ?`).get(id)) throw notFoundErr();
    const mangas = db.get().query(`SELECT manga_id FROM manga_categories WHERE category_id = ?`).all(id) as { manga_id: number }[];
    const out = mangas.map((m) => mangaRow(m.manga_id)).filter((r) => r !== null).map((r) => toManga(r!));
    return json(out);
  });

  api("PATCH", "/category/:categoryId", async (c) => {
    const id = Number(c.params.categoryId);
    if (!db.get().query(`SELECT id FROM categories WHERE id = ?`).get(id)) throw notFoundErr();
    const form = await bodyForm(c.req);
    const sets: string[] = [];
    const vals: (string | number)[] = [];
    const name = form.get("name");
    if (name) {
      sets.push("name = ?");
      vals.push(name);
    }
    const def = form.get("default");
    if (def !== null) {
      sets.push('"default" = ?');
      vals.push(def === "true" ? 1 : 0);
    }
    for (const key of ["includeInUpdate", "includeInDownload"] as const) {
      const v = form.get(key);
      if (v !== null) {
        sets.push(`${key === "includeInUpdate" ? "include_in_update" : "include_in_download"} = ?`);
        vals.push(Number(v));
      }
    }
    if (sets.length > 0) {
      db.get().run(`UPDATE categories SET ${sets.join(", ")}, version = version + 1, last_modified_at = ? WHERE id = ?`, [...vals, now(), id]);
    }
    return empty200();
  });

  api("DELETE", "/category/:categoryId", (c) => {
    db.get().run(`DELETE FROM categories WHERE id = ?`, [Number(c.params.categoryId)]);
    return empty200();
  });
}
