# Can Suwayomi's extensions run in TypeScript? — research findings

Date: 2026-11-26. Sources: live index `BBlackBunny/Tachiyomi-extensions@repo/index.min.json`, sample APK dex dissection, `../Suwayomi-Server/` code, upstream project docs. Primary-source citations inline.

## Verdict

**Mechanical jar/apk → TS conversion: no. A TS port of the corpus: feasible and already proven — by others.**

1. Auto-transpiling 1163 compiled extensions to TS is not realistic. Every toolchain fails on the same wall: the extensions' dependency surface (okhttp, jsoup, `java.security`, coroutines/Rx, Kotlin reflection, Android APIs) has no JS backend. J2CL rejects reflection + `java.net` ([limitations](https://github.com/google/j2cl/blob/master/docs/limitations.md)); TeaVM's own docs say it is "not for taking your large existing codebase… you'll have to manually rewrite" ([overview](https://teavm.org/docs/intro/overview.html)); JTransc is archived (2025-04-30). No project has ever run a Tachiyomi extension in JS.
2. The extensions are thin scrapers with a small, fixed host API (see "Anatomy"). Hand/LLM porting maps 1:1 to TS. Proof: **Tsuyoushi** ([kirielios/tsuyoushi](https://github.com/kirielios/tsuyoushi)) runs **723 published sources / 631 pkgs / ~50 shared themes** on a Mihon-shaped TS SDK, Node/Deno/Bun-compatible.
3. Highest-fidelity compatibility route: **JVM sidecar**. Keiyoushi's index ships plain JVM `jarUrl` for every artifact; Suwayomi already prefers it ([Extension.kt:110-120](../../Suwayomi-Server/server/src/main/kotlin/suwayomi/tachidesk/manga/impl/extension/Extension.kt)). A TS server can spawn a tiny Java loader exposing the ~13 `Source` methods over IPC — same pattern as `kodjodevf/m_extension_server` and Suwayomi's own architecture.

## Index facts (user's URL, analyzed with jq)

- 1163 extension packages → **1805 sources**; every artifact is `.apk` (zero jars in this legacy index — the new tachiyomix/Keiyoushi index does ship jars).
- All pkg namespaces `eu.kanade.tachiyomi.extension.*`; langs: en 521, id 94, pt-BR 93, es 85, all 80…
- **1259/1805 (70%) sources set `hasCloudflare: 1`** — CF handling is a host responsibility in Suwayomi (FlareSolverr), not extension code. Same design works in TS.
- Source `id`s are 19-digit longs = `MD5("name/lang/versionId")` first-8-bytes masked (`HttpSource.generateId`, [HttpSource.kt:97-105](../../Suwayomi-Server/server/src/main/kotlin/eu/kanade/tachiyomi/source/online/HttpSource.kt)). Trivial to reproduce in TS for ID-compatible migration.
- 56 packages are multi-source; 418 nsfw.

## Anatomy of an extension (measured from `tachiyomi-all.akuma-v1.4.1.apk`)

APK = `classes.dex` (24 KB) + `AndroidManifest.xml` + icon PNGs. No bundled libraries. Dex string table references exactly:

- host API: `eu/kanade/tachiyomi/source/online/ParsedHttpSource`, `SChapter`, `SManga`, `Page`, `MangasPage`, `FilterList`, `UpdateStrategy`, `network/NetworkHelper`, `interceptor/RateLimitInterceptorKt`, `util/JsoupExtensionsKt`
- scraping libs resolved from host: `org/jsoup`, okhttp, `rx/Observable`
- Android shims: `android/webkit/CookieManager` (DDosGuard cookie interceptor in this very source), `android/content`, `android/util`

Implemented methods are the 11-method `HttpSource`/`ParsedHttpSource` contract: `{popular,latest,search}Manga{Request,FromElement,NextPageSelector}`, `mangaDetails{Parse}`, `chapterFromElement`, `pageListParse`, `imageUrlParse`, `headersBuilder`. Selectors are CSS strings inline. LOC upstream: simple source ≈ 100–140 Kotlin lines (`MangaPill.kt` 136 L → Tsuyoushi TS port ~100 L); theme base `MadaraBase.kt` 626 L → `themes/madara/base.ts` 601 L; a Madara site config = 8 L. **~44% of Tsuyoushi's published corpus rides 43 shared themes → theme fan-out is the porting leverage.**

## How Suwayomi actually runs them (file-cited)

Pipeline: store sync (`ExtensionStoreService.kt:43-91`, sniffs `[`=legacy JSON / protobuf=tachiyomix) → install validates manifest (`<uses-feature android:name="tachiyomi.extension">`, lib version gate 1.3–1.6, entry class from meta-data `tachiyomi.extension.class`; `Extension.kt:392-438`) → **apk: dex2jar** (`de.femtopedia.dex2jar`, `PackageTools.kt:59-99`) + ASM patch (`BytecodeEditor.kt:166-263`) — but **jar artifacts skip this entirely** → `ChildFirstURLClassLoader` binds extension classes to host copies of `android.*`/okhttp/jsoup/API (`PackageTools.kt:174-193`, `ChildFirstURLClassLoader.kt:11-46`) → instantiate `Source` or `SourceFactory.createSources()` (`SourceFactory.kt:6-12`).

Runtime host features extensions may touch: `SharedPreferences` → flat XML (`JavaSharedPreferences.kt:38-63`, file `<data>/settings/source_<id>.xml`), `Log` → slf4j, `WebView` → JCEF (`KcefWebViewProvider`, ~1200 L), JS eval → QuickJS (`JavaScriptEngine.kt:17-24`), DI via Injekt-over-Koin, CF bypass → FlareSolverr HTTP service (`CloudflareInterceptor.kt:107-182`). That is the entire Android surface — a TS SDK must cover ~5 classes of it.

Server scale: [INFERENCE from scout] ≈ 100k+ LOC Kotlin + vendored AndroidCompat bulk; subsystems: GraphQL (Javalin + graphql-kotlin, 80+ files), Exposed DB (68 migrations), downloads, updater scheduler, trackers (7), protobuf backups, OPDS, users/auth, local source, WebUI serving.

## Gap map Java → TS (all already solved by Tsuyoushi's ~1.5k-line SDK)

| Need | TS answer | Caveat |
|---|---|---|
| jsoup | cheerio + adapter ([sdk/jsoup.ts](https://github.com/kirielios/tsuyoushi/blob/main/sdk/jsoup.ts), 304 L) | `:contains` case-sensitivity, `:containsOwn/:matches/:eq`, `abs:href`, XPath needs `fontoxpath` |
| okhttp + interceptors + CookieJar | undici/fetch + manual redirect loop ([sdk/network.ts](https://github.com/kirielios/tsuyoushi/blob/main/sdk/network.ts)) | `priorResponses()` redirect-chain cookies must be hand-rolled |
| crypto (MD5/AES/RSA/RC4) | `node:crypto` synchronous ([sdk/crypto.ts](https://github.com/kirielios/tsuyoushi/blob/main/sdk/crypto.ts)) | WebCrypto lacks MD5 + sync; exotic: AES-SIV/ECE/XChaCha → `@noble/ciphers` |
| Java regex | JS RegExp | possessive quantifiers, `\G`, inline `(?i)` need rewrites |
| `rx.Observable` / suspend | `Promise`/async — mechanical | one-to-one |
| Bitmap image descramble | host-injected `HostImage.compose` + `sharp` ([sdk/host.ts](https://github.com/kirielios/tsuyoushi/blob/main/sdk/host.ts)) | no DOM Canvas in Node |
| WebView JS execution | Playwright `page.evaluate`; **JS-host advantage**: synchrony obfuscator (410 KB JS) runs natively, JVM needs QuickJS | Tsuyoushi marks the rest `"broken": "player only a WebView can run"` |
| TLS fingerprint (`lib/cronet`) | `impers`/curl-impersonate, `node-tls-impersonate` | unsolvable in pure JS; those sources fail otherwise |
| SharedPreferences | host `prefs` XML/JSON ([sdk/preferences.ts](https://github.com/kirielios/tsuyoushi/blob/main/sdk/preferences.ts)) | trivial |

## Strategy matrix

| Strategy | Fidelity to existing corpus | Effort | Pure TS | Verdict |
|---|---|---|---|---|
| dex/jar → JS transpile | 100% if it worked | months + dead ends | yes | **no** |
| Kotlin/JS shim farm ([nemu-pm/tachiyomi-js](https://github.com/nemu-pm/tachiyomi-js)) | high | months, needs upstream sources + Gradle; 0 stars, corpus repo 404 | runtime yes | marginal |
| JVM sidecar loading `jarUrl` | **100%, byte-identical index** | days | no (optional dep) | **baseline** |
| Hand/LLM port to Mihon-shaped TS SDK | ported subset only | 1–3 h/simple, 0.5–3 d/theme, 3–8 d/complex, permanent upstream re-sync | yes | **second track** |
| Adopt Tsuyoushi corpus directly | 631 pkgs pre-ported (en+id) | near zero; index format `mangareader-kei/1` needs adapter | yes | highest ROI subset |
| WASM guests for new sources | 0 reuse | per-source | yes | niche |

## Pipeline script (built)

`scripts/extport/port.ts` (bun): `tools` fetches dex2jar 2.4.39 + CFR 0.152 + apktool 3.0.1; `list --lang id,en` filters the legacy index; `port <lang.pkg>` = apk download → dex2jar → CFR Java decompile → decoded manifest (entry class) → `work/<pkg>/BRIEF.md` (contract methods, selectors, URLs, risk flags, port instructions). Proven on `all.akuma` (v1.4.1) and `id.komikcast` — the latter shows shared libs (e.g. `lib/randomua`) are bundled inside the dex, so APK-derived logic covers theme libraries too, even for sources whose upstream repo copy was DMCA'd. Next missing piece: TS SDK + live verification harness; the LLM step consumes `src/` + `BRIEF.md`.

## Build status (2026-11-26)

SDK + verifier shipped and proven live:

- `sdk/`: `models.ts` (SManga genre is `String?` per SManga.kt:23; `generateId` BigInt — 63-bit Java long exceeds Number precision, Number silently corrupted ids), `jsoup.ts` (cheerio-backed jsoup adapter; `:contains*`/`:matches*` pseudos rewritten), `network.ts` (interceptor chain, cookie jar with manual redirect capture, rate limiter, okhttp 301/302/303→GET+drop-body semantics), `source.ts` (HttpSource/ParsedHttpSource contract in Kotlin names), `prefs.ts`.
- `scripts/verify.ts` gates a port: `id-check (vs legacy index) → popular → details → chapters → pages → image-url → image-http`.
- `sources/en/mangapill.ts`: **PASS live** — id 8448310129093543312 matches index, 120 entries, 6 chapters, 33 pages, image HTTP 200. Upstream `getCloudflareClient()` not needed today; interceptor slot ready if challenges return.
- `sources/all/akuma.ts`: compiles, id-check passes; site `akuma.moe` is dead (ECONNREFUSED upstream) — first entry for the `"broken": "site down"` ledger.
- Conveyor per package: `port.ts port <pkg>` → LLM translate `work/<pkg>/src` + `BRIEF.md` → `verify.ts`. MangaPill port took one pass from decompiled dex output; bugs the harness caught were SDK-side (genre type, title fallback), proving the gate works as designed.

### Upstream index sync (2026-12-08)

Confirmed against keiyoushi `repo/index.json`: **Komiku** (pkg `id.komiku`, v1.6.4, source id 4838485846640015979) and **VoraToon** (pkg `id.komikcast` — the rename is why a name search misses it; v1.6.92, source id 972717448578983812) are both published upstream and both ported (`sources/id/komiku.ts`, `sources/id/voratoon.ts`); ids match the index exactly. Catalog version/apk metadata was stale (1.4.17 / 1.4.52) because it was joined from the frozen BBlackBunny legacy mirror — `gen-catalog.ts` now joins from the live repo index (new schema under `extensionList.extensions[]`; the legacy `index.min.json` format is retired upstream, and `hasCloudflare` is no longer published, so it persists from the previous catalog). Not yet ported neighbor: **Komiku.com** (pkg `id.komikucom`, source id 8489420317813224728, v1.6.38) — separate site from our komiku.org port.

### GalleryAdults theme + nhentai family (2026-12-23)

keiyoushi's live `repo/index.json` publishes no `nhentai.net` source; the nhentai family rides the
`galleryadults` multisrc theme (`all.nhentaito`, `all.nhentaixxx`, `all.nhentaiwebsite`, plus
`all.nhentaicom` which is a separate 403-protected site). So the scraper is a **theme port**, not a
one-file scraper: `themes/galleryadults/{base,filters,utils}.ts` (upstream 1110 Kotlin lines → ~700 TS)
plus per-package configs.

Both ports PASS `verify.ts` live, ids bit-identical to the index:

| port | index id (lang `all`) | popular | pages | image |
| --- | --- | --- | --- | --- |
| `sources/all/nhentaito.ts` v1.6.13 | 7910220811455615939 | 24 (+`a.next`) | 110 via thumbnails | HTTP 200 (supercdn.site) |
| `sources/all/nhentaixxx.ts` v1.6.13 | 2384499981488817067 | 25 | 199 via `$.parseJSON('{"fl":…}')` | HTTP 200 (i2.nhentai.xxx → 301 → nhentaimg.com) |

Extra live checks beyond the gate: search by tag, by numeric gallery id, `Exclude Tags` +
`Pages min/max` + sort order, latest page 2, `Random manga` (1 result), `Show speechless` (24),
`Show favorites` (upstream's `user/fav_pags.php` 404s — same failure upstream), and the
`#fallback[cdn…]` fragment interceptor: a dead primary thumbnail URL retried to an alternate
returned 200 image/jpeg. nhentai.to dropped `parseJSON` and its `load_*` inputs in a redesign
(galleries now serve every thumbnail inline), so the parseJSON path stays only for nhentai.xxx.

Theme ports exposed one real SDK bug: `sdk/jsoup.ts` applied every pseudo to the *matched*
element, so `.field-name:contains(Pages) .tags a` matched nothing (jsoup tests the ancestor).
Fixed with ancestor anchoring via a new `Element.closest()`; covered in `sdk/jsoup.test.ts`.
Java is absent on this box, so the decompile conveyor was skipped entirely — upstream Kotlin was
the reference, which is the cheaper path whenever the package is not DMCA'd out of the repo.

## Recommended architecture for suwayomi-ts

Two tracks, one SDK:

1. Define the TS source SDK in Mihon vocabulary (`Source`/`CatalogueSource`/`HttpSource`/`ParsedHttpSource`, `SManga`/`SChapter`/`Page`/`FilterList`, MD5 long IDs, prefs key `source_<id>`) so Java extensions read line-by-line as TS, so Tsuyoushi bundles can be adapted not re-ported, and so DB/source-IDs stay migration-compatible with Suwayomi.
2. Track E (compatibility): optional JVM sidecar process loading real jars behind a thin RPC of ~13 methods → 100% of the corpus on day one.
3. Track D (native): TS-native sources, theme fan-out, FlareSolverr/Playwright behind the SDK's interceptor slot exactly where Suwayomi places them.

Known ceiling: Tsuyoushi's own README admits CF-strict and player-WebView-only sites are prohibitively hard — 70% of this index flags Cloudflare, so the sidecar track stays relevant long-term.
