import { HttpSource, DEFAULT_USER_AGENT } from "../../sdk/source.ts";
import { Headers, GET } from "../../sdk/network.ts";
import type { Request, Response } from "../../sdk/network.ts";
import { FilterList, MANGA_STATUS, MangasPage, Page, SelectFilter, SManga, SChapter, TextFilter } from "../../sdk/models.ts";

/**
 * Port of keiyoushi id.voratoon (VoraToon.kt + Dto.kt + Filters.kt, upstream
 * https://github.com/keiyoushi/extensions-source/src/id/voratoon @ main).
 *
 * Deviations (BRIEF rule 5):
 * - KeiSource -> HttpSource: Next.js RSC/flight payload parsed with a
 *   balanced-brace JSON extractor instead of keiyoushi extractNextJs().
 * - WebView fallback for chapter images is NOT ported (no player-WebView host
 *   slot here); pages fall back to an error like upstream's IOException.
 * - getFilterList is sync in this SDK, so the upstream async
 *   fetchFilterData()-provided Genre filter is omitted.
 * - Upstream fetchMangaUpdate's single request is split by the SDK contract
 *   into getMangaDetails/getChapterList (two requests per refresh).
 * - id is a literal override: upstream renamed KomikCast -> VoraToon and keeps
 *   972717448578983812 (decompiled v1.4.52 `this.id = 972717448578983812L`),
 *   which is NOT generateId("VoraToon", "id", n) for any small n.
 *
 * Verified live 2026-11-27: popular->details->chapters->pages->image all pass
 *   bun scripts/verify.ts sources/id/voratoon.ts --expect-id 972717448578983812
 * Image CDN (cdn.voratoon.com) hotlink-guards on Referer; imageUrlRequest sends
 * the chapter URL.
 */

interface SeriesItemDto { id: number; data: SeriesData }
interface SeriesData {
  slug?: string | null;
  title: string;
  author?: string | null;
  status?: string | null;
  synopsis?: string | null;
  coverImage?: string | null;
  genres?: { data: { name: string } }[] | null;
}
interface MetaDto { page?: number | null; lastPage?: number | null }
interface BrowseDto { series: SeriesItemDto[]; seriesMeta?: MetaDto | null }
interface ChapterItemDto { data: ChapterData; createdAt?: string | null; updatedAt?: string | null; chapterIndex?: number | null }
interface ChapterData { index?: number | null; title?: string | null; images?: string[] | null }
interface SeriesDetailsDto { series: SeriesItemDto[]; chapters: ChapterItemDto[] }

export default class VoraToon extends HttpSource {
  readonly name = "VoraToon";
  readonly lang = "id";
  readonly baseUrl = "https://voratoon.co";

  private lastDetails: { url: string; dto: SeriesDetailsDto } | null = null;

  override get id(): bigint {
    return 972717448578983812n;
  }

  protected override headersBuilder(): Headers {
    return new Headers({ "user-agent": DEFAULT_USER_AGENT });
  }

  private rscHeaders(): Headers {
    const h = new Headers(this.headers);
    h.set("RSC", "1");
    return h;
  }

  private browseUrl(page: number, extra?: URLSearchParams): string {
    const url = new URL(`${this.baseUrl}/browse`);
    url.searchParams.set("page", String(page));
    if (extra) for (const [k, v] of extra) url.searchParams.set(k, v);
    return url.toString();
  }

  async getPopularManga(page: number): Promise<MangasPage> {
    const q = new URLSearchParams({ sort: "popular" });
    return this.parseSeriesList(this.browseUrl(page, q));
  }

  async getLatestUpdates(page: number): Promise<MangasPage> {
    const q = new URLSearchParams({ sort: "new" });
    return this.parseSeriesList(this.browseUrl(page, q));
  }

  async getSearchManga(page: number, query: string, filters: FilterList): Promise<MangasPage> {
    const q = new URLSearchParams();
    if (query !== "") q.set("q", query);
    const list = [...filters];
    selectParam(q, list, 0, "sort", SORT);
    selectParam(q, list, 1, "status", STATUS);
    selectParam(q, list, 2, "format", FORMAT);
    selectParam(q, list, 3, "type", TYPE);
    selectParam(q, list, 4, "anime", ADAPTATION);
    const min = Number((list[5] as TextFilter | undefined)?.state?.trim() ?? "");
    if (Number.isFinite(min) && min > 0) q.set("min", String(min));
    return this.parseSeriesList(this.browseUrl(page, q));
  }

  private async parseSeriesList(url: string): Promise<MangasPage> {
    const res = await this.awaitSuccess(GET(url, this.rscHeaders()));
    const dto = extractFlight<BrowseDto>(res.text(), ["series"]);
    if (!dto) return new MangasPage([], false);
    const mangas = (dto.series ?? []).map(toSManga);
    const hasNextPage = dto.seriesMeta ? (dto.seriesMeta.page ?? 0) < (dto.seriesMeta.lastPage ?? 0) : false;
    return new MangasPage(mangas, hasNextPage);
  }

  private async fetchDetails(slug: string): Promise<SeriesDetailsDto | null> {
    const url = `${this.baseUrl}/series/${slug}`;
    if (this.lastDetails?.url === url) return this.lastDetails.dto;
    const res = await this.awaitSuccess(GET(url, this.rscHeaders()));
    const dto = extractFlight<SeriesDetailsDto>(res.text(), ["series", "chapters"]);
    if (dto) this.lastDetails = { url, dto };
    return dto;
  }

  async getMangaDetails(manga: SManga): Promise<SManga> {
    const dto = await this.fetchDetails(getSlug(manga.url, this.baseUrl));
    const updated = dto?.series[0] ? toSManga(dto.series[0]) : manga;
    updated.url = manga.url;
    return updated;
  }

  async getChapterList(manga: SManga): Promise<SChapter[]> {
    const slug = getSlug(manga.url, this.baseUrl);
    const dto = await this.fetchDetails(slug);
    return (dto?.chapters ?? []).map((c) => toSChapter(c, slug));
  }

  async getPageList(chapter: SChapter): Promise<Page[]> {
    const [slug, index] = getSlugAndIndex(chapter.url, this.baseUrl);
    const chapterUrl = `${this.baseUrl}/series/${slug}/chapter/${index}`;
    const res = await this.awaitSuccess(GET(chapterUrl, this.rscHeaders()));
    const dto = extractFlight<{ chapter: ChapterItemDto }>(res.text(), ["chapter"]);
    const images = dto?.chapter?.data?.images ?? [];
    if (images.length === 0) {
      throw new Error("no images in payload — site may require WebView verification (not ported)");
    }
    return images.map((imageUrl, i) => new Page(i, chapterUrl, imageUrl));
  }

  async getImageUrl(page: Page): Promise<string> {
    return page.imageUrl ?? (await super.getImageUrl(page));
  }

  protected override imageUrlRequest(page: Page): Request {
    const h = new Headers(this.headers);
    h.set("Referer", page.url);
    h.set("Accept", "image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8");
    return GET(page.imageUrl!, h);
  }

  getFilterList(): FilterList {
    return new FilterList(
      sel("Urutkan", SORT),
      sel("Status", STATUS),
      sel("Format", FORMAT),
      sel("Tipe", TYPE),
      sel("Adaptasi", ADAPTATION),
      new TextFilter("Minimum Chapter", ""),
    );
  }
}

// ---- DTO mapping (Dto.kt)

function toSManga(item: SeriesItemDto): SManga {
  const m = new SManga();
  m.url = `/series/${item.data.slug ?? item.id}`;
  m.title = item.data.title;
  m.thumbnail_url = item.data.coverImage ?? null;
  m.author = item.data.author ?? null;
  m.description = item.data.synopsis ?? null;
  m.genre = (item.data.genres ?? []).map((g) => g.data.name).join(",");
  m.status = statusOf(item.data.status);
  m.initialized = true;
  return m;
}

function statusOf(status: string | null | undefined): number {
  switch (status?.toLowerCase()) {
    case "ongoing":
    case "on going":
      return MANGA_STATUS.ONGOING;
    case "completed":
    case "complete":
      return MANGA_STATUS.COMPLETED;
    case "hiatus":
      return MANGA_STATUS.ON_HIATUS;
    case "cancelled":
    case "canceled":
      return MANGA_STATUS.CANCELLED;
    default:
      return MANGA_STATUS.UNKNOWN;
  }
}

function toSChapter(item: ChapterItemDto, slug: string): SChapter {
  const c = new SChapter();
  const index = item.data.index ?? item.chapterIndex ?? 0;
  const formatted = String(index).replace(/\.0$/, "");
  c.url = `/series/${slug}/chapter/${formatted}`;
  c.name = item.data.title?.trim() ? `Chapter ${formatted}: ${item.data.title}` : `Chapter ${formatted}`;
  c.date_upload = parseChapterDate(item.createdAt ?? item.updatedAt ?? "");
  c.chapter_number = index;
  return c;
}

function parseChapterDate(s: string): number {
  const t = Date.parse(s);
  return Number.isNaN(t) ? 0 : t;
}

function getSlug(url: string, baseUrl: string): string {
  try {
    return new URL(url, baseUrl).pathname.split("/").filter(Boolean)[1] ?? "";
  } catch {
    return url.split("/").filter(Boolean)[1] ?? "";
  }
}

function getSlugAndIndex(url: string, baseUrl: string): [string, string] {
  if (url.startsWith("/chapter/")) {
    const rest = url.slice("/chapter/".length);
    return [rest.split("-chapter-")[0] ?? "", (rest.split("-chapter-")[1] ?? "").split("-bahasa-")[0] ?? ""];
  }
  const segs = new URL(url, baseUrl).pathname.split("/").filter(Boolean);
  return [segs[1] ?? "", segs[3] ?? ""];
}

// ---- Next.js RSC/flight extraction

function extractFlight<T>(text: string, requiredKeys: string[]): T | null {
  for (const span of balancedObjects(text)) {
    if (!requiredKeys.every((k) => span.includes(`"${k}"`))) continue;
    try {
      const parsed = JSON.parse(span) as Record<string, unknown> | null;
      if (!parsed) continue;
      // Live payloads nest the route data under `initialData` (Next.js RSC loader
      // output), not at the top level — unwrap one level when that's where the keys are.
      const inner = typeof parsed.initialData === "object" && parsed.initialData !== null
        ? parsed.initialData as Record<string, unknown>
        : parsed;
      if (requiredKeys.every((k) => k in inner)) return inner as T;
    } catch {
      /* not every brace span is JSON */
    }
  }
  return null;
}

function* balancedObjects(text: string): Generator<string> {
  let depth = 0;
  let start = -1;
  let inStr = false;
  let esc = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (inStr) {
      if (esc) esc = false;
      else if (ch === "\\") esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === "{") {
      if (depth++ === 0) start = i;
    } else if (ch === "}" && depth > 0 && --depth === 0 && start >= 0) {
      yield text.slice(start, i + 1);
      start = -1;
    }
  }
}

// ---- filters (Filters.kt)

type Pair = [string, string];
const SORT: Pair[] = [["Terbaru", "new"], ["Populer", "popular"], ["Rating", "rating"], ["A - Z", "az"], ["Seri Baru", "newseries"], ["Favorit", "bookmark"]];
const STATUS: Pair[] = [["Semua", ""], ["Ongoing", "ongoing"], ["Completed", "completed"], ["Hiatus", "hiatus"], ["Cancelled", "cancelled"]];
const FORMAT: Pair[] = [["Semua", ""], ["Manga", "manga"], ["Manhwa", "manhwa"], ["Manhua", "manhua"], ["Webtoon", "webtoon"]];
const TYPE: Pair[] = [["Semua", ""], ["Project", "project"], ["Mirror", "mirror"]];
const ADAPTATION: Pair[] = [["Semua", ""], ["Animated", "yes"], ["Yet Animated", "no"]];

function sel(name: string, list: Pair[], state = 0): SelectFilter {
  return new SelectFilter(name, list.map(([, v]) => v), list.map(([d]) => d), state);
}

function selectParam(q: URLSearchParams, filters: unknown[], idx: number, param: string, list: Pair[]): void {
  const f = filters[idx] as SelectFilter | undefined;
  const value = f ? list[(f.state as number) ?? 0]?.[1] : "";
  if (value) q.set(param, value);
}
