import { config } from "./config.ts";
import { runAll } from "./services/update.ts";

let timer: ReturnType<typeof setInterval> | null = null;

export function startScheduler(): void {
  const cfg = config();
  if (!cfg.autoUpdateLibrary || cfg.updateIntervalMin <= 0) return;
  stopScheduler();
  timer = setInterval(() => {
    void runAll().catch(() => undefined);
  }, cfg.updateIntervalMin * 60_000);
  timer.unref?.();
}

export function stopScheduler(): void {
  clearInterval(timer ?? undefined);
  timer = null;
}
