/** Facade over the router + response helpers (plan file: server/http.ts). */
export { ApiError, router, type Ctx, type Handler } from "./router.ts";
export {
  badRequest,
  binary,
  bodyForm,
  bodyJson,
  empty200,
  json,
  notFound,
  notFoundErr,
  qp,
  qpBool,
  serverError,
  textError,
  unauthorized,
} from "./respond.ts";

import { router } from "./router.ts";
import type { Handler } from "./router.ts";

/** Register `GET/POST/... /api/v1/<path>`. */
export const api = (method: string, path: string, handler: Handler): void =>
  router.add(method, `/api/v1${path}`, handler);
