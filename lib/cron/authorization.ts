import { createHash, timingSafeEqual } from "node:crypto";

/**
 * Checks Vercel Cron's bearer token. Fails closed when no secret is configured. Both sides are
 * hashed to a fixed length first, because `timingSafeEqual` needs equal-length inputs and a
 * plain string comparison returns sooner the earlier the first wrong character appears.
 */
export function isCronAuthorized(
  authorizationHeader: string | null,
  cronSecret: string | undefined,
): boolean {
  if (!cronSecret || authorizationHeader === null) {
    return false;
  }

  const digest = (value: string) => createHash("sha256").update(value).digest();

  return timingSafeEqual(digest(authorizationHeader), digest(`Bearer ${cronSecret}`));
}
