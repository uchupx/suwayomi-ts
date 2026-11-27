/**
 * Port of eu.kanade.tachiyomi.extension.all.akuma.Akuma v1.4.1
 * (tachiyomi-all.akuma-v1.4.1.apk, dex2jar+CFR decompile, see work/all__akuma/).
 *
 * Deviations from the Kotlin (per BRIEF.md rule 5):
 *  - fetchChapterList (rx) -> getChapterList (async), same single fake chapter.
 *  - DDosGuardInterceptor read from android.webkit.CookieManager -> okhttp-style
 *    cookie jar in the SDK Client; same control flow: 403 + Server ==
 *    "ddos-guard" -> probe check.ddos-guard.net path -> retry with cookie.
 *  - CSRF 419 retry used okhttp addHeader (duplicate value); SDK setHeader
 *    replaces the stale token instead — same effect on Laravel.
 *  - joinToString on ".info-list a": upstream lambda not in dex constant pool;
 *    mapped element.text(), empty entries dropped.
 */
import { GET, Headers, POST, formBody } from "../../sdk/network.ts";
import type { Request, Response } from "../../sdk/network.ts";
import type { Document, Element } from "../../sdk/jsoup.ts";
import {
  MangasPage,
  Page,
  SManga,
  SChapter,
  UPDATE_STRATEGY,
  FilterList,
} from "../../sdk/models.ts";
import { ParsedHttpSource } from "../../sdk/source.ts";

const PREFIX_ID = "id:";

export default class Akuma extends ParsedHttpSource {
  readonly name = "Akuma";
  readonly lang = "all";
  readonly baseUrl = "https://akuma.moe";
  override supportsLatest = false;

  private nextHash: string | undefined;
  private storedToken: string | undefined;

  constructor() {
    super();
    this.client = this.network()
      .newBuilder()
      .addInterceptor((r, n) => this.ddosGuardIntercept(r, n))
      .addInterceptor((r, n) => this.csrfTokenIntercept(r, n))
      .rateLimit(2)
      .build();
  }

  protected override headersBuilder(): Headers {
    return super.headersBuilder().set("referer", `${this.baseUrl}/`);
  }

  // ---- token interceptor (Kotlin: tokenInterceptor + getToken)

  private async getToken(): Promise<string> {
    if (!this.storedToken) {
      const res = await this.client.execute(GET(this.baseUrl, this.headers));
      const token = this.asJsoup(res)
        .select("head meta[name*=csrf-token]")
        .attr("content");
      if (token.length === 0) throw new Error("Unable to find CSRF token");
      this.storedToken = token;
    }
    return this.storedToken;
  }

  private async csrfTokenIntercept(request: Request, next: (r: Request) => Promise<Response>): Promise<Response> {
    if (request.method === "POST" && !request.headers.has("x-csrf-token")) {
      const signed = request
        .newBuilder()
        .addHeader("X-Requested-With", "XMLHttpRequest")
        .setHeader("X-CSRF-TOKEN", await this.getToken())
        .build();
      const response = await next(signed);
      if (!response.successful && response.code === 419) {
        this.storedToken = undefined;
        return next(
          signed.newBuilder().setHeader("X-CSRF-TOKEN", await this.getToken()).build(),
        );
      }
      return response;
    }
    return next(request);
  }

  // ---- DDosGuardInterceptor (Kotlin: DDosGuardInterceptor.kt)

  private async newDdgCookieHeader(url: string): Promise<string | null> {
    const check = await this.network().executeDirect(GET("https://check.ddos-guard.net/check.js"));
    const body = check.text();
    const after = body.slice(body.indexOf("'") + 1);
    const path = after.slice(0, after.indexOf("'"));
    if (!path) return null;
    const target = new URL(url);
    const probe = await this.network().execute(
      GET(`${target.protocol}//${target.host}${path}`, this.headers),
    );
    const setCookie = probe.header("set-cookie");
    return setCookie ? setCookie.split(";")[0]!.trim() : null;
  }

  private async ddosGuardIntercept(request: Request, next: (r: Request) => Promise<Response>): Promise<Response> {
    const response = await next(request);
    if (response.code === 403 && response.header("server") === "ddos-guard") {
      // Kotlin: if the (webkit) cookie store already holds a non-empty __ddg2_, give up.
      if (this.client.jar.get(request.url, "__ddg2_")) return response;
      const fresh = await this.newDdgCookieHeader(request.url);
      if (!fresh) return next(request);
      return next(request.newBuilder().setHeader("cookie", fresh).build());
    }
    return response;
  }

  // ---- catalogue contract

  protected override popularMangaRequest(page: number): Request {
    const body = formBody({ view: "3" });
    if (page === 1) {
      this.nextHash = undefined;
      return POST(this.baseUrl, body, this.headers);
    }
    return POST(`${this.baseUrl}/?cursor=${this.nextHash ?? ""}`, body, this.headers);
  }

  protected override popularMangaParse(response: Response): MangasPage {
    const document = this.asJsoup(response);
    const mangas = document.select(this.popularMangaSelector()).map((e) => this.popularMangaFromElement(e));
    const href = document.select(this.popularMangaNextPageSelector() ?? "").first()?.attr("href");
    let cursor: string | undefined;
    if (href) {
      try {
        cursor = new URL(href, this.baseUrl).searchParams.get("cursor") ?? undefined;
      } catch {
        cursor = undefined;
      }
    }
    this.nextHash = cursor;
    return new MangasPage(mangas, cursor !== undefined && cursor.length > 0);
  }

  protected override searchMangaParse(response: Response): MangasPage {
    return this.popularMangaParse(response);
  }

  protected override searchMangaRequest(page: number, query: string, _filters: FilterList): Request {
    const base = this.popularMangaRequest(page);
    const url = new URL(base.url);
    url.searchParams.set("q", query.trim());
    return base.newBuilder().url(url.href).build();
  }

  override async getSearchManga(page: number, query: string, filters: FilterList): Promise<MangasPage> {
    if (query.startsWith(PREFIX_ID)) {
      const manga = SManga.create();
      manga.url = `/g/${query.slice(PREFIX_ID.length)}`;
      const details = await this.getMangaDetails(manga);
      return new MangasPage([details], false);
    }
    return super.getSearchManga(page, query, filters);
  }

  protected override popularMangaSelector(): string {
    return ".post-loop li";
  }

  protected override popularMangaFromElement(element: Element): SManga {
    const manga = SManga.create();
    manga.setUrlWithoutDomain(element.select("a").attr("href"));
    manga.title = element.select(".overlay-title").text();
    manga.thumbnail_url = element.select("img").attr("abs:src");
    return manga;
  }

  protected override popularMangaNextPageSelector(): string {
    return ".page-item a[rel*=next]";
  }

  protected override searchMangaSelector(): string {
    return this.popularMangaSelector();
  }

  protected override searchMangaFromElement(element: Element): SManga {
    return this.popularMangaFromElement(element);
  }

  protected override searchMangaNextPageSelector(): string {
    return this.popularMangaNextPageSelector();
  }

  protected override mangaDetailsParseDocument(document: Document): SManga {
    const manga = SManga.create();
    manga.title = document.select(".entry-title").text();
    manga.thumbnail_url = document.select(".img-thumbnail").attr("abs:src");
    manga.author = document.select("li.meta-data  > span.artist + span.value").text();
    manga.genre = document
      .select(".info-list a")
      .map((e) => e.text())
      .filter((t) => t.length > 0)
      .join(", ");
    manga.description = `${document.select(".pages span.value").text()} Pages`;
    manga.update_strategy = UPDATE_STRATEGY.ONLY_FETCH_ONCE;
    manga.status = 2; // SManga.STATUS_COMPLETED
    return manga;
  }

  override async getChapterList(manga: SManga): Promise<SChapter[]> {
    const chapter = SChapter.create();
    chapter.url = `${manga.url}/1`;
    chapter.name = "Chapter";
    return [chapter];
  }

  protected override pageListParseDocument(document: Document): Page[] {
    const last = document.select(".nav-select option").last();
    if (!last) return [];
    const countText = last.attr("value");
    const count = /^-?\d+$/.test(countText) ? Number(countText) : null;
    if (count === null) return [];
    const loc = document.location();
    const base = loc.slice(0, loc.lastIndexOf("/"));
    const pages: Page[] = [];
    for (let i = 1; i <= count; i++) pages.push(new Page(i, `${base}/${i}`));
    return pages;
  }

  protected override imageUrlParseDocument(document: Document): string {
    return document.select(".entry-content img").attr("abs:src");
  }
}
