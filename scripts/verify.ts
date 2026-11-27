/**
 * Live port verifier: popular -> details -> chapters -> pages -> image url -> image http.
 *
 *   bun scripts/verify.ts sources/all/akuma.ts --expect-id 1843646695111412994
 *
 * Exit 0 only when every stage produced non-empty, sane output against the
 * real site. This is the gate for the bulk-port conveyor.
 */
import { resolve } from "node:path";
import type { HttpSource } from "../sdk/source.ts";
import type { Page } from "../sdk/models.ts";
import type { Headers } from "../sdk/network.ts";

type ImageRequestable = { imageUrlRequest(page: Page): { headers: Headers } };

const [sourceArg, ...flags] = process.argv.slice(2);
if (!sourceArg) {
  console.error("usage: bun scripts/verify.ts <source-file.ts> [--expect-id N]");
  process.exit(2);
}

function flag(name: string): string | undefined {
  const i = flags.indexOf(name);
  return i >= 0 ? flags[i + 1] : undefined;
}

const failures: string[] = [];
async function stage<T>(name: string, fn: () => Promise<T>, summary: (v: T) => string): Promise<T | undefined> {
  try {
    const value = await fn();
    console.log(`  ok  ${name.padEnd(12)} ${summary(value)}`);
    return value;
  } catch (err) {
    failures.push(name);
    console.error(`FAIL  ${name.padEnd(12)} ${(err as Error).message}`);
    return undefined;
  }
}

function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(msg);
}

// Runtime-selected source file from CLI argv — plugin loading; static import impossible.
const mod = await import(resolve(sourceArg));
// Plugin boundary: the default export is a user-supplied Source subclass; static type unknown.
const Ctor = mod.default as (new () => HttpSource) | undefined;
if (!Ctor) throw new Error(`${sourceArg} has no default export`);
const src = new Ctor();

console.log(`${src.name} [${src.lang}] id=${src.id} versionId=${src.versionId}`);

const expectId = flag("--expect-id");
if (expectId) {
  assert(BigInt(expectId) === BigInt(src.id), `id mismatch: got ${src.id}, index says ${expectId}`);
  console.log("  ok  id-check    matches legacy index");
}

let imageUrl = "";
try {
  const popular = await stage("popular", async () => {
    const p = await src.getPopularManga(1);
    assert(p.mangas.length > 0, "0 manga parsed");
    return p;
  }, (p) => `${p.mangas.length} manga, hasNext=${p.hasNextPage}`);
  if (!popular) throw new Error("popular failed");

  const first = popular.mangas[0]!;
  console.log(`      first:      "${first.title}" ${first.url}`);

  const details = await stage("details", async () => {
    const d = await src.getMangaDetails(first);
    assert(d.title.length > 0, "empty title");
    return d;
  }, (d) => `status=${d.status} genres=${d.genre ? d.genre.split(",").length : 0} desc=${(d.description ?? "").slice(0, 30)}...`);
  if (!details) throw new Error("details failed");

  const chapters = await stage("chapters", () => src.getChapterList(details), (c) => `${c.length} chapter, first="${c[0]?.name}" ${c[0]?.url}`);
  if (!chapters?.length) throw new Error("chapters failed");

  const pages = await stage("pages", () => src.getPageList(chapters[0]!), (p) => `${p.length} page, first=${p[0]?.url}`);
  if (!pages?.length) throw new Error("pages failed");

  imageUrl = await stage("image-url", () => src.getImageUrl(pages[0]!), (u) => u.slice(0, 80)).then((v) => v ?? "");
  if (!imageUrl) throw new Error("image url failed");

  await stage("image-http", async () => {
    // Build through the source's own imageUrlRequest so per-image headers
    // (Referer hotlink tricks on CDNs) are honored; fetch still targets the
    // resolved imageUrl, mirroring the previous generic behavior otherwise.
    const page = pages[0]!;
    page.imageUrl = imageUrl;
    // imageUrlRequest is protected in HttpSource's type but always present at
    // runtime; expose it to pick up per-image headers.
    const builder = src as unknown as ImageRequestable;
    const headers = Object.fromEntries(builder.imageUrlRequest(page).headers.entries());
    const res = await fetch(imageUrl, { headers, redirect: "follow", signal: AbortSignal.timeout(30_000) });
    assert(res.status < 400, `image HTTP ${res.status}`);
    await res.body?.cancel();
    return res.status;
  }, (s) => `HTTP ${s}`);
} catch {
  // stage already recorded it
}

console.log(
  failures.length === 0
    ? `\nPASS ${sourceArg}`
    : `\nFAIL ${sourceArg} at: ${failures.join(", ")}`,
);
process.exit(failures.length === 0 ? 0 : 1);
