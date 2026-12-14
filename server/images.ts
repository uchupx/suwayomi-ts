import { mkdirSync } from "node:fs";
import { readdir, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { config } from "./config.ts";
import { byId } from "./sources.ts";
import { fetchBinary } from "./sources.ts";
import { sMangaFromRow, upsertManga } from "./services/manga.ts";
import type { MangaRow } from "./models.ts";
import { notFoundErr } from "./respond.ts";

/**
 * Disk-backed binary cache (thumbnails + chapter pages), LRU-ish by mtime.
 */

let writesSinceEvict = 0;

function cachePath(key: string): string {
  const dir = config().imageCacheDir;
  mkdirSync(dir, { recursive: true });
  return join(dir, createHash("sha1").update(key).digest("hex"));
}

export interface Binary {
  bytes: Uint8Array;
  contentType: string;
}

export async function cachedBinary(key: string, produce: () => Promise<Binary>): Promise<Binary> {
  const file = cachePath(key);
  try {
    const s = await stat(file);
    if (Date.now() - s.mtimeMs < config().imageCacheTtlMin * 60_000) {
      const meta = await Bun.file(`${file}.meta`).json().catch(() => ({ contentType: "application/octet-stream" })) as { contentType: string };
      return { bytes: new Uint8Array(await Bun.file(file).arrayBuffer()), contentType: meta.contentType };
    }
  } catch {
    /* miss */
  }
  const fresh = await produce();
  await writeFile(file, fresh.bytes);
  await writeFile(`${file}.meta`, JSON.stringify({ contentType: fresh.contentType }));
  if (++writesSinceEvict >= 32) {
    writesSinceEvict = 0;
    await evict();
  }
  return fresh;
}

async function evict(): Promise<void> {
  const dir = config().imageCacheDir;
  const names = await readdir(dir);
  const files: { path: string; size: number; mtime: number }[] = [];
  for (const n of names) {
    if (n.endsWith(".meta")) continue;
    try {
      const s = await stat(join(dir, n));
      files.push({ path: join(dir, n), size: s.size, mtime: s.mtimeMs });
    } catch {
      /* racing delete */
    }
  }
  let total = files.reduce((a, f) => a + f.size, 0);
  const budget = config().imageCacheMb * 1024 * 1024;
  if (total <= budget) return;
  files.sort((a, b) => a.mtime - b.mtime);
  for (const f of files) {
    if (total <= budget) break;
    await rm(f.path, { force: true });
    await rm(`${f.path}.meta`, { force: true });
    total -= f.size;
  }
}

export async function mangaThumbnail(row: MangaRow): Promise<Binary> {
  if (!row.thumbnail_url) throw notFoundErr();
  const entry = byId(row.source_id);
  if (entry) {
    const serve = (r: MangaRow) =>
      cachedBinary(`thumb:${r.id}:${r.thumbnail_url}`, () => fetchBinary(entry, r.thumbnail_url!));
    try {
      return await serve(row);
    } catch (first) {
      // A stored cover URL can go dead (upstream CDN migration) and would 500
      // forever, since initialized rows never get a details re-fetch on plain
      // reads. On failure, pull current details and retry with the fresh URL.
      try {
        const fresh = upsertManga(entry.id, await entry.instance.getMangaDetails(sMangaFromRow(row)));
        if (fresh.thumbnail_url && fresh.thumbnail_url !== row.thumbnail_url) return await serve(fresh);
      } catch {
        /* surface the original fetch failure */
      }
      throw first;
    }
  }
  // imported manga whose source is not ported: absolute stored url, plain fetch
  if (!/^https?:/i.test(row.thumbnail_url)) throw notFoundErr();
  return cachedBinary(`thumb-direct:${row.id}:${row.thumbnail_url}`, async () => {
    const res = await fetch(row.thumbnail_url!, { signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw new Error(`thumbnail fetch failed ${res.status}`);
    return { bytes: new Uint8Array(await res.arrayBuffer()), contentType: res.headers.get("content-type") ?? "image/jpeg" };
  });
}
