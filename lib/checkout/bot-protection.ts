/**
 * Whether checkout runs Vercel BotID. The browser challenge and the server check both read this
 * build-time value, so they cannot disagree: a server that checks requests the browser never
 * challenged would refuse every checkout. BotID needs Vercel's OIDC token and serves its challenge
 * script through Vercel, so local dev and CI's `next start` leave it off.
 */
export const botProtectionEnabled =
  process.env.NEXT_PUBLIC_VERCEL_ENV === "production" ||
  process.env.NEXT_PUBLIC_VERCEL_ENV === "preview";

/** Requests the browser must send with BotID's challenge headers. */
export const botProtectedRoutes = [{ path: "/api/checkout", method: "POST" }];

/**
 * BotID resolves with no verdict, rather than throwing, when its service answers with an error.
 * Throwing here sends that case through the same reported fallback as any other BotID failure.
 */
export function readBotVerdict(verdict: { isBot?: unknown }): boolean {
  if (typeof verdict.isBot !== "boolean") {
    throw new Error("BotID returned no verdict.");
  }

  return verdict.isBot;
}
