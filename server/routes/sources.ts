import type { MangasPage } from "../../sdk/models.ts";
import { api, badRequest, bodyJson, empty200, json, notFoundErr, qp, qpBool } from "../http.ts";
import { allEnabled, byId, filters, sourceRowOf, type SourceEntry } from "../sources.ts";
import { applyFilterChanges, serializeFilters, toManga, toSource } from "../models.ts";
import { upsertManga } from "../services/manga.ts";

/** §3 — Source & Filter module. */

function entry(c: { params: Record<string, string> }): SourceEntry {
  const e = byId(c.params.sourceId!);
  if (!e) throw notFoundErr();
  return e;
}

async function browse(e: SourceEntry, call: (page: number) => Promise<MangasPage>, pageNum: number): Promise<Response> {
  const mp = await call(pageNum);
  return json({
    mangaList: mp.mangas.map((m) => toManga(upsertManga(e.id, m))),
    hasNextPage: mp.hasNextPage,
  });
}

export function registerSourceRoutes(): void {
  api("GET", "/source/list", () => {
    const rows = allEnabled().map((e) => sourceRowOf(e.id)).filter((r) => r !== null);
    return json(rows.map((r) => toSource(r!)));
  });

  api("GET", "/source/:sourceId", (c) => {
    const row = sourceRowOf(c.params.sourceId!);
    if (!row) throw notFoundErr();
    return json(toSource(row));
  });

  api("GET", "/source/:sourceId/popular/:pageNum", (c) => {
    const e = entry(c);
    return browse(e, (p) => e.instance.getPopularManga(p), Number(c.params.pageNum) || 1);
  });

  api("GET", "/source/:sourceId/latest/:pageNum", (c) => {
    const e = entry(c);
    if (!e.supportsLatest) throw new Error(`${e.name} does not support latest updates`);
    return browse(e, (p) => e.instance.getLatestUpdates(p), Number(c.params.pageNum) || 1);
  });

  api("GET", "/source/:sourceId/search", (c) => {
    const e = entry(c);
    const term = qp(c.url, "searchTerm");
    const page = Number(qp(c.url, "pageNum", "1")) || 1;
    return browse(e, (p) => e.instance.getSearchManga(p, term, filters(e)), page);
  });

  api("POST", "/source/:sourceId/quick-search", async (c) => {
    const e = entry(c);
    const body = await bodyJson<{ searchTerm?: string; filter?: { position: number; state: unknown }[] }>(c.req);
    const page = Number(qp(c.url, "pageNum", "1")) || 1;
    const list = e.instance.getFilterList(); // stateless: fresh list + inline changes (§3.4)
    if (Array.isArray(body.filter)) applyFilterChanges(list, body.filter);
    return browse(e, (p) => e.instance.getSearchManga(p, body.searchTerm ?? "", list), page);
  });

  api("GET", "/source/:sourceId/filters", (c) => json(serializeFilters(filters(entry(c), qpBool(c.url, "reset")))));

  api("POST", "/source/:sourceId/filters", async (c) => {
    const e = entry(c);
    const list = filters(e);
    const body = await bodyJson<{ position: number; state: unknown }[] | { position: number; state: unknown }>(c.req);
    const changes = Array.isArray(body) ? body : [body];
    for (const ch of changes) {
      if (typeof ch?.position !== "number" || ch.position < 0 || ch.position >= list.filters.length) throw badRequest();
    }
    applyFilterChanges(list, changes);
    return empty200();
  });
}
