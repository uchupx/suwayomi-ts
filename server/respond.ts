/** Response/error helpers — Javalin-style error bodies per contract §1. */

export function json(data: unknown, status = 200): Response {
  return Response.json(data, { status });
}

export const empty200 = (): Response => new Response(null, { status: 200 });

export function binary(bytes: Uint8Array, contentType: string, cacheControl = "max-age=86400"): Response {
  return new Response(bytes as unknown as BodyInit, {
    status: 200,
    headers: { "content-type": contentType, "cache-control": cacheControl },
  });
}

export function textError(status: number, message: string): Response {
  return new Response(message, { status, headers: { "content-type": "text/plain; charset=utf-8" } });
}

export function notFound(): Response {
  return Response.json(
    { title: "Not Found", status: 404, type: "https://javalin.io/documentation#notfoundresponse", details: {} },
    { status: 404 },
  );
}

export const notFoundErr = (): ApiError => new ApiError(404);
export const badRequest = (msg = "Bad Request"): ApiError => new ApiError(400, msg);
export const unauthorized = (): ApiError => new ApiError(401, "Unauthorized");
export const serverError = (msg = "Internal Server Error"): ApiError => new ApiError(500, msg);

export async function bodyJson<T>(req: Request): Promise<T> {
  try {
    return (await req.json()) as T;
  } catch {
    throw badRequest();
  }
}

export async function bodyForm(req: Request): Promise<URLSearchParams> {
  const raw = await req.text();
  return new URLSearchParams(raw);
}

export function qp(url: URL, name: string, def = ""): string {
  return url.searchParams.get(name) ?? def;
}

export function qpBool(url: URL, name: string, def = false): boolean {
  const v = url.searchParams.get(name);
  if (v === null) return def;
  return v === "true" || v === "1";
}

import { ApiError } from "./router.ts";
