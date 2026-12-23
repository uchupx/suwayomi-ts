# AGENTS.md — suwayomi-ts

TypeScript rewrite of Suwayomi-Server. Runtime is **pure TS, zero JVM**: extensions are *ported* to `sources/` against `sdk/`, never executed from jars. Rationale and corpus data: `docs/research/extension-ts-feasibility.md` (build status lives in its §Build status).

## Commands

```bash
bun install                     # deps: cheerio, domhandler/domutils
bun x tsc --noEmit              # the static gate
bun test sdk/jsoup.test.ts      # deterministic adapter gate; run after any sdk/jsoup.ts change
bun test server/contract.test.ts # wire-shape gate for the Mari REST contract (API-Contract.md §2-3)
bun test server/cors.test.ts    # CORS allow-list + preflight gate; run after any server/cors.ts or router.ts change
bun run catalog                 # regenerate server/catalog.json + server/sources.gen.ts from sources/
bun run server                   # start the server (REST /api/v1 on :4567; run `catalog` first)
podman compose up -d --build     # container stack (bun runtime image; FlareSolverr external via .env); see compose.yaml
bun scripts/extport/port.ts list --lang id,en --grep nhentai
bun scripts/extport/port.ts port <lang.pkg>   # apk -> dex2jar -> CFR java -> work/<pkg>/BRIEF.md
bun scripts/verify.ts sources/<lang>/<pkg>.ts --expect-id <index id>
```

## Port workflow

A port is done when `verify.ts` exits 0. Everything before that gate is draft.

1. `port <lang.pkg>` → `work/<pkg>/src/*.java` (decompiled) + `BRIEF.md` (contract methods, selectors, risk flags).
2. Translate the decompiled logic into `sources/<lang>/<pkg>.ts`. Keep the Kotlin method names (`popularMangaRequest`, `chapterFromElement`, …) so ports read line-by-line against the Java and stay auditable.
3. Verify live: `bun scripts/verify.ts sources/<lang>/<pkg>.ts --expect-id <sources[0].id from work/index.min.json>`. The full chain (popular→details→chapters→pages→image) must pass.
4. Dead sites keep the port file with a `"broken": "<why>"` note at the top; they stay out of the published catalog.

Bulk strategy: port shared themes first (Madara, MangaThemeSi … — one theme fans out to dozens of packages), then simple hand-written sources. LLM-translated output still owes step 3; nothing merges on compile alone.

## Contract gotchas (learned the expensive way)

- **Source ids**: `generateId` = MD5 of `name.toLowerCase()/lang/versionId`, first 8 bytes **big-endian**, masked `& 0x7fffffffffffffff` — positive **63-bit BigInt**; `Number` corrupts digits above 2^53 silently. `--expect-id` proves DB-compat with Suwayomi; never hand-write an id.
- **Upstream index lookups.** keiyoushi's live index is `repo/index.json` shaped `{extensionList:{extensions:[{packageName,versionName,versionCode,contentWarning,resources.apkUrl,sources:[{id,name,language,homeUrl}]}]}}` — the legacy Mihon-shape `repo/index.min.json` is a 2-entry tombstone. `port.ts` reads the live index by default (raw body cached at `work/index.repo.json`; `normalizeIndex` accepts the legacy array shape too, so `--repo <BBlackBunny URL>` still works for the frozen v1.4.x data and its `hasCloudflare`), and repo rows carry absolute `resources.apkUrl` so the apk fetch must not prefix `APK_BASE`. Search by `sources[].name` **and** `packageName` (`list --grep` matches both): VoraToon is published under pkg `id.komikcast`, so grepping "voratoon" finds nothing. `gen-catalog.ts` overlays the live index (cached `work/keiyoushi-repo-index.json`, never clobbered by an empty/unrecognized 200; override URL via `SUWAYOMI_REPO_INDEX_URL`) for version/apk/nsfw; `hasCloudflare` no longer exists upstream and survives from the legacy snapshot or the previous catalog.json.
- **SManga.genre is a `String?`** (comma-separated), not an array — SManga.kt:23.
- **Never read subclass fields in base constructors.** TS field initializers run *after* `super()`, so `headers` is a lazy getter on `HttpSource`, mirroring Kotlin `by lazy`.
- **Cloudflare lives host-side.** A decompiled `getCloudflareClient()` maps to the plain client plus an interceptor slot; hang FlareSolverr/Playwright there when verify shows 403/503. Sources never embed challenge logic.
- **`attr("abs:href"/"abs:src")`** resolves against the document base URL via the jsoup adapter (`sdk/jsoup.ts`); raw attr names must not include the prefix.
- **Deviations declared.** Every unfaithful line in a port gets a note in the file header (BRIEF rule 5) so re-sync against upstream `versionCode` bumps stays honest.
- **CORS is ours, not upstream's.** `JavalinSetup.kt` reflects *any* origin (`reflectClientOrigin = true`) and that is only safe behind Suwayomi's auth layer; here it would expose an unauthenticated API to any page. `server/cors.ts` reflects only origins on `config.corsOrigins` (default `localhost:5173`, `mari.uchupx.xyz`; override via `SUWAYOMI_CORS_ORIGINS`, comma-separated, bare host = http+https), credentials stay off. `router.dispatch` applies it to *every* response including 404/500 — a headerless error is what the browser reports as "CORS blocked", hiding the real status.
- **Chapter `idx` = upstream `source_order`, never raw source-list position.** Upstream assigns it as the position in `chapters.reversed()` (Chapter.kt:183) — 1 = oldest, because Mihon sources list newest-first. Our raw-position copy flipped Mari's reader prev/next (index±1) on every re-fetched manga; rows imported from the Go server were already correct, which is why breakage looked per-manga. `upsertChapters` mirrors the reversal; `reindexChapterIdx` (startup, meta-guarded, flip-only) repairs legacy rows without touching imports; `chapterRows` serves `ORDER BY idx DESC` like upstream's list endpoint.
- **Pseudo-classes** `:contains`/`:containsOwn`/`:matches` are rewritten by the adapter with jsoup semantics (case-insensitive, quoted args only), **including mid-chain ones**: in `.field-name:contains(Pages) .tags a` the text lives on the ancestor, so the predicate runs on `el.closest(".field-name")` (jsoup `closest`, self-or-ancestor) — a matched-element-only test silently returns 0 rows, which is how galleryadults info-blocks read empty. `selectXpath()` throws — port to CSS or flag it.

## Layout

- `sdk/` — source API (Mihon vocabulary): `source.ts` (HttpSource/ParsedHttpSource), `models.ts` (SManga/SChapter/Page/Filter*/generateId), `network.ts` (okhttp-shaped client: interceptor chain, cookie jar with redirect capture, rate limiter), `jsoup.ts` (cheerio-backed DOM adapter), `prefs.ts` (`settings/source_<id>.json`).
- `sources/` — ported extensions, one file per upstream package.
- `themes/` — ported shared multisrc themes (`themes/<name>/{base,filters,utils}.ts`), imported by the per-package configs; one theme fans out to dozens of packages (e.g. `themes/galleryadults` → nhentai.to, nhentai.xxx). Theme icons are not published under `src/<lang>/<pkg>/res/` for those packages, so the server's icon placeholder covers them. **The image copies top-level dirs by name** (`Dockerfile`: `sdk/ themes/ sources/ server/ scripts/`), so a new directory here must be added to the Dockerfile or the container crash-loops on `Cannot find module '../../themes/...'`.
- `scripts/extport/port.ts` — deterministic decompile pipeline; `tools/` auto-downloads dex2jar+CFR+apktool; `work/` is scratch output (gitignore-worthy).
- `scripts/verify.ts` — the live gate described above.
- `server/` — the TS server core: REST `/api/v1` shaped to the Mari contract, bun:sqlite DB, source registry (`catalog.json`/`sources.gen.ts` generated by `scripts/gen-catalog.ts`), image cache, update scheduler, WS `/api/v1/update`, webhooks, FlareSolverr interceptor. All wire JSON is assembled in `server/models.ts` only — progress fields are dead constants there (client-owned by decision).

## Not yet built

GraphQL layer (deferred phase; SUI needs it), downloads+CBZ, trackers, backup/restore, OPDS, local source, WebUI hosting, theme fan-out. Scope record: `.agents/plan/suwayomi-ts-server_20261126-200504.md`.
