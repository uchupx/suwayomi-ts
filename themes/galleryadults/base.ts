/**
 * Port of keiyoushi lib-multisrc/galleryadults GalleryAdults.kt (@ main).
 *
 * Upstream extends KeiSource (list API: getPopularMangaList / parsePopularManga /
 * getMangaUpdate); this SDK is the classic Mihon HttpSource contract, so the list
 * methods map onto request/parse pairs. What survives 1:1 keeps its Kotlin name
 * (popularMangaSelector, parseMangaDetails, pageRequestForm, …).
 *
 * Deviations from the Kotlin (BRIEF.md rule 5):
 *  - ConfigurableSource: `shortTitle` is read from sdk/prefs (settings/source_<id>.json,
 *    key pref_short_title, default false). setupPreferenceScreen has no host equivalent.
 *  - fetchFilterData()/getFilterList(data) is async upstream; getFilterList() is sync
 *    here, so the popular-tags GenresFilter is not built. Tag filtering goes through the
 *    search box instead — buildQueryString already speaks "+tag1,+tag2" AND syntax.
 *  - suspend pageListParse -> async pageListParseDocument; getPageList is overridden to
 *    await it, because the "load remaining thumbnails" POST cannot happen in a sync parse.
 *  - getMangaUpdate(manga, chapters, fetchDetails, fetchChapters) returned manga+chapters
 *    from one document; the SDK contract asks for them separately, so a manga is fetched
 *    twice (details, then chapters).
 *  - getMangaByUrl(url) (deep-link a gallery from an arbitrary URL) has no SDK contract.
 *  - SChapter.scanlators is a List upstream; the SDK model has one string -> joined ", ".
 *  - Element.data() of a <script> (jsoup) -> the adapter's html() of that element.
 *  - DateTimeFormatter `dateFormat` (sites with an explicit upload-date pattern) is not
 *    ported; toDate covers ISO plus the relative/"ago" word sets.
 *  - okhttp HttpUrl builders -> withQuery()/encodeQuery() with the same QUERY_ENCODE_SET,
 *    so '+', ',' and ':' stay literal while a space becomes %20.
 */
import { GET, POST, formBody } from "../../sdk/network.ts";
import type { Headers, RequestBody, Response } from "../../sdk/network.ts";
import type { Document, Element, Elements } from "../../sdk/jsoup.ts";
import {
  Filter,
  FilterList,
  HeaderFilter,
  MANGA_STATUS,
  MangasPage,
  Page,
  SManga,
  SChapter,
  SeparatorFilter,
  UPDATE_STRATEGY,
} from "../../sdk/models.ts";
import { HttpSource } from "../../sdk/source.ts";
import { sourcePreferences } from "../../sdk/prefs.ts";
import type { SourcePreferences } from "../../sdk/prefs.ts";
import {
  addPageUri,
  encodeQuery,
  imgAttr,
  LANGUAGE_MULTI,
  LANGUAGE_SPEECHLESS,
  regexExcludeTerm,
  thumbnailToFull,
  toBinary,
  toDate,
  withQuery,
} from "./utils.ts";
import {
  AdvancedTextFilter,
  ArtistsFilter,
  CategoryFilters,
  CharactersFilter,
  FavoriteFilter,
  GroupsFilter,
  ParodiesFilter,
  RandomEntryFilter,
  SearchFlagFilter,
  SortOrderFilter,
  SpeechlessFilter,
  TagsFilter,
} from "./filters.ts";

type FilterCtor<T> = abstract new (...args: never[]) => T;

/** keiyoushi utils.firstInstanceOrNull / filterIsInstance over a FilterList. */
export function pickFilter<T extends Filter<unknown>>(
  filters: Iterable<Filter<unknown>>,
  ctor: FilterCtor<T>,
): T | undefined {
  for (const f of filters) if (f instanceof ctor) return f;
  return undefined;
}

export function pickFilters<T extends Filter<unknown>>(
  filters: Iterable<Filter<unknown>>,
  ctor: FilterCtor<T>,
): T[] {
  return [...filters].filter((f): f is T => f instanceof ctor);
}

export abstract class GalleryAdults extends HttpSource {
  protected mangaLang: string = LANGUAGE_MULTI;

  protected mangaTitleSelector = ".caption";
  protected popularMangaSelector(): string {
    return "div.thumb";
  }
  protected popularMangaNextPageSelector(): string | null {
    return ".pagination li.active + li:not(.disabled), a[rel='next']";
  }

  protected idPrefixUri = "gallery";
  protected pageUri = "g";
  protected favoritePath = "user/fav_pags.php";
  protected basicSearchKey = "q";
  protected intermediateSearchKey = "key";
  protected advancedSearchKey = "key";
  protected advancedSearchUri = "advsearch";
  protected searchPopularPath = "popular";
  protected useIntermediateSearch = false;
  protected supportAdvancedSearch = false;
  protected supportSpeechless = false;
  protected parsingImagePageByPage = false;

  protected mangaDetailInfoSelector = ".gallery_top";
  protected thumbnailSelector = ".gallery_thumb";
  protected serverPrefix = "m";
  protected pagesRequest = "inc/thumbs_loader.php";
  protected galleryIdSelector = "gallery_id";
  protected loadIdSelector = "load_id";
  protected loadDirSelector = "load_dir";
  protected totalPagesSelector = "load_pages";
  protected serverSelector = "load_server";

  private _xhrHeaders?: Headers;
  protected get xhrHeaders(): Headers {
    return (this._xhrHeaders ??= this.headers.clone().set("x-requested-with", "XMLHttpRequest"));
  }

  private _prefs?: SourcePreferences;
  protected get preferences(): SourcePreferences {
    return (this._prefs ??= sourcePreferences(this.id));
  }

  private get shortTitle(): boolean {
    return this.preferences.getBoolean("pref_short_title", false);
  }

  // ---- list-element mapping (Kotlin Element.* extension functions)

  protected mangaFullTitle(el: Element, selector: string): string | null {
    return el.selectFirst(selector)?.text() ?? null;
  }

  protected shortenTitle(title: string): string {
    return title.replace(/(\[[^]]*]|[({][^)}]*[)}])/g, "").trim();
  }

  protected mangaTitle(el: Element, selector: string = this.mangaTitleSelector): string | null {
    const full = this.mangaFullTitle(el, selector);
    return full && this.shortTitle ? this.shortenTitle(full) : full;
  }

  protected mangaUrl(el: Element): string | null {
    return el.selectFirst(".inner_thumb a")?.attr("abs:href") ?? null;
  }

  protected mangaThumbnail(el: Element): string | null {
    const img = el.selectFirst(".inner_thumb img");
    return img ? imgAttr(img) : null;
  }

  protected mangaLangOf(_el: Element): string {
    return this.mangaLang;
  }

  // ---- popular / latest

  protected get popularMangaUrl(): string {
    let url = `${this.baseUrl}/`;
    if (this.mangaLang.length) url += `language/${this.mangaLang}/`;
    if (this.supportsLatest) url += "popular";
    return url;
  }

  protected get latestUpdatesUrl(): string {
    let url = `${this.baseUrl}/`;
    if (this.mangaLang.length) url += `language/${this.mangaLang}`;
    return url;
  }

  protected fetchPage(url: string): Promise<Response> {
    return this.awaitSuccess(GET(url, this.headers));
  }

  protected popularMangaFromElement(el: Element): SManga {
    const manga = SManga.create();
    manga.title = this.mangaTitle(el) ?? "";
    manga.setUrlWithoutDomain(this.mangaUrl(el) ?? "");
    manga.thumbnail_url = this.mangaThumbnail(el);
    return manga;
  }

  protected parseMangaList(document: Document, selector: string, nextPage: string | null): MangasPage {
    const mangas = document.select(selector).map((el) => this.popularMangaFromElement(el));
    return new MangasPage(mangas, nextPage !== null && !document.select(nextPage).isEmpty());
  }

  override async getPopularManga(page: number): Promise<MangasPage> {
    const document = this.asJsoup(await this.fetchPage(addPageUri(this.popularMangaUrl, page)));
    return this.parseMangaList(document, this.popularMangaSelector(), this.popularMangaNextPageSelector());
  }

  override async getLatestUpdates(page: number): Promise<MangasPage> {
    const document = this.asJsoup(await this.fetchPage(addPageUri(this.latestUpdatesUrl, page)));
    return this.parseMangaList(document, this.popularMangaSelector(), this.popularMangaNextPageSelector());
  }

  // ---- search

  protected get useBasicSearch(): boolean {
    return !this.useIntermediateSearch;
  }

  /** Browsing one tag's catalog page. */
  protected tagBrowsingSearchUrl(filters: FilterList): string {
    const sort = pickFilter(filters, SortOrderFilter);
    const tag = this.selectedGenres(filters)[0] ?? "";
    let url = `${this.baseUrl}/tag/${encodeQuery(tag)}`;
    if (sort?.state === 0 && this.searchPopularPath) url += `/${this.searchPopularPath}`;
    return url;
  }

  protected speechlessFilterSearchUrl(filters: FilterList): string {
    const sort = pickFilter(filters, SortOrderFilter);
    let url = `${this.baseUrl}/language/${LANGUAGE_SPEECHLESS}`;
    if (sort?.state === 0 && this.searchPopularPath) url += `/${this.searchPopularPath}`;
    return url;
  }

  /**
   * Convert space( ) typed in the search box into plus(+) in the URL, then:
   *  - plus(+) searches for an exact match
   *  - comma(, ) separates terms, as an AND condition
   */
  protected buildQueryString(tags: string[], query: string): string {
    return [...tags, query]
      .map((s) => s.trim())
      .filter((s) => s.length)
      .map((s) => s.replace(/(?<!,)\s+/g, "+").replace(/ /g, ""))
      .join(",");
  }

  protected basicSearchUrl(_page: number, query: string, filters: FilterList): string {
    const sort = pickFilter(filters, SortOrderFilter);
    const params: [string, string][] = [[this.basicSearchKey, this.buildQueryString(this.selectedGenres(filters), query)]];
    if (sort?.state === 0) params.push(["sort", "popular"]);
    return withQuery(`${this.baseUrl}/search/`, params);
  }

  protected intermediateSearchUrl(_page: number, query: string, filters: FilterList): string {
    const params = this.searchFlagParams(filters);
    params.push([this.intermediateSearchKey, this.buildQueryString(this.selectedGenres(filters), query)]);
    return withQuery(`${this.baseUrl}/search/`, params);
  }

  protected advancedSearchUrl(_page: number, query: string, filters: FilterList): string {
    const params = this.searchFlagParams(filters);
    // Build this query string: +tag:"bat+man"+-tag:"cat"+artist:"Joe"...
    const keys = this.selectedGenres(filters).map((tag) => `%2Btag:"${tag}"`);
    for (const filter of pickFilters(filters, AdvancedTextFilter)) {
      const kind =
        filter instanceof TagsFilter ? "tag"
        : filter instanceof ParodiesFilter ? "parody"
        : filter instanceof ArtistsFilter ? "artist"
        : filter instanceof CharactersFilter ? "character"
        : filter instanceof GroupsFilter ? "group"
        : null;
      if (!kind) continue;
      const text = String(filter.state ?? "").trim();
      if (!text) continue;
      for (const term of text.replace(/(?<!,)\s+/g, "+").replace(/ /g, "").split(",")) {
        const m = regexExcludeTerm.exec(term);
        if (m?.[2]) keys.push(`${m[1] ? "-" : "%2B"}${kind}:"${m[2]}"`);
      }
    }
    params.push([this.advancedSearchKey, keys.join("+")]);
    return withQuery(`${this.baseUrl}/${this.advancedSearchUri}/`, params);
  }

  /** sort/category/language flags shared by the intermediate and advanced search URLs. */
  private searchFlagParams(filters: FilterList): [string, string][] {
    const sort = pickFilter(filters, SortOrderFilter);
    const categories = pickFilter(filters, CategoryFilters);
    const params: [string, string][] = this.getSortOrderURIs().map(
      ([, key], i) => [key, toBinary(sort?.state === i)] as [string, string],
    );
    for (const flag of categories?.flags ?? []) params.push([flag.uri, toBinary(flag.state === true)]);
    for (const [lang, key] of this.getLanguageURIs()) {
      params.push([key, toBinary(this.mangaLang === lang || this.mangaLang === LANGUAGE_MULTI)]);
    }
    return params;
  }

  /** GenresFilter is not built (see header), so selected tags come from the query box. */
  protected selectedGenres(_filters: FilterList): string[] {
    return [];
  }

  protected loginRequired(document: Document, url: string): boolean {
    return url.includes("/login/") && !document.select("input[value=Login]").isEmpty();
  }

  protected searchMangaSelector(): string {
    return this.popularMangaSelector();
  }

  protected searchMangaNextPageSelector(): string | null {
    return this.popularMangaNextPageSelector();
  }

  protected parseSearchManga(response: Response): MangasPage {
    const document = this.asJsoup(response);
    if (this.loginRequired(document, response.request.url)) {
      throw new Error("Log in via WebView to view favorites");
    }
    const nextSel = this.searchMangaNextPageSelector();
    const hasNextPage = nextSel !== null && !document.select(nextSel).isEmpty();
    return new MangasPage(this.searchMangaFromElements(document.select(this.searchMangaSelector()), hasNextPage), hasNextPage);
  }

  protected searchMangaFromElements(elements: Elements, hasNextPage: boolean): SManga[] {
    const unfiltered: { title: string; url: string; thumbnail: string | null; lang: string }[] = [];
    for (const el of elements) {
      const title = this.mangaTitle(el);
      const url = this.mangaUrl(el);
      if (!title || !url) continue;
      unfiltered.push({ title, url, thumbnail: this.mangaThumbnail(el), lang: this.mangaLangOf(el) });
    }

    const results = unfiltered.filter(
      (m) => !this.mangaLang.length || m.lang === LANGUAGE_SPEECHLESS || m.lang === this.mangaLang,
    );
    // keep at least 1 title when the whole page is other languages, else the pager stops
    const kept = results.length || !hasNextPage ? results : unfiltered.slice(0, 1);
    return kept.map((m) => {
      const manga = SManga.create();
      manga.title = m.title;
      manga.setUrlWithoutDomain(m.url);
      manga.thumbnail_url = m.thumbnail;
      return manga;
    });
  }

  override async getSearchManga(page: number, query: string, filters: FilterList): Promise<MangasPage> {
    const id = query.trim();
    if (/^\d+$/.test(id)) return new MangasPage([await this.getMangaById(id)], false);
    if (pickFilter(filters, RandomEntryFilter)?.state === true) {
      return this.randomEntryParse(await this.fetchPage(this.randomEntryUrl));
    }
    if (pickFilter(filters, FavoriteFilter)?.state === true) {
      const request = POST(`${this.baseUrl}/${this.favoritePath}`, formBody({ page: String(page) }), this.xhrHeaders);
      return this.parseSearchManga(await this.awaitSuccess(request));
    }

    const sort = pickFilter(filters, SortOrderFilter);
    const speechless = pickFilter(filters, SpeechlessFilter);
    const advancedFilled = pickFilters(filters, AdvancedTextFilter).some((f) => String(f.state ?? "").trim().length);
    const genres = this.selectedGenres(filters);

    let url: string;
    if (this.supportSpeechless && speechless?.state === true) url = this.speechlessFilterSearchUrl(filters);
    else if (this.supportAdvancedSearch && (advancedFilled || (genres.length > 0 && !query))) url = this.advancedSearchUrl(page, query, filters);
    else if (this.useBasicSearch && genres.length === 1 && !query) url = this.tagBrowsingSearchUrl(filters);
    else if (this.useIntermediateSearch) url = this.intermediateSearchUrl(page, query, filters);
    else if (this.useBasicSearch && (genres.length > 1 || query)) url = this.basicSearchUrl(page, query, filters);
    else if (sort?.state === 1) url = this.latestUpdatesUrl;
    else url = this.popularMangaUrl;

    return this.parseSearchManga(await this.fetchPage(addPageUri(url, page)));
  }

  // ---- details

  protected get randomEntryUrl(): string {
    return `${this.baseUrl}/random/`;
  }

  protected randomEntryParse(response: Response): MangasPage {
    const document = this.asJsoup(response);
    const id = response.request.url.replace(/\/+$/, "").split("/").pop() ?? "";
    const manga = SManga.create();
    manga.title = this.mangaTitle(document, "h1") ?? "";
    manga.setUrlWithoutDomain(`${this.baseUrl}/${this.idPrefixUri}/${id}/`);
    manga.thumbnail_url = this.getCover(document);
    return new MangasPage([manga], false);
  }

  protected async getMangaById(id: string): Promise<SManga> {
    const manga = this.parseMangaDetails(this.asJsoup(await this.fetchPage(`${this.baseUrl}/${this.idPrefixUri}/${id}`)));
    manga.url = `/${this.idPrefixUri}/${id}/`;
    return manga;
  }

  protected getCover(el: Element): string | null {
    const img = el.selectFirst(".cover img");
    return img ? imgAttr(img) : null;
  }

  protected getInfoSelector(_tag: string): string {
    throw new Error("getInfoSelector must be overridden by the site config");
  }

  protected infoTagName(el: Element): string {
    return el.ownText();
  }

  protected getInfoList(el: Element, tag: string): string[] {
    const out: string[] = [];
    for (const a of el.select(this.getInfoSelector(tag))) {
      out.push(this.infoTagName(a));
      out.push(a.select(".split_tag").text().replace(/^\| /, "").trim());
    }
    return out.filter((s) => s.length).sort();
  }

  protected getInfo(el: Element, tag: string): string {
    return this.getInfoList(el, tag).join(",");
  }

  protected getInfoPages(document: Document): string {
    return this.totalPages(document);
  }

  protected getInfoAlternativeTitle(el: Element): string {
    return el.selectFirst("h1 + h2, .subtitle")?.ownText() ?? "";
  }

  protected getInfoFullTitle(el: Element): string | null {
    return this.mangaFullTitle(el, "h1");
  }

  protected getDescription(info: Element, document: Document): string {
    const lines: string[] = [];
    for (const tag of ["Parodies", "Characters", "Groups", "Languages", "Categories", "Category"]) {
      const value = this.getInfo(info, tag);
      if (value) lines.push(`**${tag}**: ${value}`);
    }
    const pages = this.getInfoPages(document);
    if (pages) lines.push(`**Pages**: ${pages}`);
    const alt = this.getInfoAlternativeTitle(info);
    if (alt) lines.push(`**Alternative title**: ${alt}`);
    if (this.shortTitle) {
      const full = this.getInfoFullTitle(info);
      if (full) lines.push(`**Full title**: ${full}`);
    }
    return lines.join("\n\n");
  }

  protected getTime(el: Element): number {
    return toDate(el.selectFirst(".uploaded")?.ownText());
  }

  protected parseMangaDetails(document: Document): SManga {
    const info = document.selectFirst(this.mangaDetailInfoSelector);
    if (!info) throw new Error(`mangaDetails: '${this.mangaDetailInfoSelector}' not found in ${document.location()}`);
    const manga = SManga.create();
    manga.update_strategy = UPDATE_STRATEGY.ONLY_FETCH_ONCE;
    manga.status = MANGA_STATUS.COMPLETED;
    const title = this.mangaTitle(info, "h1");
    if (title) manga.title = title;
    manga.thumbnail_url = this.getCover(info);
    manga.genre = this.getInfoList(info, "Tags").join(",");
    manga.author = this.getInfo(info, "Artists") || this.getInfo(info, "Groups");
    manga.description = this.getDescription(info, document);
    return manga;
  }

  protected parseChapterList(document: Document, url: string): SChapter[] {
    const chapter = SChapter.create();
    chapter.name = "Chapter";
    const info = document.selectFirst(this.mangaDetailInfoSelector);
    chapter.scanlator = info ? this.getInfoList(info, "Groups").join(", ") || null : null;
    chapter.date_upload = this.getTime(document);
    chapter.setUrlWithoutDomain(url);
    return [chapter];
  }

  protected override mangaDetailsParse(response: Response): SManga {
    return this.parseMangaDetails(this.asJsoup(response));
  }

  protected override chapterListParse(response: Response): SChapter[] {
    return this.parseChapterList(this.asJsoup(response), new URL(response.request.url).pathname);
  }

  // ---- pages

  protected inputIdValueOf(el: Element, id: string): string {
    return el.select(`input[id=${id}]`).attr("value");
  }

  protected totalPages(el: Element): string {
    return this.inputIdValueOf(el, this.totalPagesSelector);
  }

  protected galleryId(el: Element): string {
    return this.inputIdValueOf(el, this.galleryIdSelector);
  }

  protected serverNumber(el: Element): string | null {
    const value = this.inputIdValueOf(el, this.serverSelector);
    return value.length ? value : null;
  }

  protected getServer(el: Element): string {
    const number = this.serverNumber(el);
    if (number) return `${this.serverPrefix}${number}.${new URL(this.baseUrl).hostname}`;
    const cover = this.getCover(el);
    if (!cover) throw new Error("getServer: no load_server input and no cover url");
    return new URL(cover).hostname;
  }

  /** Element.parseJson(): the $.parseJSON('…') blob galleries-adults ships inline. */
  protected parseJson(el: Element): string | null {
    const script = el.selectFirst("script:containsData(parseJSON)");
    if (!script) return null;
    const body = script.html();
    const start = body.indexOf("$.parseJSON('");
    if (start < 0) return null;
    const rest = body.slice(start + "$.parseJSON('".length);
    const end = rest.indexOf("');");
    return end < 0 ? null : rest.slice(0, end).trim();
  }

  protected pageRequestForm(document: Document, totalPages: string, loadedPages: number): RequestBody {
    const token = document.select("[name=csrf-token]").attr("content");
    const server = this.serverNumber(document);
    const fields: Record<string, string> = {
      u_id: this.galleryId(document),
      g_id: this.inputIdValueOf(document, this.loadIdSelector),
      img_dir: this.inputIdValueOf(document, this.loadDirSelector),
      visible_pages: String(loadedPages),
      total_pages: totalPages,
      type: "2", // 1 would be "more", 2 is "all remaining"
    };
    if (token.length) fields._token = token;
    if (server) fields.server = server;
    return formBody(fields);
  }

  override async getPageList(chapter: SChapter): Promise<Page[]> {
    return this.pageListParseDocument(this.asJsoup(await this.fetchPage(this.baseUrl + chapter.url)));
  }

  protected async pageListParseDocument(document: Document): Promise<Page[]> {
    const json = this.parseJson(document);
    if (!json) return this.pageListParseAlternative(document);

    const loadDir = this.inputIdValueOf(document, this.loadDirSelector);
    const loadId = this.inputIdValueOf(document, this.loadIdSelector);
    const pageUrl = `${this.baseUrl}/${this.pageUri}/${this.galleryId(document)}`;
    const imagesUri = `https://${this.getServer(document)}/${loadDir}/${loadId}`;

    let images: Record<string, string>;
    try {
      images = JSON.parse(json) as Record<string, string>;
    } catch {
      return this.pageListParseAlternative(document);
    }
    return Object.entries(images)
      .map(([key, value]) => {
        const index = Number(key);
        const ext = value.replace(/"/g, "").split(",")[0];
        return new Page(index, `${pageUrl}/${index}/`, `${imagesUri}/${key}.${imageExt(ext)}`);
      })
      .sort((a, b) => a.index - b.index);
  }

  /**
   * Either load every thumbnail and turn it into a full image URL, or
   * (parsingImagePageByPage) list page URLs and parse each image separately.
   */
  protected async pageListParseAlternative(document: Document): Promise<Page[]> {
    const totalPages = this.totalPages(document);
    const total = Number(totalPages) || 0;
    const pageUrl = `${this.baseUrl}/${this.pageUri}/${this.galleryId(document)}`;

    if (this.parsingImagePageByPage && total) {
      return Array.from({ length: total }, (_, i) => new Page(i + 1, `${pageUrl}/${i + 1}/`));
    }

    const thumbs = (el: Element): string[] =>
      el.select(`${this.thumbnailSelector} a`)
        .map((a) => a.selectFirst("img"))
        .filter((img): img is Element => img !== null)
        .map(imgAttr);

    const urls = thumbs(document);
    if (total > urls.length) {
      const request = POST(
        `${this.baseUrl}/${this.pagesRequest}`,
        this.pageRequestForm(document, totalPages, urls.length),
        this.xhrHeaders,
      );
      const more = thumbs(this.asJsoup(await this.awaitSuccess(request)));
      if (!more.length) return this.pageListParseDummy(document);
      urls.push(...more);
    }
    return urls.map((url, i) => new Page(i, "", thumbnailToFull(url)));
  }

  /** Generate every image from `totalPages`; they are supposed to be sequential. */
  protected pageListParseDummy(document: Document): Page[] {
    const loadDir = this.inputIdValueOf(document, this.loadDirSelector);
    const loadId = this.inputIdValueOf(document, this.loadIdSelector);
    const imagesUri = `https://${this.getServer(document)}/${loadDir}/${loadId}`;

    const thumbUrls = document.select(`${this.thumbnailSelector} img`).map((img) => imgAttr(img));
    const total = Number(this.totalPages(document)) || 0;
    if (total > thumbUrls.length) {
      const ext = (thumbUrls[0] ?? "").split(".").pop() ?? "jpg";
      for (let i = thumbUrls.length + 1; i <= total; i++) thumbUrls.push(`${imagesUri}/${i}t.${ext}`);
    }
    return thumbUrls.map((url, i) => new Page(i, "", thumbnailToFull(url)));
  }

  protected override imageUrlParse(response: Response): string {
    return this.imageUrlParseDocument(this.asJsoup(response));
  }

  /** Kotlin GalleryAdults.imageUrlParse(document). */
  protected imageUrlParseDocument(document: Document): string {
    const img = document.selectFirst("img#gimg, img#fimg, img#readerImg");
    return img ? imgAttr(img) : "";
  }

  // ---- filters

  protected getSortOrderURIs(): [string, string][] {
    const base: [string, string][] = [["Popular", "pp"], ["Latest", "lt"]];
    return this.useIntermediateSearch || this.supportAdvancedSearch
      ? [...base, ["Downloads", "dl"], ["Top Rated", "tr"]]
      : base;
  }

  protected getCategoryURIs(): SearchFlagFilter[] {
    return [
      new SearchFlagFilter("Manga", "m"),
      new SearchFlagFilter("Doujinshi", "d"),
      new SearchFlagFilter("Western", "w"),
      new SearchFlagFilter("Image Set", "i"),
      new SearchFlagFilter("Artist CG", "a"),
      new SearchFlagFilter("Game CG", "g"),
    ];
  }

  protected getLanguageURIs(): [string, string][] {
    return [
      ["english", "en"],
      ["japanese", "jp"],
      ["spanish", "es"],
      ["french", "fr"],
      ["korean", "kr"],
      ["german", "de"],
      ["russian", "ru"],
    ];
  }

  override getFilterList(): FilterList {
    const filters: Filter<unknown>[] = [];
    if (this.useIntermediateSearch) {
      filters.push(new HeaderFilter("HINT: Separate search term with comma (,)"));
    }
    filters.push(new SortOrderFilter(this.getSortOrderURIs().map(([label]) => label)));
    if (this.useIntermediateSearch || this.supportAdvancedSearch) {
      filters.push(new SeparatorFilter(), new CategoryFilters(this.getCategoryURIs()));
    }
    if (this.supportAdvancedSearch) {
      filters.push(
        new SeparatorFilter(),
        new HeaderFilter("Advanced filters will ignore query search. Separate terms by comma (,) and precede term with minus (-) to exclude."),
        new TagsFilter(),
        new ParodiesFilter(),
        new ArtistsFilter(),
        new CharactersFilter(),
        new GroupsFilter(),
      );
    }
    filters.push(new SeparatorFilter());
    if (this.supportSpeechless) filters.push(new SpeechlessFilter());
    filters.push(new FavoriteFilter(), new RandomEntryFilter());
    return new FilterList(...filters);
  }
}

/** Kotlin `when (ext) { "p" -> "png", … }` for the parseJSON image codes. */
function imageExt(code: string | undefined): string {
  switch (code) {
    case "p": return "png";
    case "b": return "bmp";
    case "g": return "gif";
    case "w": return "webp";
    default: return "jpg";
  }
}
