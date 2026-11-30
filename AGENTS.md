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
bun scripts/extport/port.ts list --lang id,en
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
- **SManga.genre is a `String?`** (comma-separated), not an array — SManga.kt:23.
- **Never read subclass fields in base constructors.** TS field initializers run *after* `super()`, so `headers` is a lazy getter on `HttpSource`, mirroring Kotlin `by lazy`.
- **Cloudflare lives host-side.** A decompiled `getCloudflareClient()` maps to the plain client plus an interceptor slot; hang FlareSolverr/Playwright there when verify shows 403/503. Sources never embed challenge logic.
- **`attr("abs:href"/"abs:src")`** resolves against the document base URL via the jsoup adapter (`sdk/jsoup.ts`); raw attr names must not include the prefix.
- **Deviations declared.** Every unfaithful line in a port gets a note in the file header (BRIEF rule 5) so re-sync against upstream `versionCode` bumps stays honest.
- **CORS is ours, not upstream's.** `JavalinSetup.kt` reflects *any* origin (`reflectClientOrigin = true`) and that is only safe behind Suwayomi's auth layer; here it would expose an unauthenticated API to any page. `server/cors.ts` reflects only origins on `config.corsOrigins` (default `localhost:5173`, `mari.uchupx.xyz`; override via `SUWAYOMI_CORS_ORIGINS`, comma-separated, bare host = http+https), credentials stay off. `router.dispatch` applies it to *every* response including 404/500 — a headerless error is what the browser reports as "CORS blocked", hiding the real status.
- **Chapter `idx` = upstream `source_order`, never raw source-list position.** Upstream assigns it as the position in `chapters.reversed()` (Chapter.kt:183) — 1 = oldest, because Mihon sources list newest-first. Our raw-position copy flipped Mari's reader prev/next (index±1) on every re-fetched manga; rows imported from the Go server were already correct, which is why breakage looked per-manga. `upsertChapters` mirrors the reversal; `reindexChapterIdx` (startup, meta-guarded, flip-only) repairs legacy rows without touching imports; `chapterRows` serves `ORDER BY idx DESC` like upstream's list endpoint.
- **Pseudo-classes** `:contains`/`:containsOwn`/`:matches` are rewritten by the adapter with jsoup semantics (case-insensitive, quoted args only); `selectXpath()` throws — port to CSS or flag it.

## Layout

- `sdk/` — source API (Mihon vocabulary): `source.ts` (HttpSource/ParsedHttpSource), `models.ts` (SManga/SChapter/Page/Filter*/generateId), `network.ts` (okhttp-shaped client: interceptor chain, cookie jar with redirect capture, rate limiter), `jsoup.ts` (cheerio-backed DOM adapter), `prefs.ts` (`settings/source_<id>.json`).
- `sources/` — ported extensions, one file per upstream package.
- `scripts/extport/port.ts` — deterministic decompile pipeline; `tools/` auto-downloads dex2jar+CFR+apktool; `work/` is scratch output (gitignore-worthy).
- `scripts/verify.ts` — the live gate described above.
- `server/` — the TS server core: REST `/api/v1` shaped to the Mari contract, bun:sqlite DB, source registry (`catalog.json`/`sources.gen.ts` generated by `scripts/gen-catalog.ts`), image cache, update scheduler, WS `/api/v1/update`, webhooks, FlareSolverr interceptor. All wire JSON is assembled in `server/models.ts` only — progress fields are dead constants there (client-owned by decision).

## Not yet built

GraphQL layer (deferred phase; SUI needs it), downloads+CBZ, trackers, backup/restore, OPDS, local source, WebUI hosting, theme fan-out. Scope record: `.agents/plan/suwayomi-ts-server_20261126-200504.md`.
