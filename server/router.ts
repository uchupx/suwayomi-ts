import { corsFor, preflight, withCors } from "./cors.ts";
import { config } from "./config.ts";
import { notFound, textError } from "./respond.ts";

export class ApiError extends Error {
  constructor(readonly status: number, readonly message: string = "") {
    super(message);
  }
}

export interface Ctx {
  req: Request;
  url: URL;
  params: Record<string, string>;
}

export type Handler = (ctx: Ctx) => Promise<Response> | Response;

interface Route {
  method: string;
  segs: string[];
  handler: Handler;
}

const routes: Route[] = [];

async function route(req: Request): Promise<Response> {
  const url = new URL(req.url);
  const parts = url.pathname.split("/").filter(Boolean);
  for (const r of routes) {
    if (r.segs.length !== parts.length) continue;
    const params: Record<string, string> = {};
    let ok = true;
    for (let i = 0; i < r.segs.length; i++) {
      const seg = r.segs[i]!;
      const part = parts[i]!;
      if (seg.startsWith(":")) params[seg.slice(1)] = decodeURIComponent(part);
      else if (seg !== part) {
        ok = false;
        break;
      }
    }
    if (!ok || r.method !== req.method) continue;
    try {
      return await r.handler({ req, url, params });
    } catch (err) {
      return toResponse(err, req);
    }
  }
  return notFound();
}

function makeRouter() {
  return {
    add(method: string, path: string, handler: Handler): void {
      routes.push({ method, segs: path.split("/").filter(Boolean), handler });
    },
    /** CORS is applied here, once, so errors and 404s carry it too: a headerless
     * 404 reads to the browser as a CORS failure and hides the real status. */
    async dispatch(req: Request): Promise<Response> {
      const cors = corsFor(req, config().corsOrigins);
      const pre = preflight(req, cors);
      if (pre) return pre;
      return withCors(await route(req), cors);
    },
  };
}

function toResponse(err: unknown, req?: Request): Response {
  if (err instanceof ApiError) {
    if (err.status === 404) return notFound();
    return textError(err.status, err.message || `HTTP ${err.status}`);
  }
  const msg = err instanceof Error ? err.message : String(err);
  // unexpected handler failures must not vanish into a bare 500 body
  const where = req ? ` ${req.method} ${new URL(req.url).pathname}` : "";
  console.error(`request failed${where}: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
  return textError(500, msg || "Internal Server Error");
}

export const router = makeRouter();
