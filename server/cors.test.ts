import { expect, test } from "bun:test";
import { config } from "./config.ts";
import { corsFor, preflight, withCors } from "./cors.ts";
import { router } from "./router.ts";

/** CORS gate (server/cors.ts). Pure-function tests use an explicit list; the
 * dispatch tests use whatever the config actually allows, so they stay green. */

const ENTRIES = ["localhost:5173", "mari.uchupx.xyz"];
/** An Origin-header value that `entry` allows. */
const originOf = (entry: string): string => (entry.includes("://") ? entry : `http://${entry}`);

const req = (method: string, headers: Record<string, string> = {}, path = "/api/v1/manga/1"): Request =>
  new Request(`http://127.0.0.1:4567${path}`, { method, headers });

test("allow-listed origin is reflected, bare hosts cover http and https", () => {
  expect(corsFor(req("GET", { origin: "http://localhost:5173" }), ENTRIES).headers).toEqual({
    "access-control-allow-origin": "http://localhost:5173",
    vary: "Origin",
  });
  for (const origin of ["https://mari.uchupx.xyz", "http://mari.uchupx.xyz"]) {
    expect(corsFor(req("GET", { origin }), ENTRIES).origin).toBe(origin);
  }
});

test("origins off the list, and same-origin requests, get no CORS headers", () => {
  const cases: Record<string, string>[] = [{ origin: "https://evil.example" }, { origin: "null" }, {}];
  for (const headers of cases) {
    expect(corsFor(req("GET", headers), ENTRIES)).toEqual({ origin: null, headers: {} });
  }
});

test("preflight answers 204 with methods, echoed headers, and a cache lifetime", () => {
  const r = req("OPTIONS", {
    origin: "http://localhost:5173",
    "access-control-request-method": "DELETE",
    "access-control-request-headers": "content-type, x-custom",
  });
  const res = preflight(r, corsFor(r, ENTRIES));
  expect(res?.status).toBe(204);
  expect(res?.headers.get("access-control-allow-methods")).toBe("GET, POST, PUT, PATCH, DELETE, OPTIONS");
  expect(res?.headers.get("access-control-allow-headers")).toBe("content-type, x-custom");
  expect(res?.headers.get("access-control-max-age")).toBe("600");
});

test("non-preflights and denied preflights fall through to routing", () => {
  const simple = req("GET", { origin: "http://localhost:5173" });
  expect(preflight(simple, corsFor(simple, ENTRIES))).toBeNull();
  const denied = req("OPTIONS", { origin: "https://evil.example", "access-control-request-method": "DELETE" });
  expect(preflight(denied, corsFor(denied, ENTRIES))).toBeNull();
});

test("dispatch reflects CORS on a normal response", async () => {
  router.add("GET", "/api/v1/cors-test/ping", () => Response.json({ pong: true }));
  const origin = originOf(config().corsOrigins[0]!);
  const res = await router.dispatch(req("GET", { origin }, "/api/v1/cors-test/ping"));
  expect(res.status).toBe(200);
  expect(res.headers.get("access-control-allow-origin")).toBe(origin);
  expect(await res.json()).toEqual({ pong: true });
});

test("a 404 still carries CORS headers, so the browser reports the real status", async () => {
  const origin = originOf(config().corsOrigins[0]!);
  const res = await router.dispatch(req("GET", { origin }));
  expect(res.status).toBe(404);
  expect(res.headers.get("access-control-allow-origin")).toBe(origin);
});

test("withCors is a no-op when the request was not cross-origin", () => {
  const res = withCors(Response.json({ a: 1 }), corsFor(req("GET"), ENTRIES));
  expect(res.headers.get("access-control-allow-origin")).toBeNull();
});
