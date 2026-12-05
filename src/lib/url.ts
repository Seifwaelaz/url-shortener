export class InvalidUrlError extends Error {}

const MAX_URL_LENGTH = 2048;

/**
 * Validates and normalizes a destination URL.
 * - only http(s): blocks `javascript:`, `data:`, `file:` and similar
 * - no embedded credentials (`https://user:pass@host`), a common phishing trick
 * - no links back to this service, which would create redirect loops
 */
export function normalizeDestination(input: string, ownHosts: string[] = []): string {
  const trimmed = input.trim();
  if (trimmed.length > MAX_URL_LENGTH) throw new InvalidUrlError("URL is too long");

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new InvalidUrlError("Not a valid URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new InvalidUrlError("Only http and https URLs are allowed");
  }
  if (url.username || url.password) {
    throw new InvalidUrlError("URLs with credentials are not allowed");
  }
  if (ownHosts.some((h) => h.toLowerCase() === url.host.toLowerCase())) {
    throw new InvalidUrlError("Cannot shorten a link to this service");
  }
  return url.toString();
}
