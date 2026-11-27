import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Source } from "../sdk/source.ts";
import { Client, GET } from "../sdk/network.ts";
import type { Headers } from "../sdk/network.ts";
import { Page } from "../sdk/models.ts";
import * as db from "./db.ts";
import { config } from "./config.ts";
import { ROOT } from "./paths.ts";
import { flaresolverrInterceptor } from "./flaresolverr.ts";
import type { SourceRow } from "./models.ts";

/**
 * Registry of bundled ported sources. server/sources.gen.ts + catalog.json
 * come from `bun run catalog` (scripts/gen-catalog.ts); a `"broken"` entry
 * in the catalog stays out of the published list.
 */

export interface CatalogEntry {
  file: string;
  id: string;
  name: string;
  lang: string;
  pkg: string;
  baseUrl: string;
  supportsLatest: boolean;
  isConfigurable: boolean;
  nsfw: boolean;
  hasCloudflare: boolean;
  broken?: string;
  apkName?: string;
  versionName?: string;
  versionCode?: number;
}

export interface SourceEntry extends CatalogEntry {
  instance: Source;
}

let entries = new Map<string, SourceEntry>();
/** Filter state persists per source for the session (§3.2 saved filters). */
const filterState = new Map<string, ReturnType<Source["getFilterList"]>>();

interface WritableHttpSource {
  client: Client;
  networkClientSingleton: Client;
  readonly headers: Headers;
  getFilterList(): ReturnType<Source["getFilterList"]>;
}

function asHttp(source: Source): WritableHttpSource {
  return source as unknown as WritableHttpSource;
}

export async function init(): Promise<void> {
  const catalogFile = join(ROOT, "server", "catalog.json");
  const genFile = join(ROOT, "server", "sources.gen.ts");
  if (!existsSync(catalogFile) || !existsSync(genFile)) {
    throw new Error("catalog missing — run `bun run catalog` first (scripts/gen-catalog.ts)");
  }
  const catalog = (await Bun.file(catalogFile).json()) as CatalogEntry[];
  const gen = await import(genFile);
  const modules: Record<string, new () => Source> = gen.MODULES;
  const cfg = config();

  const out = new Map<string, SourceEntry>();
  const rows: Parameters<typeof db.syncSources>[0] = [];
  for (const c of catalog) {
    if (c.broken) continue;
    const Ctor = modules[c.file];
    if (!Ctor) continue;
    const instance = new Ctor();
    wireNetwork(instance, c, cfg);
    out.set(c.id, { ...c, instance });
    rows.push({
      id: c.id, pkg: c.pkg, name: c.name, lang: c.lang, baseUrl: c.baseUrl,
      nsfw: c.nsfw, hasCloudflare: c.hasCloudflare, supportsLatest: c.supportsLatest, isConfigurable: c.isConfigurable,
    });
  }
  db.syncSources(rows);
  entries = out;
}

/** Proxy must reach fetch() itself (ClientConfig.proxy) — not an interceptor. */
function wireNetwork(instance: Source, c: CatalogEntry, cfg: ReturnType<typeof config>): void {
  const http = asHttp(instance);
  const snap = http.networkClientSingleton.configSnapshot();
  snap.proxy = cfg.proxyUrl === "" ? undefined : cfg.proxyUrl;
  http.networkClientSingleton = new Client(snap);
  // FS fires only on challenge/conn-error; attach to every source when configured
  http.client =
    cfg.flaresolverrUrl !== ""
      ? http.networkClientSingleton.withInterceptors(flaresolverrInterceptor(cfg.flaresolverrUrl))
      : http.networkClientSingleton;
}

export function allEnabled(): SourceEntry[] {
  const rows = db.get().query(`SELECT source_id FROM sources WHERE enabled = 1 ORDER BY name`).all() as { source_id: string }[];
  const out: SourceEntry[] = [];
  for (const r of rows) {
    const e = entries.get(r.source_id);
    if (e) out.push(e);
  }
  return out;
}

export function byId(id: string): SourceEntry | null {
  return entries.get(id) ?? null;
}

export function sourceRowOf(id: string): SourceRow | null {
  return db.get().query(`SELECT * FROM sources WHERE source_id = ?`).get(id) as SourceRow | null;
}

export function isEnabled(id: string): boolean {
  const r = db.get().query(`SELECT enabled FROM sources WHERE source_id = ?`).get(id) as { enabled: number } | null;
  return r?.enabled === 1;
}

export function setEnabled(id: string, enabled: boolean): void {
  db.get().run(`UPDATE sources SET enabled = ? WHERE source_id = ?`, [enabled ? 1 : 0, id]);
}

/** Live filter list: first call clones from the source, then state persists. */
export function filters(entry: SourceEntry, reset = false) {
  if (reset) filterState.delete(entry.id);
  let list = filterState.get(entry.id);
  if (!list) {
    list = entry.instance.getFilterList();
    filterState.set(entry.id, list);
  }
  return list;
}

// ---- image fetch through the source's own client/headers (HttpSource.getImageRequest)

const pageCache = new Map<string, { pages: Page[]; at: number }>();
const PAGE_TTL = 30 * 60_000;

export function cachedPages(chapterId: number): Page[] | null {
  const hit = pageCache.get(String(chapterId));
  if (hit && Date.now() - hit.at < PAGE_TTL) return hit.pages;
  return null;
}

export function putPages(chapterId: number, pages: Page[]): void {
  pageCache.set(String(chapterId), { pages, at: Date.now() });
}

export function dropPages(chapterId: number): void {
  pageCache.delete(String(chapterId));
}

export async function fetchPageList(entry: SourceEntry, chapterLike: Parameters<Source["getPageList"]>[0]): Promise<Page[]> {
  return entry.instance.getPageList(chapterLike);
}

export async function fetchBinary(entry: SourceEntry, url: string): Promise<{ bytes: Uint8Array; contentType: string }> {
  const http = asHttp(entry.instance);
  const abs = /^https?:/i.test(url) ? url : entry.baseUrl + url;
  const res = await http.client.execute(GET(abs, http.headers));
  if (!res.successful) throw new Error(`image fetch failed ${res.code}: ${abs}`);
  return { bytes: res.bodyBytes, contentType: res.header("content-type") ?? "application/octet-stream" };
}

export async function fetchImage(entry: SourceEntry, page: Page): Promise<{ bytes: Uint8Array; contentType: string }> {
  return fetchBinary(entry, await entry.instance.getImageUrl(page));
}
