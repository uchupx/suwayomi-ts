#!/usr/bin/env bun
/**
 * extport — deterministic core of the apk -> TS porting pipeline.
 *
 *   bun scripts/extport/port.ts tools                    # fetch dex2jar + cfr + apktool
 *   bun scripts/extport/port.ts list --lang id,en        # filter extension index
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

const DEFAULT_INDEX =
  "https://raw.githubusercontent.com/BBlackBunny/Tachiyomi-extensions/refs/heads/repo/index.min.json";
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

async function getIndex(): Promise<any[]> {
  mkdirSync(WORK, { recursive: true });
  const cache = join(WORK, "index.min.json");
  if (!existsSync(cache) || process.argv.includes("--refresh")) {
    const res = await fetch(arg("--repo") ?? DEFAULT_INDEX);
    if (!res.ok) throw new Error(`index fetch failed: ${res.status} ${res.url}`);
    const text = await res.text();
    if (!text.startsWith("["))
      throw new Error("not a legacy JSON index (protobuf/tachiyomix format? different schema)");
    writeFileSync(cache, text);
  }
  return JSON.parse(readFileSync(cache, "utf8"));
}

async function cmdList() {
  const langs = arg("--lang")?.split(",").map((s) => s.trim());
  const exts = await getIndex();
  const rows = exts
    .filter((e) => !langs || langs.includes(e.lang))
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
  if (!apkName) {
    const exts = await getIndex();
    const hit = exts.find((e) => e.pkg === pkg);
    if (!hit) throw new Error(`${pkg} not in index (pass --apk NAME.apk or --refresh)`);
    apkName = String(hit.apk);
  }
  const apkPath = join(dir, "app.apk");
  if (!existsSync(apkPath)) {
    console.log(`fetching ${apkName}...`);
    const res = await fetch(APK_BASE + apkName);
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
      console.log("commands: tools | list [--lang a,b] | port <lang.pkg> [--apk NAME]");
  }
}

await main();
