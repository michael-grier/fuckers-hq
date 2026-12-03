import { describe, expect, test } from "bun:test";
import {
  BunClient,
  createTransport,
  defaultStackParser,
  linkedErrorsIntegration,
  requestDataIntegration,
  Scope,
} from "@sentry/bun";
import { DrizzleQueryError } from "drizzle-orm/errors";

import { isSentryEnabled } from "@/lib/observability/sentry-enabled";
import {
  scrubSentryEvent,
  sentryDataCollection,
  sentryEnvironment,
} from "@/lib/observability/sentry-options";
import {
  getServerExceptionTags,
  normalizeServerException,
} from "@/lib/observability/server-context";

describe("server error capture contract", () => {
  test("builds only stable non-customer tags", () => {
    expect(
      getServerExceptionTags({
        area: "checkout",
        operation: "checkout.create-session",
      }),
    ).toEqual({
      "app.area": "checkout",
      "app.operation": "checkout.create-session",
    });
  });

  test("preserves Error instances", () => {
    const error = new Error("Stripe request failed.");

    expect(normalizeServerException(error)).toBe(error);
  });

  test("does not serialize unknown thrown values", () => {
    const error = normalizeServerException({ secret: "must-not-be-captured" });

    expect(error.message).toBe("A non-Error value was thrown.");
    expect(error.message).not.toContain("must-not-be-captured");
  });
});

describe("sentry enablement gate", () => {
  const dsn = "https://public@o0.ingest.us.sentry.io/0";

  test("reports from production deployments with a DSN", () => {
    expect(isSentryEnabled(dsn, "production", "production")).toBe(true);
  });

  test("stays off in development so local activity never reaches the production project", () => {
    expect(isSentryEnabled(dsn, "development", "production")).toBe(false);
    expect(isSentryEnabled(dsn, "test", "production")).toBe(false);
  });

  test.each([undefined, "development", "preview"])(
    "does not mistake a local or preview production build for a production deployment: %p",
    (deploymentEnv) => {
      expect(isSentryEnabled(dsn, "production", deploymentEnv)).toBe(false);
    },
  );

  test("stays off without a DSN", () => {
    expect(isSentryEnabled(undefined, "production", "production")).toBe(false);
    expect(isSentryEnabled("", "production", "production")).toBe(false);
  });
});

describe("sentry data collection", () => {
  // Sentry 11 collects each of these unless it is turned off, and here they would carry customer
  // emails, addresses, and order payloads.
  test("keeps customer data out of events", () => {
    expect(sentryDataCollection).toMatchObject({
      userInfo: false,
      cookies: false,
      httpBodies: [],
      databaseQueryData: false,
    });
  });
});

describe("sentry event scrubbing", () => {
  test("a failed order write reaches Sentry without the customer's email or address", async () => {
    const envelopes: string[] = [];
    const client = new BunClient({
      dsn: "https://public@o0.ingest.sentry.io/0",
      stackParser: defaultStackParser,
      integrations: [linkedErrorsIntegration(), requestDataIntegration()],
      dataCollection: sentryDataCollection,
      beforeSend: scrubSentryEvent,
      transport: (options) =>
        createTransport(options, async (request) => {
          envelopes.push(
            typeof request.body === "string"
              ? request.body
              : new TextDecoder().decode(request.body),
          );
          return {};
        }),
    });
    const scope = new Scope();
    scope.setClient(client);
    client.init();
    // A server action posted from an admin order search carries the search in its Referer.
    const searchUrl = "https://shop.test/admin/orders?q=jane.doe@example.com";
    scope.setSDKProcessingMetadata({
      normalizedRequest: {
        url: searchUrl,
        query_string: "q=jane.doe@example.com",
        headers: { referer: searchUrl },
      },
    });

    const error = new DrizzleQueryError(
      'insert into "orders" ("email", "shipping_address") values ($1, $2)',
      ["jane.doe@example.com", '{"line1":"123 Main St"}'],
      new Error("Customer jane.doe@example.com (alias jane.o'doe@example.com) could not be saved."),
    );
    // Next.js logs the error before Sentry captures it, so it also arrives as a console breadcrumb.
    scope.addBreadcrumb({
      category: "console",
      message: error.message,
      data: { arguments: [error], logger: "console" },
    });
    scope.captureException(error);
    await client.flush(1_000);

    const sent = envelopes.join("\n");
    expect(sent).toContain("Failed query: insert into");
    expect(sent).not.toContain("jane.doe");
    expect(sent).not.toContain("jane.o");
    expect(sent).not.toContain("123 Main St");
  });
});

describe("sentry environment", () => {
  test("keeps the Sentry 10 names that alert rules and saved searches filter on", () => {
    expect(sentryEnvironment("production")).toBe("vercel-production");
    expect(sentryEnvironment(undefined)).toBeUndefined();
  });
});
