import { api, empty200, json, notFoundErr } from "../http.ts";
import { recentChapters, runAll } from "../services/update.ts";
import { setStatus, updateSummary } from "../events.ts";
import * as db from "../db.ts";

/** §8 — Update module. */

export function registerUpdateRoutes(): void {
  api("GET", "/update/recentChapters/:pageNum", (c) => json(recentChapters(Number(c.params.pageNum) || 0)));

  api("POST", "/update/fetch", async (c) => {
    const raw = await c.req.text();
    const categoryId = new URLSearchParams(raw).get("categoryId");
    if (categoryId !== null && categoryId !== "") {
      const id = Number(categoryId);
      if (!db.get().query(`SELECT id FROM categories WHERE id = ?`).get(id)) throw notFoundErr();
      queueMicrotask(() => void runAll(id));
    } else {
      queueMicrotask(() => void runAll());
    }
    return empty200(); // status streams over WS /api/v1/update
  });

  api("POST", "/update/reset", () => {
    setStatus({ running: false, categoryStatusMap: {}, mangaStatusMap: {} });
    return empty200();
  });

  api("GET", "/update/summary", () => json(updateSummary()));
}
