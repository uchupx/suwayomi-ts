import { DEFAULT_USER_AGENT, ParsedHttpSource } from "../../sdk/source.ts";
import { Headers, GET } from "../../sdk/network.ts";
import { Page, SelectFilter, FilterList, SManga, SChapter, MANGA_STATUS } from "../../sdk/models.ts";
import type { Response } from "../../sdk/network.ts";
import type { Document, Element } from "../../sdk/jsoup.ts";

/**
 * Port of keiyoushi id.komiku v1.6.4 (Komiku.kt + Filters.kt, upstream
 * https://github.com/keiyoushi/extensions-source/src/id/komiku).
 *
 * Deviations (BRIEF rule 5):
 * - KeiSource -> ParsedHttpSource: `fetchMangaUpdate` (one doc for details +
 *   chapters) splits into mangaDetailsParse/chapterListParse, i.e. two fetches
 *   where upstream does one. Same parsing otherwise.
 * - headersInterceptor ported as plain header building (no X-Requested-With is
 *   ever set here; image Referer set in imageUrlRequest instead).
 * - `mangaListParse` hasNextPage = span[hx-get] || >= 10 mangas: reproduced in
 *   popularMangaParse override, not via nextPageSelector alone.
 * - Date zone Asia/Jakarta hardcoded (+07:00) instead of java TimeZone.
 */

const API = "https://api.komiku.org";

const typeList: [string, string][] = [["Semua", ""], ["Manga", "manga"], ["Manhua", "manhua"], ["Manhwa", "manhwa"]];
const orderList: [string, string][] = [
  ["Chapter Terbaru", "modified"],
  ["Komik Terbaru", "date"],
  ["Peringkat", "meta_value_num"],
  ["Acak", "rand"],
];
const statusList: [string, string][] = [["Semua", ""], ["Ongoing", "ongoing"], ["Tamat", "end"]];
const genreList: [string, string][] = [
  ["Semua", ""], ["Academy", "academy"], ["Action", "action"], ["Adaptation", "adaptation"], ["Adult", "adult"],
  ["Adventure", "adventure"], ["apocalypse", "apocalypse"], ["Beasts", "beasts"], ["Blacksmith", "blacksmith"],
  ["Comedy", "comedy"], ["Comic", "comic"], ["Cooking", "cooking"], ["Crime", "crime"], ["Crossdressing", "crossdressing"],
  ["Dark Fantasy", "dark-fantasy"], ["Demons", "demons"], ["Doujinshi", "doujinshi"], ["Drama", "drama"], ["Ecchi", "ecchi"],
  ["Entertainment", "entertainment"], ["Fantasy", "fantasy"], ["Game", "game"], ["Gender Bender", "gender-bender"],
  ["Genderswap", "genderswap"], ["Genius", "genius"], ["Ghosts", "ghosts"], ["Gore", "gore"], ["Gyaru", "gyaru"],
  ["Harem", "harem"], ["Hentai", "hentai"], ["Historical", "historical"], ["Horror", "horror"], ["Isekai", "isekai"],
  ["Josei", "josei"], ["Knight", "knight"], ["Long Strip", "long-strip"], ["Magic", "magic"], ["Magical Girls", "magical-girls"],
  ["Manga", "manga"], ["Mangatoon", "mangatoon"], ["Manhwa", "manhwa"], ["Martial Art", "martial-art"], ["Martial Arts", "martial-arts"],
  ["Mature", "mature"], ["MC Rebirth", "mc-rebirth"], ["Mecha", "mecha"], ["Medical", "medical"], ["Military", "military"],
  ["Monster", "monster"], ["Monster girls", "monster-girls"], ["Monsters", "monsters"], ["Murim", "murim"], ["Music", "music"],
  ["Mystery", "mystery"], ["Office Workers", "office-workers"], ["One Shot", "one-shot"], ["Oneshot", "oneshot"], ["Police", "police"],
  ["Psychological", "psychological"], ["Regression", "regression"], ["Reincarnation", "reincarnation"], ["Revenge", "revenge"],
  ["Romance", "romance"], ["School", "school"], ["School life", "school-life"], ["Sci-fi", "sci-fi"], ["Seinen", "seinen"],
  ["Sexual Violence", "sexual-violence"], ["Shotacon", "shotacon"], ["Shoujo", "shoujo"], ["Shoujo Ai", "shoujo-ai"],
  ["Shoujo(G)", "shoujog"], ["Shounen", "shounen"], ["Shounen Ai", "shounen-ai"], ["Slice of Life", "slice-of-life"],
  ["Slow Life", "slow-life"], ["Smut", "smut"], ["Sport", "sport"], ["Sports", "sports"], ["Strategy", "strategy"],
  ["Super Power", "super-power"], ["Supernatural", "supernatural"], ["Survival", "survival"], ["Sword Fight", "sword-fight"],
  ["Sword Master", "sword-master"], ["Swormanship", "swormanship"], ["System", "system"], ["Thriller", "thriller"],
  ["Tragedy", "tragedy"], ["Trauma", "trauma"], ["Vampire", "vampire"], ["Villainess", "villainess"], ["Violence", "violence"],
  ["Web Comic", "web-comic"], ["Webtoon", "webtoon"], ["Webtoons", "webtoons"], ["Xianxia", "xianxia"], ["Xuanhuan", "xuanhuan"],
  ["Yuri", "yuri"],
];

function uriPartFilter(name: string, _param: string, list: [string, string][]): SelectFilter {
  return new SelectFilter(name, list.map(([, v]) => v), list.map(([d]) => d), 0);
}

export default class Komiku extends ParsedHttpSource {
  readonly name = "Komiku";
  readonly lang = "id";
  readonly baseUrl = "https://komiku.org";

  protected override headersBuilder(): Headers {
    return new Headers({
      "user-agent": DEFAULT_USER_AGENT,
      "accept-language": "id-ID,id;q=0.9,en-US;q=0.8,en;q=0.7",
    });
  }

  // ============================== Popular ===============================

  protected override popularMangaRequest(page: number) {
    const path = page > 1 ? `/other/hot/page/${page}/` : "/other/hot/";
    return GET(`${API}${path}?orderby=meta_value_num`, this.headers);
  }

  // =============================== Latest ===============================

  protected override latestUpdatesRequest(page: number) {
    return GET(`${this.mangaApiUrl(page)}?orderby=modified`, this.headers);
  }

  // =============================== Search ===============================

  protected override searchMangaRequest(page: number, query: string, filters: FilterList) {
    const url = new URL(this.mangaApiUrl(page));
    if (query !== "") url.searchParams.set("s", query);
    const list = [...filters];
    addSelect(url, list, 0, "tipe", typeList); // Type
    addSelect(url, list, 1, "orderby", orderList); // Order
    addSelect(url, list, 2, "genre", genreList); // Genre1
    addSelect(url, list, 3, "genre2", genreList); // Genre2
    addSelect(url, list, 4, "statusmanga", statusList); // Status
    return GET(url.toString(), this.headers);
  }

  private mangaApiUrl(page: number): string {
    return page > 1 ? `${API}/manga/page/${page}/` : `${API}/manga/`;
  }

  // ======================= Details and Chapters ==========================

  protected override chapterListRequest(manga: SManga) {
    return GET(this.baseUrl + manga.url, this.headers);
  }

  private parseDetails(doc: Document, manga: SManga): SManga {
    let description = "";
    const sinopsis = doc.selectFirst("#Sinopsis > p, p.desc[itemprop=description]")?.text();
    if (sinopsis) description += sinopsis;
    const alt = doc
      .selectFirst("table.inftable tr:contains(Judul Indonesia) td + td, table.inftable tr:contains(Judul Alternatif) td + td")
      ?.text();
    if (alt) {
      if (description !== "") description += "\n\n";
      description += `Judul Alternatif: ${alt}`;
    }
    manga.description = description.trim() === "" ? null : description.trim();
    manga.author = doc.selectFirst("table.inftable td:contains(Pengarang)+td, table.inftable td:contains(Komikus)+td, table.inftable td:contains(Author)+td")?.text() ?? null;
    const genre = doc.select("ul.genre li.genre a span").map((e) => e.text()).join(",");
    manga.genre = genre === "" ? null : genre;
    manga.status = parseStatus(doc.selectFirst("table.inftable tr > td:contains(Status) + td")?.text());
    manga.thumbnail_url = removeQuery(doc.selectFirst("div.ims > img, img[itemprop=image]")?.attr("abs:src") ?? null);
    manga.initialized = true;
    return manga;
  }

  protected override mangaDetailsParseDocument(doc: Document): SManga {
    return this.parseDetails(doc, SManga.create());
  }

  protected override chapterFromElement(element: Element): SChapter {
    const chapter = SChapter.create();
    const a = element.selectFirst("a")!;
    chapter.setUrlWithoutDomain(a.attr("abs:href"));
    chapter.name = a.text();
    const timeStamp = element.selectFirst("td.tanggalseries")?.text() ?? "";
    chapter.date_upload = timeStamp.includes("lalu") ? parseRelativeDate(timeStamp.trim()) : parseDate(timeStamp);
    return chapter;
  }

  protected override chapterListSelector(): string {
    return "#Daftar_Chapter tr:has(td.judulseries)";
  }

  // ================================ List ================================

  protected override popularMangaSelector(): string {
    return "div.bge";
  }

  protected override popularMangaFromElement(element: Element): SManga {
    const manga = SManga.create();
    manga.title = element.selectFirst("h3")!.text();
    manga.setUrlWithoutDomain(element.selectFirst("a:has(h3)")!.attr("abs:href"));
    manga.thumbnail_url = removeQuery(element.selectFirst("img")?.attr("abs:src") ?? null);
    return manga;
  }

  protected override popularMangaParse(response: Response) {
    const doc = this.asJsoup(response);
    const mangas = doc.select(this.popularMangaSelector()).map((e) => this.popularMangaFromElement(e));
    const hasNextPage = doc.selectFirst("span[hx-get]") !== null || mangas.length >= 10;
    return { mangas, hasNextPage };
  }

  protected override latestUpdatesParse(response: Response) {
    return this.popularMangaParse(response);
  }

  // Upstream reuses mangaListParse for search too; the selector-loop default
  // would demand searchMangaSelector, which this source has none of.
  protected override searchMangaParse(response: Response) {
    return this.popularMangaParse(response);
  }

  // =============================== Pages ================================

  protected override pageListParse(response: Response): Page[] {
    return this.pageListParseImages(this.asJsoup(response), response.request.url);
  }

  private pageListParseImages(doc: Document, chapterUrl: string): Page[] {
    const imgs = doc.select("#Baca_Komik img[data-src]").filter((e) => !e.attr("data-src").includes("komiku-promosi"));
    return imgs.map((e, i) => new Page(i, chapterUrl, e.attr("abs:data-src")));
  }

  protected override imageUrlRequest(page: Page) {
    const headers = new Headers({ ...Object.fromEntries(this.headers.entries()), referer: page.url });
    return GET(page.imageUrl!, headers);
  }

  // ============================== Filters ===============================

  override getFilterList(): FilterList {
    return new FilterList(
      uriPartFilter("Tipe", "tipe", typeList),
      uriPartFilter("Order", "orderby", orderList),
      uriPartFilter("Genre 1", "genre", genreList),
      uriPartFilter("Genre 2", "genre2", genreList),
      uriPartFilter("Status", "statusmanga", statusList),
    );
  }
}

function addSelect(url: URL, filters: unknown[], idx: number, param: string, list: [string, string][]): void {
  const f = filters[idx] as SelectFilter | undefined;
  const value = f ? list[(f.state as number) ?? 0]?.[1] : "";
  if (value) url.searchParams.set(param, value);
}

function removeQuery(url: string | null): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    u.search = "";
    return u.toString();
  } catch {
    return url;
  }
}

function parseStatus(status: string | undefined | null): number {
  if (status === undefined || status === null) return MANGA_STATUS.UNKNOWN;
  const s = status.toLowerCase();
  if (s.includes("ongoing") || s.includes("on going")) return MANGA_STATUS.ONGOING;
  if (s.includes("end") || s.includes("completed") || s.includes("tamat")) return MANGA_STATUS.COMPLETED;
  return MANGA_STATUS.UNKNOWN;
}

/** DateTimeFormatter "dd/MM/yyyy" @ Asia/Jakarta. */
function parseDate(text: string): number {
  const m = text.match(/(\d{2})\/(\d{2})\/(\d{4})/);
  if (!m) return 0;
  return Date.UTC(Number(m[3]), Number(m[2]) - 1, Number(m[1])) - 7 * 3600_000;
}

function parseRelativeDate(date: string): number {
  const parts = date.replace(/ lalu$/, "s").replace(/s$/, "").split(" ");
  if (parts.length < 2) return 0;
  const amount = Number(parts[0]);
  if (!Number.isFinite(amount)) return 0;
  const units: Record<string, number> = {
    detik: 1_000,
    menit: 60_000,
    jam: 3600_000,
    hari: 24 * 3600_000,
    minggu: 7 * 24 * 3600_000,
    bulan: 30 * 24 * 3600_000,
    tahun: 365 * 24 * 3600_000,
  };
  return Date.now() - amount * (units[parts[1]!] ?? 0);
}
