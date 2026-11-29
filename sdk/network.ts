/**
 * okhttp-shaped client over fetch. Ports keep `client.newCall(req).execute()`
 * semantics as `await client.execute(req)`.
 *
 * Faithful parts: application interceptor chain, manual redirect loop that
 * captures set-cookie at every hop (okhttp priorResponses equivalent),
 * explicit `cookie` header suppresses the jar (okhttp BridgeInterceptor),
 * charset leniency from MediaType, 2-permits/sec rate limiter slot.
 */

export class Headers {
  private map = new Map<string, string[]>();

  constructor(init?: Record<string, string> | Headers) {
    if (init instanceof Headers) init.cloneInto(this);
    else for (const [k, v] of Object.entries(init ?? {})) this.add(k, v);
  }
  private cloneInto(target: Headers): void {
    for (const [k, v] of this.map) target.map.set(k, [...v]);
  }
  clone(): Headers {
    const copy = new Headers();
    this.cloneInto(copy);
    return copy;
  }
  add(name: string, value: string): this {
    const key = name.toLowerCase();
    const list = this.map.get(key);
    if (list) list.push(value);
    else this.map.set(key, [value]);
    return this;
  }
  set(name: string, value: string): this {
    this.map.set(name.toLowerCase(), [value]);
    return this;
  }
  remove(name: string): this {
    this.map.delete(name.toLowerCase());
    return this;
  }
  get(name: string): string | null {
    return this.map.get(name.toLowerCase())?.[0] ?? null;
  }
  all(name: string): string[] {
    return this.map.get(name.toLowerCase()) ?? [];
  }
  has(name: string): boolean {
    return this.map.has(name.toLowerCase());
  }
  entries(): IterableIterator<[string, string]> {
    return [...this.map].map(([k, v]) => [k, v.join(", ")] as [string, string]).values();
  }
}

export interface RequestBody {
  contentType: string;
  bytes: Uint8Array;
}

export class Request {
  constructor(
    readonly url: string,
    readonly method: string,
    readonly headers: Headers,
    readonly body?: RequestBody,
  ) {}

  newBuilder(): RequestBuilder {
    return new RequestBuilder(this);
  }
}

/** Mirrors okhttp Request.Builder surface used by extensions. */
export class RequestBuilder {
  #url: string;
  #method: string;
  #headers: Headers;
  #body?: RequestBody;

  constructor(from: Request) {
    this.#url = from.url;
    this.#method = from.method;
    this.#headers = from.headers.clone();
    this.#body = from.body;
  }
  url(u: string): this {
    this.#url = u;
    return this;
  }
  method(m: string): this {
    this.#method = m;
    return this;
  }
  addHeader(name: string, value: string): this {
    this.#headers.add(name, value);
    return this;
  }
  setHeader(name: string, value: string): this {
    this.#headers.set(name, value);
    return this;
  }
  removeHeader(name: string): this {
    this.#headers.remove(name);
    return this;
  }
  dropBody(): this {
    this.#body = undefined;
    this.#headers.remove("content-type");
    return this;
  }
  build(): Request {
    return new Request(this.#url, this.#method, this.#headers, this.#body);
  }
}

export function formBody(fields: Record<string, string>): RequestBody {
  const encoded = new URLSearchParams(fields).toString();
  return {
    contentType: "application/x-www-form-urlencoded",
    bytes: new TextEncoder().encode(encoded),
  };
}

/** eu.kanade.tachiyomi.network.GET / POST helpers. */
export function GET(url: string, headers?: Headers): Request {
  return new Request(url, "GET", headers ?? new Headers());
}
export function POST(url: string, body: RequestBody, headers?: Headers): Request {
  const h = headers ? new Headers(headers) : new Headers();
  h.set("content-type", body.contentType);
  return new Request(url, "POST", h, body);
}

export class Response {
  constructor(
    readonly code: number,
    readonly headers: Headers,
    readonly bodyBytes: Uint8Array,
    readonly request: Request,
    readonly original: Request,
  ) {}

  get successful(): boolean {
    return this.code >= 200 && this.code < 300;
  }
  header(name: string): string | null {
    return this.headers.get(name);
  }
  message(): string {
    return "";
  }
  text(): string {
    let label = "utf-8";
    const m = (this.headers.get("content-type") ?? "").match(/charset=([^\s;]+)/i);
    if (m) {
      // okhttp MediaType.charset() leniency: unknown labels fall back to utf-8
      try {
        new TextDecoder(m[1]!);
        label = m[1]!;
      } catch {
        label = "utf-8";
      }
    }
    return new TextDecoder(label).decode(this.bodyBytes);
  }
}

export type Interceptor = (
  request: Request,
  next: (r: Request) => Promise<Response>,
) => Promise<Response>;

class CookieJar {
  private store = new Map<string, Map<string, string>>();

  saveFromResponse(url: string, setCookies: string[]): void {
    const host = new URL(url).host;
    for (const sc of setCookies) {
      const pair = sc.split(";")[0]!;
      const eq = pair.indexOf("=");
      if (eq <= 0) continue;
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      let byName = this.store.get(host);
      if (!byName) {
        byName = new Map();
        this.store.set(host, byName);
      }
      byName.set(name, value);
    }
  }

  headerFor(url: string): string | null {
    const host = new URL(url).host;
    const byName = this.store.get(host);
    if (!byName || byName.size === 0) return null;
    return [...byName].map(([k, v]) => `${k}=${v}`).join("; ");
  }

  get(url: string, name: string): string | null {
    return this.store.get(new URL(url).host)?.get(name) ?? null;
  }
}

export interface ClientConfig {
  userAgent: string;
  defaultHeaders?: Headers;
  interceptors?: Interceptor[];
  /** permits per second, okhttp rateLimit(n); undefined = unlimited */
  ratePerSec?: number;
  maxRedirects?: number;
  /** Bun fetch() proxy URL (http://, https://, socks5://); undefined = direct */
  proxy?: string;
  /** okhttp callTimeout: ms per fetch; default 30s. Stops a CF-hung site from
   *  wedging a request forever (handler never reaches its catch/log). */
  timeoutMs?: number;
}

export class Client {
  readonly jar = new CookieJar();
  private readonly userAgent: string;
  private readonly defaultHeaders: Headers;
  private readonly interceptors: Interceptor[];
  private readonly ratePerSec?: number;
  private readonly maxRedirects: number;
  private readonly proxy?: string;
  private readonly timeoutMs: number;
  private lastPermit = 0;
  private permitCount = 0;
  private permitWindowStart = 0;

  constructor(config: ClientConfig) {
    this.userAgent = config.userAgent;
    this.defaultHeaders = config.defaultHeaders ?? new Headers();
    this.interceptors = config.interceptors ?? [];
    this.ratePerSec = config.ratePerSec;
    this.maxRedirects = config.maxRedirects ?? 20;
    this.proxy = config.proxy;
    this.timeoutMs = config.timeoutMs ?? 30_000;
  }

  newBuilder(): ClientBuilder {
    return new ClientBuilder(this);
  }

  withInterceptors(...interceptors: Interceptor[]): Client {
    return new Client({ ...this.configSnapshot(), interceptors: [...this.interceptors, ...interceptors] });
  }

  rateLimit(permits: number): Client {
    return new Client({ ...this.configSnapshot(), ratePerSec: permits });
  }

  configSnapshot(): ClientConfig {
    return {
      userAgent: this.userAgent,
      defaultHeaders: this.defaultHeaders,
      interceptors: [...this.interceptors],
      ratePerSec: this.ratePerSec,
      maxRedirects: this.maxRedirects,
      proxy: this.proxy,
      timeoutMs: this.timeoutMs,
    };
  }

  /** Run request through the interceptor chain then to the network. */
  execute(request: Request): Promise<Response> {
    const base = (r: Request) => this.send(r);
    const chain = this.interceptors.reduceRight<(r: Request) => Promise<Response>>(
      (next, interceptor) => (r) => interceptor(r, next),
      base,
    );
    return chain(request);
  }

  /** Skip interceptors — what `NetworkHelper.client` is for inside one. */
  executeDirect(request: Request): Promise<Response> {
    return this.send(request);
  }

  private async rateLimitGate(): Promise<void> {
    const permits = this.ratePerSec;
    if (!permits) return;
    for (;;) {
      const now = Date.now();
      if (now - this.permitWindowStart >= 1000) {
        this.permitWindowStart = now;
        this.permitCount = 0;
      }
      if (this.permitCount < permits) {
        this.permitCount++;
        // space burst evenly: 2/sec -> min 500ms between calls
        const minGap = 1000 / permits;
        const wait = this.lastPermit + minGap - now;
        this.lastPermit = Math.max(now, this.lastPermit + minGap);
        if (wait > 0) await Bun.sleep(wait);
        return;
      }
      await Bun.sleep(this.permitWindowStart + 1000 - now);
    }
  }

  private async send(request: Request): Promise<Response> {
    await this.rateLimitGate();
    const merged: Headers = new Headers();
    for (const [k, v] of this.defaultHeaders.entries()) merged.set(k, v);
    for (const [k, v] of request.headers.entries()) merged.set(k, v);
    merged.set("user-agent", request.headers.get("user-agent") ?? this.defaultHeaders.get("user-agent") ?? this.userAgent);

    let req = new Request(request.url, request.method, merged, request.body);
    const original = request;
    for (let hop = 0; ; hop++) {
      if (hop > this.maxRedirects) throw new Error(`too many redirects: ${original.url}`);
      if (!req.headers.has("cookie")) {
        const cookies = this.jar.headerFor(req.url);
        if (cookies) req = req.newBuilder().setHeader("cookie", cookies).build();
      }
      const init: RequestInit & { proxy?: string } = {
        method: req.method,
        headers: [...req.headers.entries()],
        redirect: "manual",
        body: req.body?.bytes as BodyInit | undefined,
      };
      if (this.proxy) init.proxy = this.proxy;
      init.signal = AbortSignal.timeout(this.timeoutMs);
      const res = await fetch(req.url, init);
      this.jar.saveFromResponse(req.url, typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : []);
      const headers = new Headers();
      res.headers.forEach((v, k) => headers.add(k, v));
      const location = res.headers.get("location");
      if ([301, 302, 303, 307, 308].includes(res.status) && location) {
        const nextUrl = new URL(location, req.url).href;
        const b = req.newBuilder().url(nextUrl);
        if (res.status !== 307 && res.status !== 308) b.method("GET").dropBody();
        req = b.build();
        continue;
      }
      const bytes = new Uint8Array(await res.arrayBuffer());
      return new Response(res.status, headers, bytes, req, original);
    }
  }
}

export class ClientBuilder {
  private interceptors: Interceptor[] = [];
  private rate?: number;
  private headers?: Headers;
  private ua?: string;

  private proxy?: string;
  private timeout?: number;

  constructor(private from: Client) {
    const snap = from.configSnapshot();
    this.interceptors = snap.interceptors ?? [];
    this.rate = snap.ratePerSec;
    this.headers = snap.defaultHeaders;
    this.ua = snap.userAgent;
    this.proxy = snap.proxy;
    this.timeout = snap.timeoutMs;
  }
  callTimeout(ms: number): this {
    this.timeout = ms;
    return this;
  }
  addInterceptor(i: Interceptor): this {
    this.interceptors.push(i);
    return this;
  }
  defaultHeaders(h: Headers): this {
    this.headers = h;
    return this;
  }
  rateLimit(permits: number): this {
    this.rate = permits;
    return this;
  }
  build(): Client {
    return new Client({ userAgent: this.ua!, defaultHeaders: this.headers, interceptors: this.interceptors, ratePerSec: this.rate, proxy: this.proxy, timeoutMs: this.timeout });
  }
}
