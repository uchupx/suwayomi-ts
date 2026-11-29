import { appendFileSync, mkdirSync, renameSync, statSync } from "node:fs";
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
    const st = statSync(logFile);
    if (st.size + 512 > MAX_BYTES) {
      renameSync(logFile, logFile + ".1");
    }
  } catch {
    /* first write: file may not exist yet */
  }
  appendFileSync(logFile, `[${new Date().toISOString()}] ${level} ${format(args)}\n`);
}

export function initLogging(dataDir: string): void {
  const dir = join(dataDir, "logs");
  mkdirSync(dir, { recursive: true });
  logFile = join(dir, "server.log");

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
