# suwayomi-ts

TypeScript rewrite of Suwayomi-Server. Extensions are **ported**, not executed: no JVM at runtime.

Research + feasibility: `docs/research/extension-ts-feasibility.md`.

## Layout

- `sdk/` — source API in Mihon vocabulary: `Source`/`HttpSource`/`ParsedHttpSource`, jsoup-shaped DOM adapter over cheerio, okhttp-shaped client (interceptors, cookie jar, manual redirect chain), models with bit-identical `generateId` (MD5-long, bigint), prefs files keyed `source_<id>`.
- `sources/` — ported extensions (`<lang>/<name>.ts`), one per upstream package.
- `themes/` — ported shared multisrc themes (`<name>/base.ts`), imported by the configs; `galleryadults` → nhentai.to / nhentai.xxx.
- `scripts/extport/port.ts` — apk → dex2jar → CFR Java → `BRIEF.md` (per-package port input for the LLM step).
- `scripts/verify.ts` — live harness: popular → details → chapters → pages → image-url → image-http. Exit 0 = port works against the real site.

## Commands

```bash
bun install
bun x tsc --noEmit                                   # typecheck
bun scripts/extport/port.ts list --lang id,en        # index filter
bun scripts/extport/port.ts list --grep nhentai      # name OR packageName match
bun scripts/extport/port.ts port id.komikcast        # apk -> decompile -> BRIEF
bun scripts/verify.ts sources/all/akuma.ts --expect-id 1843646695111412994
```

`--expect-id` proves DB-compatible source ids against the live keiyoushi repo index
(`port.ts` reads it by default; `--repo <url>` selects another index shape).

## Port workflow

1. `port.ts port <lang.pkg>` → `work/<pkg>/src/*.java` + `BRIEF.md`.
2. LLM translates decompiled Kotlin-shaped logic to `sources/<lang>/<pkg>.ts` against `sdk/` (risk flags in BRIEF say what needs an interceptor/crypto/date shim). Theme-based packages need no decompile: read upstream `lib-multisrc/<theme>` + `src/<lang>/<pkg>` Kotlin, port the theme once into `themes/<name>/`, and let each package be a config.
3. `verify.ts` gates merge. Broken ports stay out of the published index, flagged `{ "broken": "<why>" }` like Tsuyoushi does.

Server (GraphQL, DB, downloads, tracker sync) comes next; the SDK is the foundation it will import.
