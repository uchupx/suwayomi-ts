#!/usr/bin/env bun
import { Database } from "bun:sqlite";
import { existsSync, renameSync } from "node:fs";
import { join } from "node:path";
import { config, load } from "../server/config.ts";
import { open } from "../server/db.ts";

/**
 * One-shot import of a suwayomi-go database into the suwayomi-ts schema
 * (ATTACH + set-based SQL; 63-bit ids read via CAST to TEXT to avoid Number
 * corruption). Usage: bun scripts/import-go-db.ts <path-to.suwayomi-go.db> [--fresh]
 * `--fresh` moves the current data/server.db to server.db.bak-<ts> first.
 */

const [src, flag] = [process.argv[2], process.argv[3]];
if (!src) {
  console.error("usage: bun scripts/import-go-db.ts <db> [--fresh]");
  process.exit(2);
}
load();
const cfg = config();

if (flag === "--fresh") {
  if (existsSync(cfg.dbPath)) renameSync(cfg.dbPath, `${cfg.dbPath}.bak-${Date.now()}`);
  for (const ext of ["-wal", "-shm"]) if (existsSync(cfg.dbPath + ext)) renameSync(cfg.dbPath + ext, `${cfg.dbPath}.bak-${Date.now()}${ext}`);
}
const mine = open();

// sanity: source has the go tables
const check = new Database(src, { readonly: true });
for (const t of ["source", "manga", "chapter", "category"]) {
  if (!check.query(`SELECT 1 FROM sqlite_master WHERE type='table' AND name=?`).get(t)) {
    console.error(`not a suwayomi-go db: missing table ${t}`);
    process.exit(2);
  }
}
check.close();

// snapshot first: readonly conn + VACUUM INTO captures -wal content consistently
// and ATTACH never opens the live original read-write
const snapshot = join(cfg.dataDir, "go-snapshot.db");
{
  const ro = new Database(src, { readonly: true });
  ro.run(`VACUUM INTO ?`, [snapshot]);
  ro.close();
}

mine.run(`ATTACH DATABASE ? AS g`, [snapshot]);

mine.run(`INSERT OR REPLACE INTO sources (source_id, pkg, name, lang, base_url, nsfw, has_cloudflare, supports_latest, is_configurable, enabled)
  SELECT CAST(id AS TEXT), 'suwayomi-go.' || CAST(id AS TEXT), name, lang, base_url, is_nsfw, 0, supports_latest, 0, enabled FROM g.source`);

mine.run(`INSERT OR REPLACE INTO mangas
  (id, source_id, url, title, artist, author, description, genre, status, thumbnail_url,
   initialized, in_library, in_library_at, last_fetched_at, chapters_last_fetched_at, update_strategy, thumbnail_fetched_at, version)
  SELECT m.id, CAST(m.source AS TEXT), m.url, m.title, m.artist, m.author, m.description, m.genre, m.status, m.thumbnail_url,
    m.initialized,
    COALESCE(mu.in_library, 0), COALESCE(mu.in_library_at, 0),
    m.last_fetched_at, m.chapters_last_fetched_at,
    CASE WHEN m.update_strategy = 'ONLY_FETCH_ONCE' THEN 1 ELSE 0 END,
    COALESCE(m.thumbnail_url_last_fetched, 0), 1
  FROM g.manga m LEFT JOIN g.manga_user mu ON mu.manga = m.id`);

mine.run(`INSERT OR REPLACE INTO chapters
  (id, manga_id, url, name, scanlator, chapter_number, date_upload, fetched_at, idx, page_count, version)
  SELECT id, manga, url, name, scanlator, chapter_number, date_upload, fetched_at, source_order, -1, 1 FROM g.chapter`);

mine.run(`INSERT OR REPLACE INTO categories
  (id, name, sort_order, include_in_update, include_in_download, "default", version, uid, last_modified_at)
  SELECT id, name, sort_order, include_in_update, include_in_download, is_default, 1, id + 1, 0 FROM g.category WHERE id != 0 OR NOT EXISTS (SELECT 1 FROM g.category WHERE id = 1)`);

// duplicate "Default" rows (go keeps one per user): disambiguate for UNIQUE(name)
mine.run(`UPDATE categories SET name = name || '-' || id WHERE id IN (SELECT c.id FROM categories c WHERE (SELECT COUNT(*) FROM categories c2 WHERE c2.name = c.name) > 1 AND c.id != (SELECT MIN(c3.id) FROM categories c3 WHERE c3.name = c.name))`);

mine.run(`INSERT OR IGNORE INTO manga_categories (manga_id, category_id) SELECT manga, category FROM g.category_manga`);

// go stores empty source base_url; recover origin from any manga real_url so
// derived realUrl/thumbnail paths work for not-yet-ported sources
const noBase = mine
  .query(
    `SELECT s.source_id sid,
       (SELECT m.real_url FROM g.manga m WHERE CAST(m.source AS TEXT) = s.source_id AND m.real_url != '' LIMIT 1) ru
     FROM sources s WHERE s.base_url = ''`,
  )
  .all() as { sid: string; ru: string | null }[];
for (const { sid, ru } of noBase) {
  let origin: string | null = null;
  if (ru) {
    try {
      origin = new URL(ru).origin;
    } catch {
      /* not a URL */
    }
  }
  if (origin) mine.run(`UPDATE sources SET base_url = ? WHERE source_id = ? AND base_url = ''`, [origin, sid]);
}

for (const [scope, table, ref] of [["MANGA", "manga_meta", "manga_ref"], ["CHAPTER", "chapter_meta", "chapter_ref"], ["CATEGORY", "category_meta", "category_ref"]] as const) {
  if (existsInGo(table, src)) mine.run(`INSERT OR REPLACE INTO meta (scope, ref, key, value) SELECT '${scope}', CAST(${ref} AS TEXT), meta_key, value FROM g.${table}`);
}

function existsInGo(table: string, path: string): boolean {
  const d = new Database(path, { readonly: true });
  const ok = !!d.query(`SELECT 1 FROM sqlite_master WHERE type='table' AND name=?`).get(table);
  d.close();
  return ok;
}

// keep AUTOINCREMENT past imported ids
for (const t of ["mangas", "chapters", "categories"]) {
  mine.run(`UPDATE sqlite_sequence SET seq = MAX((SELECT MAX(id) FROM ${t}), 1) WHERE name = ?`, [t]);
}

const counts: Record<string, number> = {};
for (const t of ["sources", "mangas", "chapters", "categories"]) counts[t] = (mine.query(`SELECT COUNT(*) n FROM ${t}`).get() as { n: number }).n;
console.log("imported:", JSON.stringify(counts), "| library:", (mine.query(`SELECT COUNT(*) n FROM mangas WHERE in_library=1`).get() as { n: number }).n);
mine.run("DETACH g");
