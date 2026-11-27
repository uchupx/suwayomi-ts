import { ROOT } from "../paths.ts";
import { join } from "node:path";
import { api, empty200, json, notFoundErr } from "../http.ts";
import { binary, bodyJson } from "../respond.ts";
import { setEnabled } from "../sources.ts";
import type { CatalogEntry } from "../sources.ts";
import { toExtension } from "../models.ts";

/** §6 — Extension facade: bundled ported sources always "installed". */

let catalog: CatalogEntry[] | null = null;

async function loadCatalog(): Promise<CatalogEntry[]> {
  catalog ??= (await Bun.file(join(ROOT, "server", "catalog.json")).json()) as CatalogEntry[];
  return catalog;
}

// 1x1 transparent PNG placeholder icon
const PNG_1PX = Uint8Array.from(atob(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
), (ch) => ch.charCodeAt(0));

function iconPath(pkgName: string): string {
  // no ".." or "/" in a real pkg; router segments are already decoded
  return join(ROOT, "server", "icons", `${pkgName.replace(/[^A-Za-z0-9._-]/g, "")}.png`);
}

export function registerExtensionRoutes(): void {
  api("GET", "/extension/list", async () => {
    const rows = await loadCatalog();
    return json(rows.filter((r) => !r.broken).map((r) => toExtension(r)));
  });

  api("GET", "/extension/install/:pkgName", () => new Response(null, { status: 201 }));
  api("POST", "/extension/install", () => new Response(null, { status: 201 })); // APK uploads meaningless here
  api("GET", "/extension/update/:pkgName", () => new Response(null, { status: 201 }));
  api("GET", "/extension/uninstall/:pkgName", () => empty200());
  api("GET", "/extension/icon/:pkgName", async (c) => {
    const file = Bun.file(iconPath(c.params.pkgName!));
    if (await file.exists()) return binary(new Uint8Array(await file.arrayBuffer()), file.type || "image/png");
    return binary(PNG_1PX, "image/png");
  });

  // server-owned addition (outside contract): enable/disable a bundled source
  api("PATCH", "/extension/:pkgName/toggle", async (c) => {
    const rows = await loadCatalog();
    const found = rows.find((r) => r.pkg === c.params.pkgName);
    if (!found) throw notFoundErr();
    let enabled = true;
    const ctype = c.req.headers.get("content-type") ?? "";
    if (ctype.includes("json")) enabled = Boolean((await bodyJson<{ enabled?: boolean }>(c.req)).enabled);
    else enabled = c.url.searchParams.get("enabled") !== "false";
    setEnabled(found.id, enabled);
    return empty200();
  });
}
