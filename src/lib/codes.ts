import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";

const ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

/**
 * Random base62 code. 7 chars = 62^7 ≈ 3.5 trillion possibilities, so collisions
 * are rare and handled by retrying on the unique constraint. Random (not sequential)
 * codes also stop people from enumerating every link by counting upward.
 */
export function generateCode(length = 7): string {
  let out = "";
  for (let i = 0; i < length; i++) out += ALPHABET[randomInt(ALPHABET.length)];
  return out;
}

export const ALIAS_PATTERN = /^[A-Za-z0-9_-]{3,32}$/;

/** Paths that must never be claimable as a short code. */
export const RESERVED_CODES = new Set([
  "api",
  "health",
  "admin",
  "static",
  "assets",
  "dashboard",
  "favicon.ico",
  "robots.txt",
  "login",
  "signup",
]);

export function isValidAlias(alias: string): boolean {
  return ALIAS_PATTERN.test(alias) && !RESERVED_CODES.has(alias.toLowerCase());
}

export function generateToken(): string {
  return randomBytes(32).toString("base64url");
}

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** Constant-time comparison of a presented token against a stored hash. */
export function tokenMatches(token: string, storedHash: string): boolean {
  const a = Buffer.from(hashToken(token), "hex");
  const b = Buffer.from(storedHash, "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}
