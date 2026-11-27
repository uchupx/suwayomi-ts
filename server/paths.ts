import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** Repo root, resolved from this file (server/paths.ts). */
export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
