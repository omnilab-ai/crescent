import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";

const here = path.dirname(fileURLToPath(import.meta.url));
// repo root .env (server/src -> server -> repo root)
dotenv.config({ path: path.resolve(here, "..", "..", ".env") });
// allow server-local overrides
dotenv.config();

function required(key: string, fallback: string): string {
  const v = process.env[key];
  return v === undefined || v === "" ? fallback : v;
}

export const config = {
  nodeEnv: required("NODE_ENV", "development"),
  host: required("HOST", "127.0.0.1"),
  port: Number(required("PORT", "4300")),
  databaseUrl: required(
    "DATABASE_URL",
    "postgres://crescent@127.0.0.1:5437/crescent"
  ),
  webOrigin: required("WEB_ORIGIN", "http://127.0.0.1:5180"),
  sessionTtlDays: Number(required("SESSION_TTL_DAYS", "30")),
};
