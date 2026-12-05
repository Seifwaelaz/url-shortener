import { describe, expect, it } from "vitest";
import {
  generateCode,
  generateToken,
  hashToken,
  isValidAlias,
  tokenMatches,
} from "../src/lib/codes.js";
import { InvalidUrlError, normalizeDestination } from "../src/lib/url.js";
import { loadConfig } from "../src/config.js";

describe("codes", () => {
  it("generates base62 codes of the requested length", () => {
    const codes = new Set(Array.from({ length: 1000 }, () => generateCode()));
    expect(codes.size).toBe(1000);
    for (const c of codes) expect(c).toMatch(/^[0-9A-Za-z]{7}$/);
    expect(generateCode(10)).toHaveLength(10);
  });

  it("validates aliases and blocks reserved paths", () => {
    expect(isValidAlias("my-link_1")).toBe(true);
    expect(isValidAlias("ab")).toBe(false);
    expect(isValidAlias("has space")).toBe(false);
    expect(isValidAlias("API")).toBe(false);
    expect(isValidAlias("health")).toBe(false);
  });

  it("matches tokens against their stored hash only", () => {
    const token = generateToken();
    const stored = hashToken(token);
    expect(stored).not.toContain(token);
    expect(tokenMatches(token, stored)).toBe(true);
    expect(tokenMatches(generateToken(), stored)).toBe(false);
  });
});

describe("normalizeDestination", () => {
  it("normalizes valid URLs", () => {
    expect(normalizeDestination("  https://Example.com  ")).toBe("https://example.com/");
  });

  it.each(["javascript:alert(1)", "data:text/html,hi", "file:///etc/passwd", "nope"])(
    "rejects %s",
    (url) => {
      expect(() => normalizeDestination(url)).toThrow(InvalidUrlError);
    },
  );

  it("rejects overly long URLs and links to our own host", () => {
    expect(() => normalizeDestination(`https://a.com/${"x".repeat(2100)}`)).toThrow(/too long/);
    expect(() => normalizeDestination("https://SHO.rt/x", ["sho.rt"])).toThrow(/this service/);
  });
});

describe("loadConfig", () => {
  it("applies defaults and treats empty strings as unset", () => {
    const c = loadConfig({ REDIS_URL: "", CACHE_ENABLED: "false" });
    expect(c.REDIS_URL).toBeUndefined();
    expect(c.CACHE_ENABLED).toBe(false);
    expect(c.PORT).toBe(3000);
  });

  it("refuses to start on Vercel without real data stores", () => {
    expect(() => loadConfig({ VERCEL: "1" })).toThrow(/must be set on Vercel/);
  });
});
