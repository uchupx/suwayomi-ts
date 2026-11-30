import { load, config } from "./config.ts";
import { initLogging } from "./log.ts";
import { get as getDb, open } from "./db.ts";
import * as sources from "./sources.ts";
import { ensureDefaultCategory } from "./services/library.ts";
import { backfillChapterNumbers, reindexChapterIdx } from "./services/manga.ts";
import { router } from "./router.ts";
import { registerSourceRoutes } from "./routes/sources.ts";
import { registerMangaRoutes } from "./routes/manga.ts";
import { registerCategoryRoutes } from "./routes/category.ts";
import { registerUpdateRoutes } from "./routes/update.ts";
import { registerExtensionRoutes } from "./routes/extension.ts";
import { registerMetaRoutes } from "./routes/meta.ts";
import { registerDownloadStubs } from "./routes/downloads.ts";
import { startScheduler } from "./scheduler.ts";
import { setStatus, updateSockets, updateSummary, type WsSocket } from "./events.ts";

/** suwayomi-ts server entry: `bun server/main.ts` (catalog must be generated first). */

interface WsData {
  kind?: "update";
}

async function main(): Promise<void> {
  load();
  initLogging(config().dataDir);
  open();
  await sources.init();
  ensureDefaultCategory();
  backfillChapterNumbers();
  reindexChapterIdx();

  registerSourceRoutes();
  registerMangaRoutes();
  registerCategoryRoutes();
  registerUpdateRoutes();
  registerExtensionRoutes();
  registerMetaRoutes();
  registerDownloadStubs();
  startScheduler();

  const cfg = config();
  const server = Bun.serve<WsData>({
    port: cfg.port,
    hostname: cfg.hostname,
    // CF/FlareSolverr upstream fetches legitimately exceed Bun's 10s default;
    // without this the socket dies mid-browse and the UI sees no images.
    idleTimeout: 120,
    async fetch(req, srv) {
      const url = new URL(req.url);
      if (req.headers.get("upgrade") === "websocket") {
        if (url.pathname === "/api/v1/update") {
          return srv.upgrade(req, { data: { kind: "update" } }) ? undefined : new Response("upgrade failed", { status: 500 });
        }
        // downloads WS: feature not brought — refuse cleanly
        return new Response("downloads websocket not supported", { status: 400 });
      }
      return router.dispatch(req);
    },
    websocket: {
      open(ws: WsSocket & { data: WsData }) {
        if (ws.data.kind === "update") {
          updateSockets.add(ws);
          ws.send(JSON.stringify(updateSummary()));
        }
      },
      message(ws: WsSocket & { data: WsData }, msg: string | Buffer) {
        if (ws.data.kind === "update" && String(msg) === "STATUS") {
          ws.send(JSON.stringify(updateSummary()));
        }
      },
      close(ws: WsSocket) {
        updateSockets.delete(ws);
      },
    },
  });
  console.log(`suwayomi-ts listening on http://${cfg.hostname}:${server.port} (data: ${cfg.dataDir})`);

  // containers SIGTERM first; bun does not exit on it without a handler
  const shutdown = (): void => {
    server.stop(true);
    try {
      getDb().run("PRAGMA wal_checkpoint(TRUNCATE)");
      getDb().close();
    } catch {
      /* already closed */
    }
    process.exit(0);
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
