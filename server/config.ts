import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ROOT } from "./paths.ts";

/**
 * settings/server.json + env override. `settings()` exposes the flat §11
 * view (server.* keys) that the settings routes get/set; writes go back
 * to the JSON file so restarts keep them.
 */

export interface AppConfig {
  port: number;
  hostname: string;
  baseUrl: string;
  dataDir: string;
  dbPath: string;
  imageCacheDir: string;
  imageCacheMb: number;
  imageCacheTtlMin: number;
  updateIntervalMin: number;
  autoUpdateLibrary: boolean;
  flaresolverrUrl: string;
  proxyUrl: string;
  webhooks: string[];
  corsOrigins: string[];
}

const DEFAULTS: AppConfig = {
  port: 4567,
  hostname: "0.0.0.0",
  baseUrl: "",
  dataDir: join(ROOT, "data"),
  dbPath: "", // empty => dataDir/server.db
  imageCacheDir: "", // empty => dataDir/image-cache
  imageCacheMb: 200,
  imageCacheTtlMin: 60 * 24,
  updateIntervalMin: 12 * 60,
  autoUpdateLibrary: true,
  flaresolverrUrl: "",
  proxyUrl: "",
  webhooks: [],
  // SUI dev server + the public host; upstream reflects any origin, we allow-list
  // because there is no auth layer here to make that safe.
  corsOrigins: ["localhost:5173", "mari.uchupx.xyz"],
};

const SETTINGS_FILE = join(ROOT, "settings", "server.json");

let fileValues: Partial<AppConfig> = {};
// Env is a read-only overlay: setConfig persists `fileValues` only, so an
// env-provided value never bakes into server.json and dies with the env var.
let envValues: Partial<AppConfig> = {};

export function load(): void {
  if (existsSync(SETTINGS_FILE)) {
    fileValues = JSON.parse(readFileSync(SETTINGS_FILE, "utf8")) as Partial<AppConfig>;
  }
  const env = Bun.env;
  envValues = {};
  if (env.SUWAYOMI_PORT) envValues.port = Number(env.SUWAYOMI_PORT);
  if (env.SUWAYOMI_HOSTNAME) envValues.hostname = env.SUWAYOMI_HOSTNAME;
  if (env.SUWAYOMI_DATADIR) envValues.dataDir = env.SUWAYOMI_DATADIR;
  if (env.FLARESOLVERR_URL) envValues.flaresolverrUrl = env.FLARESOLVERR_URL;
  if (env.PROXY) envValues.proxyUrl = env.PROXY;
  if (env.SUWAYOMI_CORS_ORIGINS) {
    envValues.corsOrigins = env.SUWAYOMI_CORS_ORIGINS.split(",").map((s) => s.trim()).filter(Boolean);
  }
}

export function config(): AppConfig {
  const cfg = { ...DEFAULTS, ...fileValues, ...envValues };
  cfg.dbPath ||= join(cfg.dataDir, "server.db");
  cfg.imageCacheDir ||= join(cfg.dataDir, "image-cache");
  return cfg;
}

/** Persist one dotted key from the §11 settings surface, then reload caches. */
export function setConfig(key: string, value: unknown): void {
  const flat = settingsView();
  if (!(key in flat)) throw new Error(`unknown setting key: ${key}`);
  const back = FLAT_TO_FIELD[key]!;
  fileValues = { ...fileValues, [back]: value };
  Bun.write(SETTINGS_FILE, JSON.stringify(fileValues, null, 2));
}

export function getConfig(key: string): unknown {
  const flat = settingsView();
  if (!(key in flat)) throw new Error(`unknown setting key: ${key}`);
  return flat[key]!;
}

/** Flat Suwayomi-style key view of the config subset we actually honor. */
export function settingsView(): Record<string, unknown> {
  const cfg = config();
  return {
    "server.port": cfg.port,
    "server.host": cfg.hostname,
    "server.baseUrl": cfg.baseUrl,
    "serverdownloads.downloadDir": join(cfg.dataDir, "downloads"),
    "servercache.imageCacheSize": cfg.imageCacheMb,
    "servercache.cacheDownloadsMaxAge": String(cfg.imageCacheTtlMin * 60_000),
    "serverflaresolverr.enabled": cfg.flaresolverrUrl !== "",
    "serverflaresolverr.host": cfg.flaresolverrUrl,
    "serverflaresolverr.port": 0,
    "serverproxy.type": cfg.proxyUrl === "" ? "NONE" : "HTTP",
    "serverproxy.host": cfg.proxyUrl,
    "serverproxy.port": 0,
    "libraryupdateInterval": cfg.updateIntervalMin,
    "libraryautomode_update": cfg.autoUpdateLibrary,
    "librarywebhook.urls": cfg.webhooks,
  };
}

const FLAT_TO_FIELD: Record<string, keyof AppConfig> = {
  "server.port": "port",
  "server.host": "hostname",
  "server.baseUrl": "baseUrl",
  "servercache.imageCacheSize": "imageCacheMb",
  "servercache.cacheDownloadsMaxAge": "imageCacheTtlMin",
  "serverflaresolverr.host": "flaresolverrUrl",
  "serverproxy.host": "proxyUrl",
  "libraryupdateInterval": "updateIntervalMin",
  "libraryautomode_update": "autoUpdateLibrary",
  "librarywebhook.urls": "webhooks",
};
