import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/**
 * Source.settings equivalent: JavaSharedPreferences key file
 * `<data>/settings/source_<id>.xml` re-homed as JSON. Strings-only surface
 * covers what ports actually read (okhttp3.Request prefs, custom UA, etc).
 */
export class SourcePreferences {
  private state: Record<string, string | boolean>;
  constructor(private file: string) {
    this.state = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
  }
  getString(key: string, fallback: string | null = null): string | null {
    const v = this.state[key];
    return typeof v === "string" ? v : fallback;
  }
  getBoolean(key: string, fallback = false): boolean {
    const v = this.state[key];
    return typeof v === "boolean" ? v : fallback;
  }
  put(key: string, value: string | boolean): void {
    this.state[key] = value;
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileSync(this.file, JSON.stringify(this.state, null, 2));
  }
  all(): Record<string, string | boolean> {
    return { ...this.state };
  }
}

const ROOT = join(import.meta.dir, "..", "settings");
const cache = new Map<bigint, SourcePreferences>();

/** Key convention `source_$id` from ConfigurableSource.kt:22. */
export function sourcePreferences(id: bigint): SourcePreferences {
  let prefs = cache.get(id);
  if (!prefs) {
    prefs = new SourcePreferences(join(ROOT, `source_${id}.json`));
    cache.set(id, prefs);
  }
  return prefs;
}
