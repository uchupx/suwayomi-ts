/**
 * CORS for the REST surface. Mirrors upstream JavalinSetup.kt (`api/*`,
 * `allowCredentials = false`, reflected origin) but reflects only origins on the
 * `corsOrigins` allow-list — this server has no auth, so upstream's blanket
 * reflect-any is not safe to copy. Entries may be bare hosts ("mari.uchupx.xyz"),
 * which match both http and https.
 */

export interface Cors {
  origin: string | null;
  headers: Record<string, string>;
}

const ALLOW_METHODS = "GET, POST, PUT, PATCH, DELETE, OPTIONS";
const ALLOW_MAX_AGE = "600";

/** Config entries -> exact origin strings (bare hosts expand to http+https). */
function expand(entries: string[]): Set<string> {
  const out = new Set<string>();
  for (const raw of entries) {
    const e = raw.trim().replace(/\/+$/, "");
    if (!e) continue;
    if (e.includes("://")) out.add(e);
    else for (const scheme of ["http", "https"]) out.add(`${scheme}://${e}`);
  }
  return out;
}

/** CORS state for one request: empty when same-origin, denied, or no Origin header. */
export function corsFor(req: Request, entries: string[]): Cors {
  const origin = req.headers.get("origin");
  if (!origin || origin === "null" || !expand(entries).has(origin)) return { origin: null, headers: {} };
  return { origin, headers: { "access-control-allow-origin": origin, vary: "Origin" } };
}

/** Preflight answer, or null when the request is not an allowed CORS preflight. */
export function preflight(req: Request, cors: Cors): Response | null {
  if (req.method !== "OPTIONS" || !cors.origin || !req.headers.get("access-control-request-method")) return null;
  const asked = req.headers.get("access-control-request-headers");
  return new Response(null, {
    status: 204,
    headers: {
      ...cors.headers,
      "access-control-allow-methods": ALLOW_METHODS,
      "access-control-allow-headers": asked || "*",
      "access-control-max-age": ALLOW_MAX_AGE,
    },
  });
}

/** Attach CORS headers to a freshly built response. */
export function withCors(res: Response, cors: Cors): Response {
  if (!cors.origin) return res;
  for (const [k, v] of Object.entries(cors.headers)) res.headers.set(k, v);
  return res;
}
