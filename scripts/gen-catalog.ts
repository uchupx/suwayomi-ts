#!/usr/bin/env bun
import { existsSync, mkdirSync } from "node:fs";
import { join, relative } from "node:path";
import { ROOT } from "../server/paths.ts";

/**
 * Emits server/catalog.json + server/sources.gen.ts from the ported modules
 * under sources/. Ids come from Source.id (generateId) so they stay
 * DB-compat with Suwayomi; pkg/version/nsfw flags are joined by id from the
 * live keiyoushi repo index (cached to work/keiyoushi-repo-index.json), over
 * the legacy Mihon-shape snapshot port.ts caches at work/index.min.json.
 * hasCloudflare is only in the legacy snapshot, so it survives from there or
 * from the previous catalog.json — offline regeneration never drops flags.
 * Run after adding/removing ports: `bun run catalog`.
 */

interface IndexSource { name: string; lang: string; id: string; baseUrl: string; versionId: number; hasCloudflare?: number }
interface IndexEntry { pkg: string; apk?: string; version?: string; code?: number; lang: string; nsfw: number; sources: IndexSource[] }
interface Meta { pkg: string; apk?: string; version?: string; code?: number; nsfw: number; baseUrl: string; hasCloudflare?: number }

// keiyoushi retired the legacy repo/index.min.json (down to a 2-entry
// tombstone); the live data is repo/index.json under
// { extensionList: { extensions: [...] } } with different field names and no
// hasCloudflare. contentWarning is the only nsfw signal: SAFE for the four
// ports here reproduced the legacy nsfw flags exactly.
const REPO_INDEX_URL = process.env.SUWAYOMI_REPO_INDEX_URL ?? "https://raw.githubusercontent.com/keiyoushi/extensions/repo/index.json";
interface RepoSource { id: string; name: string; language?: string; homeUrl?: string }
interface RepoExt { packageName: string; versionName?: string; versionCode?: string | number; contentWarning?: string; resources?: { apkUrl?: string }; sources?: RepoSource[] }

function normalizeRepoIndex(json: { extensionList?: { extensions?: RepoExt[] } }): IndexEntry[] {
  return (json.extensionList?.extensions ?? []).map((e) => ({
    pkg: e.packageName,
    apk: e.resources?.apkUrl ? e.resources.apkUrl.slice(e.resources.apkUrl.lastIndexOf("/") + 1) : undefined,
    version: e.versionName,
    code: e.versionCode !== undefined ? Number(e.versionCode) : undefined,
    lang: e.sources?.[0]?.language ?? "all",
    nsfw: e.contentWarning && e.contentWarning !== "CONTENT_WARNING_SAFE" ? 1 : 0,
    sources: (e.sources ?? []).map((s) => ({
      name: s.name,
      lang: s.language ?? "all",
      id: s.id,
      baseUrl: s.homeUrl ?? "",
      versionId: e.versionCode !== undefined ? Number(e.versionCode) : 1,
    })),
  }));
}

async function loadRepoIndex(repoCachePath: string): Promise<{ entries: IndexEntry[]; origin: string }> {
  try {
    const res = await fetch(REPO_INDEX_URL, { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error(String(res.status));
    const entries = normalizeRepoIndex((await res.json()) as { extensionList?: { extensions?: RepoExt[] } });
    // A 200 with an unexpected/retired schema normalizes to []; never let it
    // clobber a usable cached index — fall through to the cache instead.
    if (entries.length === 0) throw new Error("repo index empty or unrecognized schema");
    mkdirSync(join(ROOT, "work"), { recursive: true });
    await Bun.write(repoCachePath, JSON.stringify(entries));
    return { entries, origin: "live keiyoushi repo index" };
  } catch {
    if (!existsSync(repoCachePath)) return { entries: [], origin: "no repo index (offline, no cache)" };
    return { entries: await Bun.file(repoCachePath).json() as IndexEntry[], origin: "cached repo index" };
  }
}

async function main(): Promise<void> {
  const files = [...new Bun.Glob("sources/**/*.ts").scanSync({ cwd: ROOT })]
    .filter((f) => !f.endsWith(".test.ts"))
    .sort();

  const indexPath = join(ROOT, "work", "index.min.json");
  const repoCachePath = join(ROOT, "work", "keiyoushi-repo-index.json");
  const legacy: IndexEntry[] = existsSync(indexPath) ? await Bun.file(indexPath).json() : [];
  const repo = await loadRepoIndex(repoCachePath);
  // legacy first, repo second: the repo index wins on pkg/version/nsfw,
  // hasCloudflare (absent there) survives from the legacy snapshot.
  const byId = new Map<string, Meta>();
  for (const entry of [...legacy, ...repo.entries]) for (const source of entry.sources) {
    const prev = byId.get(source.id);
    byId.set(source.id, {
      pkg: entry.pkg,
      apk: entry.apk ?? prev?.apk,
      version: entry.version ?? prev?.version,
      code: entry.code ?? prev?.code,
      nsfw: entry.nsfw,
      baseUrl: source.baseUrl || prev?.baseUrl || "",
      hasCloudflare: prev?.hasCloudflare ?? source.hasCloudflare,
    });
  }

  const catalogPath = join(ROOT, "server", "catalog.json");
  const prevByFile = new Map<string, Record<string, unknown>>(
    existsSync(catalogPath) ? ((await Bun.file(catalogPath).json()) as Record<string, unknown>[]).map((c) => [c.file as string, c]) : [],
  );

  const catalog: Record<string, unknown>[] = [];
  for (const file of files) {
    const mod = await import(join(ROOT, file));
    const Ctor = mod.default;
    if (!Ctor || typeof Ctor !== "function") continue;
    const instance = new Ctor();
    const id = String(instance.id as bigint);
    const meta = byId.get(id);
    const prev = prevByFile.get(file);
    let broken: string | undefined;
    const src = await Bun.file(join(ROOT, file)).text();
    const m = src.slice(0, 4000).match(/"broken":\s*"([^"]+)"/);
    if (m) broken = m[1];
    const apk = meta?.apk ?? (prev?.apkName as string | undefined);
    const version = meta?.version ?? (prev?.versionName as string | undefined);
    const code = meta?.code ?? (prev?.versionCode as number | undefined);
    catalog.push({
      file,
      id,
      name: instance.name as string,
      lang: instance.lang as string,
      pkg: meta?.pkg ?? (prev?.pkg as string | undefined) ?? `suwayomi-ts.${instance.lang}.${(instance.name as string).toLowerCase().replace(/[^a-z0-9]+/g, "")}`,
      baseUrl: (instance.baseUrl as string | undefined) ?? meta?.baseUrl ?? (prev?.baseUrl as string | undefined) ?? "",
      supportsLatest: instance.supportsLatest as boolean,
      isConfigurable: instance.getFilterList().filters.length > 0,
      nsfw: meta ? meta.nsfw === 1 : Boolean(prev?.nsfw ?? false),
      hasCloudflare: meta?.hasCloudflare !== undefined ? meta.hasCloudflare === 1 : Boolean(prev?.hasCloudflare ?? false),
      ...(apk ? { apkName: apk } : {}),
      ...(version ? { versionName: version } : {}),
      ...(code !== undefined ? { versionCode: code } : {}),
      ...(broken ? { broken } : {}),
    });
  }

  await Bun.write(join(ROOT, "server", "catalog.json"), JSON.stringify(catalog, null, 2) + "\n");

  // Extension launcher icons: keiyoushi/extensions-source CDN -> server/icons/<pkg>.png.
  // Deterministic path from pkg (eu.kanade.tachiyomi.extension.<lang>.<name>);
  // 404/offline keeps the route's placeholder. Re-download with --force-icons.
  const iconsDir = join(ROOT, "server", "icons");
  const force = process.argv.includes("--force-icons");
  let fetched = 0, failed = 0;
  for (const c of catalog) {
    const pkg = c.pkg as string;
    if (!pkg.startsWith("eu.kanade.tachiyomi.extension.")) continue; // synthetic pkgs have no upstream icon
    const dest = join(iconsDir, `${pkg}.png`);
    if (!force && existsSync(dest)) continue;
    const parts = pkg.split(".");
    const iconUrl = `https://cdn.jsdelivr.net/gh/keiyoushi/extensions-source@main/src/${parts[4]}/${parts[5]}/res/mipmap-xhdpi/ic_launcher.png`;
    try {
      const res = await fetch(iconUrl, { signal: AbortSignal.timeout(15_000) });
      if (!res.ok || !res.headers.get("content-type")?.includes("image")) throw new Error(String(res.status));
      mkdirSync(iconsDir, { recursive: true });
      await Bun.write(dest, new Uint8Array(await res.arrayBuffer()));
      fetched++;
    } catch {
      failed++;
    }
  }

  const imports = catalog.map((c, i) => `import S${i} from "../${c.file as string}";`).join("\n");
  const map = catalog.map((c, i) => `  ${JSON.stringify(c.file)}: S${i},`).join("\n");
  await Bun.write(
    join(ROOT, "server", "sources.gen.ts"),
    `// GENERATED by scripts/gen-catalog.ts — do not edit.\nimport type { Source } from "../sdk/source.ts";\n\n${imports}\n\nexport const MODULES: Record<string, new () => Source> = {\n${map}\n};\n`,
  );

  console.log(`catalog: ${catalog.length} sources -> server/catalog.json + server/sources.gen.ts (index: ${repo.origin}, ${byId.size} ids joined; icons: ${fetched} new, ${failed} failed)`);
}

main();
void relative;
