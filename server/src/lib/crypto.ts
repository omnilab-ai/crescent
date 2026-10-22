import bcrypt from "bcryptjs";
import crypto from "node:crypto";

export function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, 10);
}

export function verifyPassword(password: string, hash: string): Promise<boolean> {
  return bcrypt.compare(password, hash);
}

/** Agent bearer token, format cr_<43 base64url chars>. Returned once, never stored. */
export function generateAgentToken(): string {
  return "cr_" + crypto.randomBytes(32).toString("base64url");
}

export function sha256Hex(input: string): string {
  return crypto.createHash("sha256").update(input).digest("hex");
}

export function generateSessionToken(): string {
  return crypto.randomBytes(32).toString("base64url");
}
