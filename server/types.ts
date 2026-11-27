/** Wire shapes mandated by the Mari API contract (§2). Field order/names are load-bearing. */

export interface SourceDataClass {
  id: string;
  name: string;
  lang: string;
  iconUrl: string;
  supportsLatest: boolean;
  isConfigurable: boolean;
  isNsfw: boolean;
  displayName: string;
  baseUrl: string;
}

export interface MangaDataClass {
  id: number;
  sourceId: string;
  url: string;
  title: string;
  thumbnailUrl: string | null;
  thumbnailUrlLastFetched: number | null;
  initialized: boolean;
  artist: string | null;
  author: string | null;
  description: string | null;
  /** §2: key is `genre` (array on the wire), from SManga comma-separated string. */
  genre: string[];
  status: string;
  inLibrary: boolean;
  inLibraryAt: number;
  source: SourceDataClass;
  realUrl: string;
  lastFetchedAt: number;
  chaptersLastFetchedAt: number;
  updateStrategy: string;
  freshData: boolean;
  unreadCount: number;
  downloadCount: number;
  chapterCount: number;
  lastReadAt: number | null;
  lastChapterRead: ChapterDataClass | null;
  age: number;
  chaptersAge: number;
  trackers: unknown[];
  lastModifiedAt: number;
  version: number;
  meta: Record<string, string>;
  chapters?: ChapterDataClass[];
}

export interface ChapterDataClass {
  id: number;
  url: string;
  name: string;
  uploadDate: number;
  chapterNumber: number;
  scanlator: string | null;
  mangaId: number;
  read: boolean;
  bookmarked: boolean;
  lastPageRead: number | null;
  lastReadAt: number | null;
  index: number;
  fetchedAt: number;
  realUrl: string;
  downloaded: boolean;
  pageCount: number;
  lastModifiedAt: number;
  version: number;
  chapterCount: number;
  meta: Record<string, string>;
}

export interface CategoryDataClass {
  id: number;
  order: number;
  name: string;
  default: boolean;
  includeInUpdate: number;
  includeInDownload: number;
  version: number;
  uid: number;
  lastModifiedAt: number;
  size: number;
  meta: Record<string, string>;
}

export interface ExtensionDataClass {
  repo: string;
  apkName: string;
  iconUrl: string;
  name: string;
  pkgName: string;
  versionName: string;
  versionCode: number;
  lang: string;
  isNsfw: boolean;
  installed: boolean;
  hasUpdate: boolean;
  obsolete: boolean;
}

export interface MangaPage {
  mangaList: MangaDataClass[];
  hasNextPage: boolean;
}

export interface UpdateSummary {
  categoryStatusMap: Record<string, unknown>;
  mangaStatusMap: Record<string, unknown>;
  running: boolean;
}
