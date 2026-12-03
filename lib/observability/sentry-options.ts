import type * as Sentry from "@sentry/nextjs";

// Header names that can carry a client IP or user identity, matched as substrings. The SDK's
// built-in filter for keys, tokens, and other secrets still applies.
const identifyingKeys = { deny: ["forwarded", "-ip", "remote-", "via", "-user"] };
// Request headers add `referer`, which repeats the page URL, search text included, on every
// server action posted from that page.
const identifyingRequestKeys = { deny: [...identifyingKeys.deny, "referer"] };

// Query parameters are allowlisted because a search box puts whatever an operator types into the
// URL, and admin order search takes customer emails and names. Only the catalog and admin filter
// keys are kept, matched as substrings like every other collection rule.
const filterQueryKeys = {
  allow: ["category", "categories", "sort", "page", "status", "filter", "peek"],
};

/**
 * Event data the client, server, and edge SDKs may collect. Left unset, Sentry 11 attaches user
 * details, cookies, request and response bodies, and database query values, which here would
 * include customer emails, addresses, and order payloads. This keeps the restrictive baseline
 * Sentry 10 applied under `sendDefaultPii: false`.
 */
export const sentryDataCollection = {
  userInfo: false,
  cookies: false,
  httpHeaders: { request: identifyingRequestKeys, response: identifyingKeys },
  httpBodies: [],
  urlQueryParams: filterQueryKeys,
  genAI: { inputs: false, outputs: false },
  databaseQueryData: false,
  queues: false,
  graphQL: { document: false, variables: false },
} satisfies Parameters<typeof Sentry.init>[0]["dataCollection"];

/**
 * Sentry environment for events and build deploys on a Vercel deployment. Sentry 11 defaults to
 * the bare Vercel name (`production`); Sentry 10 used `vercel-production`, which existing alert
 * rules and saved searches filter on. Off Vercel this returns undefined, leaving the SDK default.
 */
export function sentryEnvironment(vercelEnv: string | undefined): string | undefined {
  return vercelEnv ? `vercel-${vercelEnv}` : undefined;
}

// Drizzle appends every bound parameter to a failed query's message, after a `params:` line.
const drizzleQueryParams = /\nparams: [\s\S]*$/;
const emailAddress = /[^\s@<>"(),;:]+@[^\s@<>"'(),;:]+\.[a-z]{2,}/gi;

function scrubErrorText(text: string): string {
  return text.replace(drizzleQueryParams, "\nparams: [redacted]").replace(emailAddress, "[email]");
}

/**
 * `beforeSend` hook for every runtime. `dataCollection` governs what the SDK collects, not the
 * text of an error, and error text is where customer data still leaks: a failed paid-order insert
 * carries the customer's email and shipping address in Drizzle's message, and provider errors can
 * echo an email address. This rewrites exception values, the event message, and breadcrumbs, which
 * pick up the same error when Next.js logs it to the console.
 */
export function scrubSentryEvent<T extends Sentry.Event>(event: T): T {
  for (const exception of event.exception?.values ?? []) {
    if (exception.value) {
      exception.value = scrubErrorText(exception.value);
    }
  }

  if (event.message) {
    event.message = scrubErrorText(event.message);
  }

  for (const breadcrumb of event.breadcrumbs ?? []) {
    if (breadcrumb.message) {
      breadcrumb.message = scrubErrorText(breadcrumb.message);
    }

    // Console breadcrumbs also keep the raw logged arguments, including the error object itself.
    if (breadcrumb.category === "console") {
      breadcrumb.data = undefined;
    }
  }

  return event;
}
