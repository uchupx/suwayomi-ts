import type { Interceptor, Request, Response } from "../sdk/network.ts";

/**
 * Suwayomi places Cloudflare bypass host-side; the decompiled
 * getCloudflareClient() maps to this interceptor (AGENTS.md contract).
 * Solves via the FlareSolverr /v1 API and retries the request once with the
 * returned cookies + user-agent. If FlareSolverr is down the original
 * response passes through untouched — never swallow errors.
 */

interface Session {
  cookies: Record<string, string>;
  userAgent: string;
  at: number;
}

const sessions = new Map<string, Session>();
const SESSION_TTL = 10 * 60_000;

function looksChallenged(res: Response): boolean {
  if (res.code === 403 || res.code === 503) return true;
  if (res.code >= 400) {
    const body = res.text().toLowerCase();
    return body.includes("cloudflare") || body.includes("cf-browser-verification") || body.includes("just a moment");
  }
  return false;
}

export function flaresolverrInterceptor(baseUrl: string): Interceptor {
  return async (request: Request, next: (r: Request) => Promise<Response>) => {
    let response: Response;
    try {
      response = await next(request);
    } catch (err) {
      // connection-level block (TCP timeout/reset/DNS): let the solver try
      const solved = await solveOnce(baseUrl, request, next);
      if (!solved) throw err;
      return solved;
    }
    if (response.successful || !looksChallenged(response)) return response;

    const host = new URL(request.url).host;
    let session = sessions.get(host);
    if (!session || Date.now() - session.at > SESSION_TTL) {
      const solved = await solve(baseUrl, request.url);
      if (!solved) return response;
      session = { ...solved, at: Date.now() };
      sessions.set(host, session);
    }

    const retry = request.newBuilder();
    if (session.userAgent) retry.setHeader("user-agent", session.userAgent);
    const cookie = Object.entries(session.cookies).map(([k, v]) => `${k}=${v}`).join("; ");
    if (cookie) retry.setHeader("cookie", cookie);
    return await next(retry.build());
  };
}

async function solveOnce(
  baseUrl: string,
  request: Request,
  next: (r: Request) => Promise<Response>,
): Promise<Response | null> {
  const solved = await solve(baseUrl, request.url); // direct conn failed: skip session cache
  if (!solved) return null;
  sessions.set(new URL(request.url).host, { ...solved, at: Date.now() });
  const retry = request.newBuilder();
  if (solved.userAgent) retry.setHeader("user-agent", solved.userAgent);
  const cookie = Object.entries(solved.cookies).map(([k, v]) => `${k}=${v}`).join("; ");
  if (cookie) retry.setHeader("cookie", cookie);
  try {
    return await next(retry.build());
  } catch (err) {
    console.warn(`flaresolverr retry failed for ${request.url}: ${String(err)}`);
    return null;
  }
}

async function solve(baseUrl: string, url: string): Promise<{ cookies: Record<string, string>; userAgent: string } | null> {
  try {
    const res = await fetch(`${baseUrl.replace(/\/+$/, "")}/v1`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      // one-shot solve: no persistent sessionId — FS keeps a full browser per session and leaks RAM
      body: JSON.stringify({ cmd: "request.get", url, maxTimeout: 60000 }),
      signal: AbortSignal.timeout(70_000),
    });
    // FlareSolverr /v1 contract: the bypass answer lives under "solution",
    // whose "status" is the target site's HTTP code after the challenge.
    const data = (await res.json()) as {
      status?: string;
      message?: string;
      solution?: { status?: number; cookies?: { name: string; value: string }[]; userAgent?: string };
    };
    if (data.status === "failed" || data.solution?.status !== 200) {
      console.warn(`flaresolverr unsolved for ${url}: status=${data.status ?? "?"} site=${data.solution?.status ?? "?"} msg=${data.message ?? ""}`);
      return null;
    }
    const cookies: Record<string, string> = {};
    for (const c of data.solution.cookies ?? []) cookies[c.name] = c.value;
    return { cookies, userAgent: data.solution.userAgent ?? "" };
  } catch (err) {
    console.warn(`flaresolverr request failed for ${url}: ${String(err)}`);
    return null;
  }
}
