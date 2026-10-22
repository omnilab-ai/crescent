import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { config } from "../config.js";
import * as schema from "./schema.js";

export const pg = postgres(config.databaseUrl, { max: 10 });
export const db = drizzle(pg, { schema });
