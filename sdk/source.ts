import { Client, GET, Headers, POST, Request, Response } from "./network.ts";
import { Document, Element, parseHtml } from "./jsoup.ts";
import { FilterList, MangasPage, Page, SManga, SChapter, generateId } from "./models.ts";

export const DEFAULT_USER_AGENT =
  "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.6099.230 Mobile Safari/537.36 suwayomi-ts";

export class NotImplemented extends Error {}
const nie = (what: string): never => {
  throw new NotImplemented(`${what} not implemented by this source`);
};

/** eu.kanade.tachiyomi.source.Source — suspend API mapped to async. */
export abstract class Source {
  abstract readonly name: string;
  abstract readonly lang: string;
  supportsLatest = true;
  versionId = 1;

  get id(): bigint {
    return generateId(this.name, this.lang, this.versionId);
  }

  getFilterList(): FilterList {
    return new FilterList();
  }

  abstract getPopularManga(page: number): Promise<MangasPage>;
  abstract getLatestUpdates(page: number): Promise<MangasPage>;
  abstract getSearchManga(page: number, query: string, filters: FilterList): Promise<MangasPage>;
  abstract getMangaDetails(manga: SManga): Promise<SManga>;
  abstract getChapterList(manga: SManga): Promise<SChapter[]>;
  abstract getPageList(chapter: SChapter): Promise<Page[]>;
  abstract getImageUrl(page: Page): Promise<string>;
}

/**
 * eu.kanade.tachiyomi.source.online.HttpSource.
 * Request/parse pairs keep the Kotlin names so ports stay line-by-line auditable.
 */
export abstract class HttpSource extends Source {
  abstract readonly baseUrl: string;

  private _headers?: Headers;
  get headers(): Headers {
    return (this._headers ??= this.headersBuilder());
  }

  protected networkClientSingleton: Client;
  protected client: Client;

  constructor() {
    super();
    this.networkClientSingleton = new Client({ userAgent: DEFAULT_USER_AGENT });
    this.client = this.networkClientSingleton;
  }

  protected headersBuilder(): Headers {
    return new Headers({ "user-agent": DEFAULT_USER_AGENT });
  }

  /** NetworkHelper.client equivalent for interceptors that must escape the chain. */
  protected network(): Client {
    return this.networkClientSingleton;
  }

  protected async awaitSuccess(request: Request): Promise<Response> {
    const response = await this.client.execute(request);
    if (!response.successful) {
      const message = response.header("message") ?? "";
      throw new Error(`HTTP error ${response.code}: ${message}, ${response.request.url}`);
    }
    return response;
  }

  /** JsoupExtensions.asJsoup: base url = original (pre-redirect) request url. */
  protected asJsoup(response: Response): Document {
    return parseHtml(response.text(), response.original.url);
  }

  // ---- request/parse contract (defaults mirror HttpSource's throwing opens)

  protected popularMangaRequest(page: number): Request {
    return nie("popularMangaRequest");
  }
  protected popularMangaParse(response: Response): MangasPage {
    return nie("popularMangaParse");
  }
  protected latestUpdatesRequest(page: number): Request {
    return nie("latestUpdatesRequest");
  }
  protected latestUpdatesParse(response: Response): MangasPage {
    return nie("latestUpdatesParse");
  }
  protected searchMangaRequest(page: number, query: string, filters: FilterList): Request {
    return nie("searchMangaRequest");
  }
  protected searchMangaParse(response: Response): MangasPage {
    return nie("searchMangaParse");
  }
  protected mangaDetailsRequest(manga: SManga): Request {
    return GET(this.baseUrl + manga.url, this.headers);
  }
  protected mangaDetailsParse(response: Response): SManga {
    return nie("mangaDetailsParse");
  }
  protected chapterListRequest(manga: SManga): Request {
    return GET(this.baseUrl + manga.url, this.headers);
  }
  protected chapterListParse(response: Response): SChapter[] {
    return nie("chapterListParse");
  }
  protected pageListRequest(chapter: SChapter): Request {
    return GET(this.baseUrl + chapter.url, this.headers);
  }
  protected pageListParse(response: Response): Page[] {
    return nie("pageListParse");
  }
  protected imageUrlRequest(page: Page): Request {
    return GET(this.absoluteUrl(page.url), this.headers);
  }
  protected imageUrlParse(response: Response): string {
    return nie("imageUrlParse");
  }

  protected absoluteUrl(url: string): string {
    try {
      new URL(url);
      return url;
    } catch {
      return this.baseUrl + url;
    }
  }

  // ---- public suspend API (async)

  async getPopularManga(page: number): Promise<MangasPage> {
    return this.popularMangaParse(await this.awaitSuccess(this.popularMangaRequest(page)));
  }

  async getLatestUpdates(page: number): Promise<MangasPage> {
    if (!this.supportsLatest) throw new Error(`${this.name} does not support latest updates`);
    return this.latestUpdatesParse(await this.awaitSuccess(this.latestUpdatesRequest(page)));
  }

  async getSearchManga(page: number, query: string, filters: FilterList): Promise<MangasPage> {
    return this.searchMangaParse(await this.awaitSuccess(this.searchMangaRequest(page, query, filters)));
  }

  async getMangaDetails(manga: SManga): Promise<SManga> {
    const networkManga = this.mangaDetailsParse(await this.awaitSuccess(this.mangaDetailsRequest(manga)));
    networkManga.url = manga.url;
    // server-side merge (Manga.updateMangaInfo) skips blank fields; SDK mirrors it
    if (!networkManga.title) networkManga.title = manga.title;
    return networkManga;
  }

  async getChapterList(manga: SManga): Promise<SChapter[]> {
    return this.chapterListParse(await this.awaitSuccess(this.chapterListRequest(manga)));
  }

  async getPageList(chapter: SChapter): Promise<Page[]> {
    return this.pageListParse(await this.awaitSuccess(this.pageListRequest(chapter)));
  }

  async getImageUrl(page: Page): Promise<string> {
    if (page.imageUrl) return page.imageUrl;
    page.imageUrl = this.imageUrlParse(await this.awaitSuccess(this.imageUrlRequest(page)));
    return page.imageUrl;
  }
}

/**
 * eu.kanade.tachiyomi.source.online.ParsedHttpSource — selector bridges,
 * same defaults as the fork (deprecated helper pairs kept, per Suwayomi :29-225).
 */
export abstract class ParsedHttpSource extends HttpSource {
  protected popularMangaSelector(): string {
    return nie("popularMangaSelector");
  }
  protected popularMangaFromElement(element: Element): SManga {
    return nie("popularMangaFromElement");
  }
  protected popularMangaNextPageSelector(): string | null {
    return null;
  }

  protected latestUpdatesSelector(): string {
    return nie("latestUpdatesSelector");
  }
  protected latestUpdatesFromElement(element: Element): SManga {
    return nie("latestUpdatesFromElement");
  }
  protected latestUpdatesNextPageSelector(): string | null {
    return null;
  }

  protected searchMangaSelector(): string {
    return nie("searchMangaSelector");
  }
  protected searchMangaFromElement(element: Element): SManga {
    return nie("searchMangaFromElement");
  }
  protected searchMangaNextPageSelector(): string | null {
    return null;
  }

  protected chapterListSelector(): string {
    return nie("chapterListSelector");
  }
  protected chapterFromElement(element: Element): SChapter {
    return nie("chapterFromElement");
  }

  /** ParsedHttpSource selector loops. Subclasses may override (Akuma does). */
  protected override popularMangaParse(response: Response): MangasPage {
    const document = this.asJsoup(response);
    const mangas = document.select(this.popularMangaSelector()).map((e) => this.popularMangaFromElement(e));
    const nextSel = this.popularMangaNextPageSelector();
    const hasNextPage = nextSel !== null && !document.select(nextSel).isEmpty();
    return new MangasPage(mangas, hasNextPage);
  }

  protected override latestUpdatesParse(response: Response): MangasPage {
    const document = this.asJsoup(response);
    const mangas = document.select(this.latestUpdatesSelector()).map((e) => this.latestUpdatesFromElement(e));
    const nextSel = this.latestUpdatesNextPageSelector();
    const hasNextPage = nextSel !== null && !document.select(nextSel).isEmpty();
    return new MangasPage(mangas, hasNextPage);
  }

  protected override searchMangaParse(response: Response): MangasPage {
    const document = this.asJsoup(response);
    const mangas = document.select(this.searchMangaSelector()).map((e) => this.searchMangaFromElement(e));
    const nextSel = this.searchMangaNextPageSelector();
    const hasNextPage = nextSel !== null && !document.select(nextSel).isEmpty();
    return new MangasPage(mangas, hasNextPage);
  }

  protected mangaDetailsParseDocument(document: Document): SManga {
    return nie("mangaDetailsParse(Document)");
  }
  protected override mangaDetailsParse(response: Response): SManga {
    return this.mangaDetailsParseDocument(this.asJsoup(response));
  }

  protected override chapterListParse(response: Response): SChapter[] {
    return this.asJsoup(response)
      .select(this.chapterListSelector())
      .map((e) => this.chapterFromElement(e));
  }

  protected pageListParseDocument(document: Document): Page[] {
    return nie("pageListParse(Document)");
  }
  protected override pageListParse(response: Response): Page[] {
    return this.pageListParseDocument(this.asJsoup(response));
  }

  protected imageUrlParseDocument(document: Document): string {
    return nie("imageUrlParse(Document)");
  }
  protected override imageUrlParse(response: Response): string {
    return this.imageUrlParseDocument(this.asJsoup(response));
  }
}

export { GET, POST };
