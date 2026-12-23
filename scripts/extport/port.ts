#!/usr/bin/env bun
/**
 * extport — deterministic core of the apk -> TS porting pipeline.
 *
 *   bun scripts/extport/port.ts tools                    # fetch dex2jar + cfr + apktool
 *   bun scripts/extport/port.ts list --lang id,en        # filter extension index
 *   bun scripts/extport/port.ts list --grep nhentai      # name OR packageName match
 *   bun scripts/extport/port.ts port all.akuma           # fetch apk + decompile + BRIEF.md
 *
 * Output per package, under work/<pkg>/:
 *   app.apk           downloaded artifact
 *   classes.jar       dex2jar output (JVM bytecode)
 *   src/              CFR decompiled Java (readable logic)
 *   manifest/         decoded AndroidManifest.xml (entry class, lib version)
 *   BRIEF.md          port brief: entry classes, methods, selectors, risk flags
 *
 * LLM step (manual): give src/ + BRIEF.md to a model, get a TS source against
 * the suwayomi-ts SDK. Live verification runs once the SDK harness exists.
 */
import { $ } from "bun";
import { existsSync, mkdirSync, writeFileSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..", "..");
const TOOLS = join(ROOT, "tools");
const WORK = join(ROOT, "work");

// keiyoushi's live repo index is the one that ships current versions; the legacy
// Mihon-shape mirror is frozen at v1.4.x and only kept as a --repo escape hatch
// (and as the only source of hasCloudflare).
const REPO_INDEX = "https://raw.githubusercontent.com/keiyoushi/extensions/repo/index.json";
const LEGACY_INDEX =
  "https://raw.githubusercontent.com/BBlackBunny/Tachiyomi-extensions/refs/heads/repo/index.min.json";
const DEFAULT_INDEX = REPO_INDEX;
const APK_BASE =
  "https://raw.githubusercontent.com/BBlackBunny/Tachiyomi-extensions/refs/heads/repo/apk/";

const TOOLS_URLS = {
  dexTools:
    "https://github.com/ThexXTURBOXx/dex2jar/releases/download/2.4.39/dex-tools-2.4.39.zip",
  cfr: "https://www.benf.org/other/cfr/cfr-0.152.jar",
  apktool:
    "https://github.com/iBotPeaches/Apktool/releases/download/v3.0.1/apktool_3.0.1.jar",
};

function arg(flag: string): string | undefined {
  const i = process.argv.indexOf(flag);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function ensureTools() {
  mkdirSync(TOOLS, { recursive: true });
  const d2j = join(TOOLS, "dex-tools-2.4.39", "d2j-dex2jar.sh");
  if (!existsSync(d2j)) {
    console.log("downloading dex-tools...");
    await $`curl -sfL ${TOOLS_URLS.dexTools} -o ${join(TOOLS, "dex-tools.zip")}`;
    await $`unzip -oq ${join(TOOLS, "dex-tools.zip")} -d ${TOOLS}`;
  }
  await $`find ${join(TOOLS, "dex-tools-2.4.39")} -name "*.sh" -exec chmod +x {} +`;
  for (const [name, url] of [
    ["cfr.jar", TOOLS_URLS.cfr],
    ["apktool.jar", TOOLS_URLS.apktool],
  ] as const) {
    const dest = join(TOOLS, name);
    if (!existsSync(dest)) {
      console.log(`downloading ${name}...`);
      await $`curl -sfL ${url} -o ${dest}`;
    }
  }
}

interface IndexSource {
  id: string;
  name: string;
  language: string;
  baseUrl: string;
}
/** One extension as port.ts needs it, whichever index it came from. */
interface ExtRow {
  pkg: string;
  name: string;
  lang: string;
  version: string;
  apk?: string;
  apkUrl?: string;
  sources: IndexSource[];
}

interface LegacySource {
  id: string;
  name: string;
  language?: string;
  baseUrl?: string;
}
interface LegacyEntry {
  pkg: string;
  name?: string;
  lang?: string;
  version?: string;
  apk?: string;
  sources?: LegacySource[];
}
interface RepoSource {
  id: string;
  name: string;
  language?: string;
  homeUrl?: string;
}
interface RepoExt {
  packageName: string;
  name?: string;
  versionName?: string;
  resources?: { apkUrl?: string };
  sources?: RepoSource[];
}

const text = (value: unknown, fallback = ""): string => (typeof value === "string" ? value : fallback);

/**
 * Both published shapes -> one flat row list:
 *   legacy  [{pkg, name, lang, version, apk, sources:[{id,name,language,baseUrl}]}]
 *   repo    {extensionList:{extensions:[{packageName, name, versionName, resources.apkUrl,
 *            sources:[{id,name,language,homeUrl}]}]}}
 */
function normalizeIndex(json: unknown): ExtRow[] {
  if (Array.isArray(json)) {
    return json.map((item) => {
      const e = item as LegacyEntry; // index rows are objects; every field is read via text()
      const sources = Array.isArray(e.sources) ? e.sources : [];
      return {
        pkg: text(e.pkg),
        name: text(e.name),
        lang: text(e.lang, "all"),
        version: text(e.version),
        apk: typeof e.apk === "string" ? e.apk : undefined,
        sources: sources.map((s) => ({
          id: text(s.id),
          name: text(s.name),
          language: text(s.language, "all"),
          baseUrl: text(s.baseUrl),
        })),
      };
    });
  }

  if (!json || typeof json !== "object" || !("extensionList" in json)) {
    throw new Error("unrecognized index schema (not a list, no extensionList)");
  }
  const list = json.extensionList;
  if (!list || typeof list !== "object" || !("extensions" in list) || !Array.isArray(list.extensions)) {
    throw new Error("unrecognized index schema (extensionList.extensions is not a list)");
  }

  return list.extensions.map((item) => {
    const e = item as RepoExt; // ditto
    const sources = Array.isArray(e.sources) ? e.sources : [];
    const apkUrl = text(e.resources?.apkUrl);
    return {
      pkg: text(e.packageName),
      name: text(e.name),
      lang: text(sources[0]?.language, "all"),
      version: text(e.versionName),
      apkUrl: apkUrl || undefined,
      apk: apkUrl ? apkUrl.slice(apkUrl.lastIndexOf("/") + 1) : undefined,
      sources: sources.map((s) => ({
        id: text(s.id),
        name: text(s.name),
        language: text(s.language, "all"),
        baseUrl: text(s.homeUrl),
      })),
    };
  });
}

async function getIndex(): Promise<ExtRow[]> {
  mkdirSync(WORK, { recursive: true });
  const url = arg("--repo") ?? DEFAULT_INDEX;
  const cache = join(WORK, url === LEGACY_INDEX ? "index.min.json" : "index.repo.json");
  const refresh = process.argv.includes("--refresh") || !existsSync(cache);
  let json: unknown;
  if (refresh) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`index fetch failed: ${res.status} ${res.url}`);
    try {
      json = JSON.parse(await res.text());
    } catch {
      throw new Error("index is not JSON (protobuf/tachiyomix format? different schema)");
    }
  } else {
    json = JSON.parse(readFileSync(cache, "utf8"));
  }

  // an empty/unrecognized body must never clobber a usable cache
  const rows = normalizeIndex(json);
  if (!rows.length) throw new Error("index has no extensions");
  if (refresh) writeFileSync(cache, JSON.stringify(json));
  return rows;
}

async function cmdList() {
  const langs = arg("--lang")?.split(",").map((s) => s.trim());
  // published package names drift from source names (VoraToon ships as id.komikcast),
  // so --grep matches either
  const grep = arg("--grep")?.toLowerCase();
  const exts = await getIndex();
  const rows = exts
    .filter((e) => !langs || langs.includes(e.lang))
    .filter((e) => !grep || e.pkg.toLowerCase().includes(grep) || String(e.name ?? "").toLowerCase().includes(grep))
    .map(
      (e) =>
        `${e.lang}\t${e.pkg.replace("eu.kanade.tachiyomi.extension.", "")}\t${e.name}\tv${e.version}`,
    );
  console.log(rows.join("\n"));
  console.log(`\n${rows.length} of ${exts.length} extensions`);
}

function listFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true })
    .map(String)
    .filter((f) => f.endsWith(".java"))
    .map((f) => join(dir, f));
}

const RISK_PATTERNS: Array<[RegExp, string]> = [
  [/android\.webkit|WebView|CookieManager/, "H: android.webkit (cookie/webview) — needs host shim"],
  [/javax\.crypto|Cipher|SecretKeySpec|IvParameterSpec/, "H: AES — map to node:crypto, check mode/padding"],
  [/MessageDigest/, "M: MD5/SHA — node:crypto.digest"],
  [/Interceptor/, "M: custom okhttp interceptor — SDK interceptor slot"],
  [/SimpleDateFormat/, "M: Java date pattern — rewrite manually"],
  [/Base64/, "L: Base64 — Buffer"],
  [/org\.json|JSONObject/, "M: org.json → JSON.parse, watch optString null-semantics"],
  [/Jsoup/, "L: jsoup selectors — SDK jsoup adapter"],
  [/Pattern\.compile/, "M: java regex — check possessive/\\G/(?i)"],
  [/Observable/, "L: rx shim → Promise"],
];

function makeBrief(pkgShort: string, apkName: string, dir: string, srcDir: string, manOut: string): string {
  const files = listFiles(srcDir);
  let entryClasses = "";
  let libVersion = "";
  const manPath = join(manOut, "AndroidManifest.xml");
  if (existsSync(manPath)) {
    const man = readFileSync(manPath, "utf8");
    entryClasses = [...man.matchAll(/tachiyomi\.extension\.class"\s+android:value="([^"]+)"/g)]
      .map((m) => m[1])
      .join(", ");
    libVersion = man.match(/android:versionName="([^"]+)"/)?.[1] ?? "";
  }
  if (!libVersion) {
    // apktool --only-manifest leaves resource-referenced attrs empty; the apk
    // filename embeds versionName (tachiyomi-<pkg>-v<lib>.<patch>.apk)
    libVersion = apkName.match(/-v(\d+\.\d+(?:\.\d+)?)/)?.[1] ?? "";
  }

  const lines: string[] = [
    `# Port brief: ${pkgShort}`,
    "",
    `- apk: \`${apkName}\``,
    `- lib version: ${libVersion || "?"} (Suwayomi gate: 1.3–1.6)`,
    `- entry class(es) from manifest: \`${entryClasses || "?"}\``,
    `- decompiled files: ${files.length}`,
    "",
    "## Classes & contract methods",
    "",
  ];
  const risks = new Set<string>();
  for (const f of files) {
    const code = readFileSync(f, "utf8");
    const rel = f.slice(srcDir.length + 1);
    const cls = code.match(/class\s+([\w$]+)([^{]*)/);
    if (cls) lines.push(`- \`${rel}\` → class ${cls[1]}${cls[2]!.replace(/\s+/g, " ").trim()}`);
    const methods = [...code.matchAll(/(?:public|protected)\s+(?:[\w.<>\[\], ?]+)\s+(\w+)\(/g)]
      .map((m) => m[1]!)
      .filter((n) => /^(get|fetch|popular|latest|search|manga|chapter|page|image|list)[A-Z]\w*|headersBuilder/.test(n) || /Parse$|Request$|FromElement$|Selector$/.test(n));
    if (methods.length) lines.push(`  - methods: ${[...new Set(methods)].join(", ")}`);
    const selectors = [...code.matchAll(/"(#|\.)[A-Za-z0-9 ._\-:*[\]='"()~]+?"/g)].map((m) => m[0]!);
    if (selectors.length) lines.push(`  - selectors seen: ${[...new Set(selectors)].slice(0, 12).join(" ")}`);
    for (const [re, note] of RISK_PATTERNS) if (re.test(code)) risks.add(note);
    const urls = [...code.matchAll(/"https?:\/\/[^"]+?"/g)].map((m) => m[0]!);
    if (urls.length) lines.push(`  - urls: ${[...new Set(urls)].slice(0, 6).join(" ")}`);
  }
  lines.push("", "## Risk flags", "");
  lines.push(risks.size ? [...risks].map((r) => `- ${r}`).join("\n") : "- none detected (simple scraper)");
  lines.push(
    "",
    "## LLM port instructions",
    "",
    "1. Port every `*Request` fn to URL+headers builder; every `*Parse`/`*FromElement` to",
    "   SDK selector/JSON mapping, keeping names identical to the Kotlin for auditability.",
    "2. Reproduce id as MD5(\"name.toLowerCase()/lang/versionId\"), first 8 bytes BIG-endian,",
    "   then & 0x7fffffffffffffff — positive 63-bit, use BigInt (Number corrupts digits >2^53).",
    "3. Java regex: rewrite possessive/atomic/\\G/(?i); jsoup pseudos via SDK adapter table.",
    "4. Date parsing: translate SimpleDateFormat patterns explicitly, no Date heuristics.",
    "5. List any behaviour you could not reproduce faithfully at the top of the TS file.",
  );
  return lines.join("\n") + "\n";
}

async function cmdPort(pkgShort: string) {
  await ensureTools();
  const pkg = pkgShort.startsWith("eu.")
    ? pkgShort
    : `eu.kanade.tachiyomi.extension.${pkgShort}`;
  const dir = join(WORK, pkgShort.replace(/\./g, "__"));
  mkdirSync(dir, { recursive: true });

  let apkName = arg("--apk");
  // the live repo index publishes absolute release URLs, the legacy mirror a file name
  let apkUrl: string | undefined;
  if (!apkName) {
    const exts = await getIndex();
    const hit = exts.find((e) => e.pkg === pkg);
    if (!hit) throw new Error(`${pkg} not in index (pass --apk NAME.apk or --refresh)`);
    apkName = String(hit.apk ?? "");
    apkUrl = hit.apkUrl;
  }
  const apkPath = join(dir, "app.apk");
  if (!existsSync(apkPath)) {
    const url = apkUrl ?? APK_BASE + apkName;
    console.log(`fetching ${url}...`);
    const res = await fetch(url);
    if (!res.ok) throw new Error(`apk fetch ${res.status}`);
    writeFileSync(apkPath, Buffer.from(await res.arrayBuffer()));
  }

  const jarPath = join(dir, "classes.jar");
  if (!existsSync(jarPath)) {
    console.log("dex2jar...");
    await $`${join(TOOLS, "dex-tools-2.4.39", "d2j-dex2jar.sh")} -f ${apkPath} -o ${jarPath}`;
  }

  const srcDir = join(dir, "src");
  if (!existsSync(srcDir)) {
    console.log("cfr decompile...");
    mkdirSync(srcDir);
    await $`java -jar ${join(TOOLS, "cfr.jar")} ${jarPath} --outputdir ${srcDir} --comments false`;
  }

  const manOut = join(dir, "manifest");
  if (!existsSync(join(manOut, "AndroidManifest.xml"))) {
    console.log("apktool manifest...");
    await $`java -jar ${join(TOOLS, "apktool.jar")} d -f --only-manifest ${apkPath} -o ${manOut}`;
  }

  writeFileSync(join(dir, "BRIEF.md"), makeBrief(pkgShort, apkName, dir, srcDir, manOut));
  console.log(`\ndone -> ${dir}/BRIEF.md`);
  console.log("next: feed src/*.java + BRIEF.md to the LLM for the TS source; then live-verify.");
}

async function main() {
  const [cmd, target] = process.argv.slice(2);
  switch (cmd) {
    case "tools":
      await ensureTools();
      console.log("tools ok");
      break;
    case "list":
      await cmdList();
      break;
    case "port":
      if (!target) throw new Error("usage: port <lang.pkg> [--apk NAME.apk]");
      await cmdPort(target);
      break;
    default:
      console.log(
        "commands: tools | list [--lang a,b] [--grep text] | port <lang.pkg> [--apk NAME] [--repo URL] [--refresh]",
      );
  }
}

await main();
