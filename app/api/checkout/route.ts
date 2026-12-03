import { randomUUID } from "node:crypto";

import { checkBotId } from "botid/server";

import { createHostedCheckout } from "@/lib/checkout/create-hosted-checkout";
import { resolveDeliveryArea } from "@/lib/checkout/delivery";
import { toCheckoutErrorResponse } from "@/lib/checkout/error-response";
import { checkoutRepository } from "@/lib/checkout/repository";
import { parseAllowedShippingCountries } from "@/lib/checkout/shipping";
import { env, requireEnv } from "@/lib/env";
import { readJsonRequest } from "@/lib/http/read-json-request";
import { captureServerException } from "@/lib/observability/server";
import { getStripe } from "@/lib/stripe";

export const runtime = "nodejs";

const maxCheckoutRequestBytes = 16 * 1024;

/**
 * Asks Vercel BotID whether this checkout came from a bot. Off Vercel (local dev, CI's `next start`)
 * BotID has no OIDC token to call its service, so the check is skipped there.
 *
 * A BotID failure lets the request through: the Vercel Firewall rate limit and the per-checkout
 * quantity caps still apply, and refusing every sale during an outage would cost the shop more
 * than a missed bot. The failure is reported so a misconfiguration does not go unnoticed.
 */
async function isBotRequest(): Promise<boolean> {
  try {
    const { isBot } = await checkBotId({
      developmentOptions: { isDevelopment: !process.env.VERCEL, bypass: "HUMAN" },
    });

    return isBot;
  } catch (error) {
    captureServerException(error, {
      area: "checkout",
      operation: "checkout.bot-check",
    });

    return false;
  }
}

export async function POST(request: Request): Promise<Response> {
  if (await isBotRequest()) {
    return Response.json(
      { error: "We couldn't verify this checkout. Refresh the page and try again." },
      { status: 403 },
    );
  }

  const body = await readJsonRequest(request, maxCheckoutRequestBytes);

  if (!body.success) {
    return Response.json({ error: body.error }, { status: body.status });
  }

  try {
    return Response.json(
      await createHostedCheckout(
        body.data,
        {
          appUrl: requireEnv("NEXT_PUBLIC_APP_URL"),
          allowedCountries: parseAllowedShippingCountries(env.SHIPPING_ALLOWED_COUNTRIES),
          // Optional: unset means flat-rate shipping with no free-shipping tier.
          freeShippingThresholdCents: env.SHIPPING_FREE_THRESHOLD_CENTS,
          taxEnabled: env.STRIPE_TAX_ENABLED,
          deliveryArea: resolveDeliveryArea(env),
        },
        {
          repository: checkoutRepository,
          sessions: getStripe().checkout.sessions,
          createToken: randomUUID,
        },
      ),
    );
  } catch (error) {
    return toCheckoutErrorResponse(error, (unexpectedError) => {
      captureServerException(unexpectedError, {
        area: "checkout",
        operation: "checkout.create-session",
      });
    });
  }
}
