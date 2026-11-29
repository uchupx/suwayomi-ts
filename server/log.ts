import { appendFileSync, existsSync, mkdirSync, renameSync, statSync } from "node:fs";
import { join } from "node:path";

/**
 * Tee console output to <dataDir>/logs/server.log. Stdout keeps working
 * unchanged (container `podman logs` stays authoritative); the file exists
 * for post-hoc inspection, matching where users expect Suwayomi's logs.
 * Size-based rotation: server.log -> server.log.1 (one generation, the
 * scheduler/startup noise is low). Writes are sync-append: low volume, and
 * crash paths must not lose their last lines.
 */

const MAX_BYTES = 10 * 1024 * 1024;

let logFile: string | null = null;

function format(args: unknown[]): string {
  return args
    .map((a) => {
      if (typeof a === "string") return a;
      if (a instanceof Error) return a.stack ?? a.message;
      return Bun.inspect(a);
    })
    .join(" ");
}

function append(level: string, args: unknown[]): void {
  if (!logFile) return;
  try {
    if (existsSync(logFile) && statSync(logFile).size + 512 > MAX_BYTES) {
      renameSync(logFile, logFile + ".1");
    }
    appendFileSync(logFile, `[${new Date().toISOString()}] ${level} ${format(args)}\n`);
  } catch {
    // unwritable/full volume: a tee logger must never take the server down —
    // degrade to stdout-only until restart
    logFile = null;
  }
}

export function initLogging(dataDir: string): void {
  const dir = join(dataDir, "logs");
  logFile = join(dir, "server.log");
  try {
    mkdirSync(dir, { recursive: true });
    if (!existsSync(logFile)) appendFileSync(logFile, "");
  } catch {
    logFile = null; // unwritable volume: stdout-only, db open() owns the loud failure
  }

  const native = {
    log: console.log.bind(console),
    info: console.info.bind(console),
    warn: console.warn.bind(console),
    error: console.error.bind(console),
    debug: console.debug.bind(console),
  } as const;
  for (const level of Object.keys(native) as (keyof typeof native)[]) {
    const orig = native[level];
    console[level] = (...args: unknown[]) => {
      orig(...args);
      append(level.toUpperCase(), args);
    };
  }
}
