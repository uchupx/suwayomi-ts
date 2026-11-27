import { api, empty200, notFoundErr } from "../http.ts";
import { textError } from "../respond.ts";

/** §7 stub: downloads were cut from scope — queue controls no-op, enqueue refuses. */

export function registerDownloadStubs(): void {
  api("GET", "/downloads/start", () => empty200());
  api("GET", "/downloads/stop", () => empty200());
  api("GET", "/downloads/clear", () => empty200());

  api("GET", "/download/:mangaId/chapter/:chapterIndex", () => textError(501, "downloads are not supported by suwayomi-ts"));
  api("DELETE", "/download/:mangaId/chapter/:chapterIndex", () => empty200());
  api("POST", "/download/batch", () => textError(501, "downloads are not supported by suwayomi-ts"));
  api("DELETE", "/download/batch", () => empty200());

  api("GET", "/chapter/:chapterId/download", () => {
    throw notFoundErr();
  });
}
