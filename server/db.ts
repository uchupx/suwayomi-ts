import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { config } from "./config.ts";

/**
 * The only file that touches SQL. source_id is TEXT holding the decimal
 * 63-bit BigInt id (generateId) — never a JS Number, decimal-string compare
 * keeps ids exact. No read/bookmark columns anywhere: server is stateless
 * for progress by design (plan decision, revisit in server/models.ts only).
 */

export interface DB {
  raw: Database;
}

let db: Database | null = null;

export function open(path?: string): Database {
  if (db) return db;
  const file = path ?? config().dbPath;
  if (file !== ":memory:") mkdirSync(file.slice(0, file.lastIndexOf("/")), { recursive: true });
  db = new Database(file);
  db.run("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
  migrate(db);
  return db;
}

export function get(): Database {
  if (!db) throw new Error("db not open");
  return db;
}

function migrate(db: Database): void {
  db.run(`
    CREATE TABLE IF NOT EXISTS sources (
      source_id TEXT PRIMARY KEY,
      pkg TEXT NOT NULL,
      name TEXT NOT NULL,
      lang TEXT NOT NULL,
      base_url TEXT NOT NULL,
      nsfw INTEGER NOT NULL DEFAULT 0,
      has_cloudflare INTEGER NOT NULL DEFAULT 0,
      supports_latest INTEGER NOT NULL DEFAULT 1,
      is_configurable INTEGER NOT NULL DEFAULT 0,
      enabled INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE IF NOT EXISTS mangas (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      source_id TEXT NOT NULL,
      url TEXT NOT NULL,
      title TEXT NOT NULL DEFAULT '',
      artist TEXT, author TEXT, description TEXT,
      genre TEXT,
      status INTEGER NOT NULL DEFAULT 0,
      thumbnail_url TEXT,
      initialized INTEGER NOT NULL DEFAULT 0,
      in_library INTEGER NOT NULL DEFAULT 0,
      in_library_at INTEGER NOT NULL DEFAULT 0,
      last_fetched_at INTEGER NOT NULL DEFAULT 0,
      chapters_last_fetched_at INTEGER NOT NULL DEFAULT 0,
      update_strategy INTEGER NOT NULL DEFAULT 0,
      thumbnail_fetched_at INTEGER NOT NULL DEFAULT 0,
      version INTEGER NOT NULL DEFAULT 1,
      UNIQUE (source_id, url)
    );
    CREATE TABLE IF NOT EXISTS chapters (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      manga_id INTEGER NOT NULL REFERENCES mangas(id) ON DELETE CASCADE,
      url TEXT NOT NULL,
      name TEXT NOT NULL DEFAULT '',
      scanlator TEXT,
      chapter_number REAL NOT NULL DEFAULT -1,
      date_upload INTEGER NOT NULL DEFAULT 0, /* epoch ms, Mihon SChapter.date_upload */
      fetched_at INTEGER NOT NULL DEFAULT 0,
      idx INTEGER NOT NULL DEFAULT 0, /* 1-based upstream source_order: position in the REVERSED source chapter list = contract index */
      page_count INTEGER NOT NULL DEFAULT -1,
      version INTEGER NOT NULL DEFAULT 1,
      UNIQUE (manga_id, url)
    );
    CREATE INDEX IF NOT EXISTS chapters_upload_idx ON chapters (date_upload DESC);
    CREATE TABLE IF NOT EXISTS categories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      sort_order INTEGER NOT NULL DEFAULT 0,
      include_in_update INTEGER NOT NULL DEFAULT -1,
      include_in_download INTEGER NOT NULL DEFAULT -1,
      "default" INTEGER NOT NULL DEFAULT 0,
      version INTEGER NOT NULL DEFAULT 1,
      uid INTEGER NOT NULL,
      last_modified_at INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS manga_categories (
      manga_id INTEGER NOT NULL REFERENCES mangas(id) ON DELETE CASCADE,
      category_id INTEGER NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
      PRIMARY KEY (manga_id, category_id)
    );
    CREATE TABLE IF NOT EXISTS meta (
      scope TEXT NOT NULL,
      ref TEXT NOT NULL,
      key TEXT NOT NULL,
      value TEXT,
      PRIMARY KEY (scope, ref, key)
    );
  `);
}

export function syncSources(rows: { id: string; pkg: string; name: string; lang: string; baseUrl: string; nsfw: boolean; hasCloudflare: boolean; supportsLatest: boolean; isConfigurable: boolean }[]): void {
  const stmt = get().query(
    `INSERT INTO sources (source_id, pkg, name, lang, base_url, nsfw, has_cloudflare, supports_latest, is_configurable)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(source_id) DO UPDATE SET
       name = excluded.name, pkg = excluded.pkg, lang = excluded.lang, base_url = excluded.base_url,
       nsfw = excluded.nsfw, has_cloudflare = excluded.has_cloudflare,
       supports_latest = excluded.supports_latest, is_configurable = excluded.is_configurable`,
  );
  for (const r of rows) {
    stmt.run(
      r.id, r.pkg, r.name, r.lang, r.baseUrl,
      r.nsfw ? 1 : 0, r.hasCloudflare ? 1 : 0, r.supportsLatest ? 1 : 0, r.isConfigurable ? 1 : 0,
    );
  }
}

// ---- meta helpers (§11 + per-manga/chapter meta)

export function metaGet(scope: string, ref: string): Record<string, string> {
  const rows = get().query(`SELECT key, value FROM meta WHERE scope = ? AND ref = ?`).all(scope, ref) as { key: string; value: string | null }[];
  const out: Record<string, string> = {};
  for (const r of rows) out[r.key] = r.value ?? "";
  return out;
}

export function metaSet(scope: string, ref: string, key: string, value: string): void {
  get().run(
    `INSERT INTO meta (scope, ref, key, value) VALUES (?, ?, ?, ?)
     ON CONFLICT(scope, ref, key) DO UPDATE SET value = excluded.value`,
    [scope, ref, key, value],
  );
}

export function metaDelete(scope: string, ref: string, key: string): void {
  get().run(`DELETE FROM meta WHERE scope = ? AND ref = ? AND key = ?`, [scope, ref, key]);
}
