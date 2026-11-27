import { api, bodyForm, empty200, json } from "../http.ts";
import * as db from "../db.ts";

/** §9/§10/§11 — tracker list stub, meta, about, check-update. */

const BUILD_TIME = 1730000000000;

export function registerMetaRoutes(): void {
  api("GET", "/meta", () => json(db.metaGet("GLOBAL", "0")));

  api("PATCH", "/meta", async (c) => {
    const form = await bodyForm(c.req);
    const key = form.get("key");
    if (key) {
      const value = form.get("value");
      if (value === null || value === "") db.metaDelete("GLOBAL", "0", key);
      else db.metaSet("GLOBAL", "0", key, value);
    }
    return empty200();
  });

  api("GET", "/settings/about", () =>
    json({
      name: "suwayomi-ts",
      version: "0.1.0",
      revision: "0.1.0",
      buildType: "Preview",
      buildTime: BUILD_TIME,
      github: "https://github.com/Suwayomi/Suwayomi-Server",
      discord: "https://discord.gg/DDZdqZWaHA",
    }),
  );

  api("GET", "/settings/check-update", () => json([]));

  // §9 facade: trackers not brought — client shows "no trackers"
  api("GET", "/track/list", () => json([]));
}
