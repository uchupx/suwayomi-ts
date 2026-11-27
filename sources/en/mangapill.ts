/**
 * Port of eu.kanade.tachiyomi.extension.en.mangapill.MangaPill v1.4.8
 * (en.mangapill, decompiled via scripts/extport; work/en__mangapill/).
 *
 * Deviations from the Kotlin (BRIEF rule 5):
 *  - client = NetworkHelper.getCloudflareClient() -> plain network client.
 *    If the site starts serving 403/503 challenges, hang a FlareSolverr/
 *    Playwright interceptor on this.client instead — Suwayomi solves CF
 *    host-side too, never inside the source.
 *  - Kotlin UriPartFilter(vals: Pair[]) -> SelectFilter whose values carry
 *    {value, displayName}; toUriPart indexes state as before.
 */
import { GET, Headers } from "../../sdk/network.ts";
import type { Request, Response } from "../../sdk/network.ts";
import type { Document, Element } from "../../sdk/jsoup.ts";
import {
  FilterList,
  GroupFilter,
  HeaderFilter,
  Page,
  SChapter,
  SelectFilter,
  SeparatorFilter,
  SManga,
  TriStateFilter,
} from "../../sdk/models.ts";
import { ParsedHttpSource } from "../../sdk/source.ts";

const GENRES = [
  "Action", "Adventure", "Cars", "Comedy", "Dementia", "Demons", "Drama", "Ecchi",
  "Fantasy", "Game", "Harem", "Hentai", "Historical", "Horror", "Josei", "Kids",
  "Magic", "Martial Arts", "Mecha", "Military", "Music", "Mystery", "Parody",
  "Police", "Psychological", "Romance", "Samurai", "School", "Sci-Fi", "Seinen",
  "Shoujo", "Shoujo Ai", "Shounen", "Shounen Ai", "Slice of Life", "Space",
  "Sports", "Super Power", "Supernatural", "Thriller", "Vampire", "Yaoi", "Yuri",
];

class UriPartFilter extends SelectFilter {
  constructor(
    name: string,
    parts: [string, string][],
  ) {
    super(
      name,
      parts.map(([, v]) => v),
      parts.map(([d]) => d),
      0,
    );
  }
  toUriPart(): string {
    const entry = this.values[this.state ?? 0] as { value: string } | undefined;
    return entry?.value ?? "";
  }
}

export default class MangaPill extends ParsedHttpSource {
  readonly name = "MangaPill";
  readonly lang = "en";
  readonly baseUrl = "https://mangapill.com";
  override supportsLatest = true;

  protected override headersBuilder(): Headers {
    return super.headersBuilder().set("referer", `${this.baseUrl}/`);
  }

  override getFilterList(): FilterList {
    return new FilterList(
      new HeaderFilter("NOTE: Ignored if using text search!"),
      new SeparatorFilter(),
      new UriPartFilter("Status", [
        ["All", ""],
        ["Publishing", "publishing"],
        ["Finished", "finished"],
        ["On Hiatus", "on hiatus"],
        ["Discontinued", "discontinued"],
        ["Not yet Published", "not yet published"],
      ]),
      new UriPartFilter("Type", [
        ["All", ""],
        ["Manga", "manga"],
        ["Novel", "novel"],
        ["One-Shot", "one-shot"],
        ["Doujinshi", "doujinshi"],
        ["Manhwa", "manhwa"],
        ["Manhua", "manhua"],
        ["Oel", "oel"],
      ]),
      new GroupFilter(
        "Genres",
        GENRES.map((g) => new TriStateFilter(g, g)),
      ),
    );
  }

  private parseStatus(status: string): number {
    const s = status.toLowerCase();
    if (s.includes("publishing")) return 1;
    if (s.includes("finished")) return 2;
    return 0;
  }

  // ---- popular == latest request/selector; fromElement differs for search

  protected override latestUpdatesRequest(_page: number): Request {
    return GET(`${this.baseUrl}/chapters`, this.headers);
  }
  protected override popularMangaRequest(page: number): Request {
    return this.latestUpdatesRequest(page);
  }

  protected override latestUpdatesSelector(): string {
    return ".grid > div:not([class])";
  }
  protected override popularMangaSelector(): string {
    return this.latestUpdatesSelector();
  }
  protected override searchMangaSelector(): string {
    return this.latestUpdatesSelector();
  }

  protected override latestUpdatesFromElement(element: Element): SManga {
    const manga = SManga.create();
    manga.thumbnail_url = element.selectFirst("img")!.attr("data-src");
    manga.setUrlWithoutDomain(element.selectFirst("a[href^='/manga/']")!.attr("href"));
    manga.title = element.selectFirst("a:not(:first-child) > div")?.text() ?? "";
    return manga;
  }

  protected override popularMangaFromElement(element: Element): SManga {
    return this.latestUpdatesFromElement(element);
  }

  protected override searchMangaFromElement(element: Element): SManga {
    const manga = SManga.create();
    manga.thumbnail_url = element.selectFirst("img")!.attr("data-src");
    manga.setUrlWithoutDomain(element.selectFirst("a")!.attr("href"));
    manga.title = element.selectFirst("div[class] > a")?.text() ?? "";
    return manga;
  }

  protected override popularMangaNextPageSelector(): null {
    return null;
  }
  protected override latestUpdatesNextPageSelector(): null {
    return null;
  }
  protected override searchMangaNextPageSelector(): string {
    return "a.btn.btn-sm";
  }

  protected override searchMangaRequest(page: number, query: string, filters: FilterList): Request {
    const url = new URL(`${this.baseUrl}/search`);
    url.searchParams.set("page", String(page));
    url.searchParams.set("q", query);
    for (const filter of filters) {
      if (filter instanceof GroupFilter) {
        for (const genre of filter.state as TriStateFilter[]) {
          if (genre.state === TriStateFilter.STATE_INCLUDE) url.searchParams.append("genre", genre.value);
        }
      } else if (filter instanceof UriPartFilter) {
        if (filter.name === "Status") url.searchParams.set("status", filter.toUriPart());
        else url.searchParams.set("type", filter.toUriPart());
      }
    }
    return GET(url.href, this.headers);
  }

  // Kotlin ParsedHttpSource maps the selector loop for search too, but the
  // upstream dex routes searchParse through the plain search selector, which
  // equals popular's; MangasPage assembly stays on the SDK default.

  protected override mangaDetailsParseDocument(document: Document): SManga {
    const manga = SManga.create();
    manga.author = "";
    manga.artist = "";
    manga.genre = document
      .select("a[href*=genre]")
      .map((e) => e.text())
      .join(", ");
    manga.status = this.parseStatus(
      document.select("div.container > div:first-child > div:last-child > div:nth-child(3) > div:nth-child(2) > div").text(),
    );
    manga.description = document
      .select("div.container > div:first-child > div:last-child > div:nth-child(2) > p")
      .text();
    manga.thumbnail_url = document
      .select("div.container > div:first-child > div:first-child > img")
      .first()!
      .attr("data-src");
    return manga;
  }

  protected override chapterListSelector(): string {
    return "#chapters > div > a";
  }

  protected override chapterFromElement(element: Element): SChapter {
    const chapter = SChapter.create();
    chapter.setUrlWithoutDomain(element.attr("href"));
    chapter.name = element.text();
    chapter.date_upload = 0;
    return chapter;
  }

  protected override pageListParseDocument(document: Document): Page[] {
    const pages: Page[] = [];
    document.select("picture img").each((e, index) => {
      pages.push(new Page(index, "", e.attr("data-src")));
    });
    return pages;
  }

  protected override imageUrlParseDocument(_document: Document): string {
    return "";
  }
}
