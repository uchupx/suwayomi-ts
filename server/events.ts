import { config } from "./config.ts";

/**
 * Event bus: webhook fan-out (contract-independent Suwayomi-style events)
 * + WS /api/v1/update broadcast of the update status.
 */

export type EventKind = "chapter:added" | "manga:added" | "manga:removed" | "update:started" | "update:finished";

export interface UpdateStatus {
  running: boolean;
  categoryStatusMap: Record<string, unknown>;
  mangaStatusMap: Record<string, unknown>;
}

const status: UpdateStatus = { running: false, categoryStatusMap: {}, mangaStatusMap: {} };

export interface WsSocket {
  send(data: string): void;
}

export const updateSockets = new Set<WsSocket>();

export function updateSummary(): UpdateStatus {
  return status;
}

export function setStatus(patch: Partial<UpdateStatus>): void {
  Object.assign(status, patch);
  // contract §12.2 + Mari UpdateWsMessage: bare UpdateStatus, `running` top-level
  broadcast({ ...status });
}

export function broadcast(msg: unknown): void {
  const data = JSON.stringify(msg);
  for (const s of [...updateSockets]) {
    try {
      s.send(data);
    } catch (err) {
      console.warn(`update ws send failed, socket dropped: ${String(err)}`);
      updateSockets.delete(s);
    }
  }
}

export function emit(kind: EventKind, payload: Record<string, unknown>): void {
  const urls = config().webhooks;
  if (urls.length === 0) return;
  const body = JSON.stringify({ type: kind, ...payload });
  for (const url of urls) {
    post(url, body).catch(() => post(url, body).catch(() => undefined)); // one retry, fire-and-forget
  }
}

async function post(url: string, body: string): Promise<void> {
  await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body,
    signal: AbortSignal.timeout(15_000),
  });
}
