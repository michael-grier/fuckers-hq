import * as Sentry from "@sentry/nextjs";
import { initBotId } from "botid/client/core";
import { botProtectedRoutes, botProtectionEnabled } from "@/lib/checkout/bot-protection";
import { isSentryEnabled } from "@/lib/observability/sentry-enabled";
import {
  scrubSentryEvent,
  sentryDataCollection,
  sentryEnvironment,
} from "@/lib/observability/sentry-options";

const dsn = process.env.NEXT_PUBLIC_SENTRY_DSN;

Sentry.init({
  dsn,
  enabled: isSentryEnabled(dsn, process.env.NODE_ENV, process.env.NEXT_PUBLIC_VERCEL_ENV),
  environment: sentryEnvironment(process.env.NEXT_PUBLIC_VERCEL_ENV),
  dataCollection: sentryDataCollection,
  beforeSend: scrubSentryEvent,
  tracesSampleRate: 0,
});

// Attaches BotID's challenge headers to checkout requests. The route rejects requests BotID
// classifies as bots, because each checkout holds stock until it is paid or expires.
if (botProtectionEnabled) {
  initBotId({ protect: botProtectedRoutes });
}

export const onRouterTransitionStart = Sentry.captureRouterTransitionStart;
