import type Stripe from "stripe";
import { z } from "zod";
import type { DeliveryArea } from "@/lib/checkout/delivery";
import {
  buildStripeLineItemsFromSnapshots,
  getCheckoutSnapshotSubtotalCents,
} from "@/lib/checkout/items";
import {
  type AllowedShippingCountry,
  buildShippingOptions,
  resolveShippingRate,
} from "@/lib/checkout/shipping";
import type { FulfillmentMethod, JsonRecord, PendingCheckoutLineSnapshot } from "@/lib/db/schema";
import type { CartLine } from "@/lib/validators/cart";
import { checkoutSchema, pendingCheckoutMetadataSchema } from "@/lib/validators/cart";

import { CheckoutError } from "./errors";

// Unpaid checkouts hold stock for this long, so keep it short. Stripe rejects an `expires_at`
// under 30 minutes from Session creation; the extra 5 minutes covers request latency and an
// immediate retry that replays the persisted `expires_at`.
const pendingCheckoutLifetimeMs = 35 * 60 * 1000;
const provisioningReconcileDelayMs = 5 * 60 * 1000;

export type CheckoutReservation = {
  pendingCheckoutToken: string;
  reservationToken: string;
  stripeCreateIdempotencyKey: string;
  stripeSessionId: string | null;
  stripeSessionParams: JsonRecord | null;
  expiresAt: Date;
  fulfillmentMethod: FulfillmentMethod;
  lineItems: PendingCheckoutLineSnapshot[];
};

export type CheckoutRepository = {
  reserveCheckout: (checkout: {
    requestId: string;
    pendingCheckoutToken: string;
    reservationToken: string;
    items: CartLine[];
    fulfillmentMethod: FulfillmentMethod;
    expiresAt: Date;
    nextReconcileAt: Date;
  }) => Promise<CheckoutReservation>;
  prepareStripeSession: (
    reservationToken: string,
    params: Stripe.Checkout.SessionCreateParams,
  ) => Promise<Stripe.Checkout.SessionCreateParams>;
  linkStripeSession: (reservationToken: string, stripeSessionId: string) => Promise<void>;
  releaseSessionCreationFailure: (reservationToken: string, releasedAt: Date) => Promise<boolean>;
};

export type CheckoutSessionClient = {
  create: (
    params: Stripe.Checkout.SessionCreateParams,
    options: { idempotencyKey: string; apiVersion?: string },
  ) => Promise<Pick<Stripe.Checkout.Session, "id" | "url">>;
};

export type HostedCheckoutSettings = {
  appUrl: string;
  allowedCountries: AllowedShippingCountry[];
  /** Omitted when the store charges a flat rate with no free-shipping tier. */
  freeShippingThresholdCents?: number;
  taxEnabled: boolean;
  deliveryArea: DeliveryArea | null;
};

type HostedCheckoutDependencies = {
  repository: CheckoutRepository;
  sessions: CheckoutSessionClient;
  createToken: () => string;
  now?: () => Date;
  isDefinitiveSessionCreationFailure?: (error: unknown) => boolean;
};

export async function createHostedCheckout(
  input: unknown,
  settings: HostedCheckoutSettings,
  dependencies: HostedCheckoutDependencies,
): Promise<{ url: string }> {
  const { items, requestId, fulfillmentMethod } = checkoutSchema.parse(input);

  // Availability is decided here, on the server, so a crafted request cannot select local
  // delivery while it is turned off and skip the shipping charge.
  if (fulfillmentMethod === "delivery" && !settings.deliveryArea) {
    throw new CheckoutError("Local delivery is not available.", 400);
  }

  const now = dependencies.now?.() ?? new Date();
  const reservation = await dependencies.repository.reserveCheckout({
    requestId,
    pendingCheckoutToken: dependencies.createToken(),
    reservationToken: dependencies.createToken(),
    items,
    fulfillmentMethod,
    expiresAt: new Date(now.getTime() + pendingCheckoutLifetimeMs),
    nextReconcileAt: new Date(now.getTime() + provisioningReconcileDelayMs),
  });
  // A retry of a pre-profile reservation can still reuse its immutable, persisted Stripe request.
  const proposedParams = reservation.stripeSessionParams
    ? parsePersistedStripeSessionParams(reservation.stripeSessionParams, reservation)
    : buildStripeSessionParams(reservation, settings);
  const sessionParams = await dependencies.repository.prepareStripeSession(
    reservation.reservationToken,
    proposedParams,
  );
  let session: Awaited<ReturnType<CheckoutSessionClient["create"]>>;

  try {
    session = await dependencies.sessions.create(
      sessionParams,
      persistedSessionRequestOptions(sessionParams, reservation.stripeCreateIdempotencyKey),
    );
  } catch (error) {
    const isDefinitiveFailure =
      dependencies.isDefinitiveSessionCreationFailure?.(error) ??
      isDefinitiveStripeSessionCreationFailure(error);

    if (isDefinitiveFailure) {
      await dependencies.repository.releaseSessionCreationFailure(
        reservation.reservationToken,
        dependencies.now?.() ?? new Date(),
      );
    }

    throw error;
  }

  await dependencies.repository.linkStripeSession(reservation.reservationToken, session.id);

  if (!session.url) {
    throw new CheckoutError("Stripe did not return a hosted Checkout URL.", 500);
  }

  return { url: session.url };
}

export function buildStripeSessionParams(
  reservation: Pick<
    CheckoutReservation,
    "pendingCheckoutToken" | "reservationToken" | "expiresAt" | "lineItems" | "fulfillmentMethod"
  >,
  settings: HostedCheckoutSettings,
): Stripe.Checkout.SessionCreateParams {
  const appUrl = settings.appUrl.replace(/\/$/, "");
  const isDelivery = reservation.fulfillmentMethod === "delivery";

  return {
    mode: "payment",
    // An allow-list limits Stripe's dynamic payment methods to cards, so pay-later options such as
    // Affirm and Klarna cannot reach checkout from a Dashboard toggle. "card" still covers the
    // Apple Pay and Google Pay wallets. Requests persisted before this parameter replaced
    // `payment_method_types` (API 2026-09-30.endive) replay unchanged: Stripe returns the cached
    // Session for a matching idempotent request, and rewriting them would fail with an
    // idempotency error instead.
    allowed_payment_method_types: ["card"],
    client_reference_id: reservation.reservationToken,
    line_items: buildStripeLineItemsFromSnapshots(reservation.lineItems),
    automatic_tax: { enabled: settings.taxEnabled },
    ...(isDelivery
      ? {
          // Local delivery is offered within one Canadian service area only, so the address is
          // collected for Canada alone regardless of the shipping allowlist. Stripe cannot
          // restrict below country level; the operator verifies the area when arranging the
          // drop-off. Offering no shipping_options keeps delivery free of shipping charges.
          shipping_address_collection: {
            allowed_countries: ["CA" as const],
          },
        }
      : {
          shipping_address_collection: {
            allowed_countries: settings.allowedCountries,
          },
          shipping_options: buildShippingOptions(
            getCheckoutSnapshotSubtotalCents(reservation.lineItems),
            {
              rateCents: resolveShippingRate(reservation.lineItems),
              freeThresholdCents: settings.freeShippingThresholdCents,
            },
          ),
        }),
    ...(isDelivery && settings.deliveryArea
      ? {
          custom_text: {
            submit: {
              message: `Local delivery is available within ${settings.deliveryArea.areaName} only. We'll contact you after checkout to arrange a delivery time.`,
            },
          },
        }
      : {}),
    success_url: `${appUrl}/order/success?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${appUrl}/cart`,
    expires_at: Math.floor(reservation.expiresAt.getTime() / 1000),
    after_expiration: {
      recovery: {
        enabled: false,
      },
    },
    metadata: {
      pendingCheckoutToken: reservation.pendingCheckoutToken,
      reservationToken: reservation.reservationToken,
      fulfillmentMethod: reservation.fulfillmentMethod,
    },
  };
}

const persistedStripeSessionParamsSchema = z
  .object({
    mode: z.literal("payment"),
    client_reference_id: z.string().min(1),
    expires_at: z.number().int().positive(),
    line_items: z.array(z.unknown()).min(1),
    metadata: pendingCheckoutMetadataSchema,
  })
  .passthrough();

export function parsePersistedStripeSessionParams(
  input: unknown,
  reservation: Pick<
    CheckoutReservation,
    "pendingCheckoutToken" | "reservationToken" | "expiresAt" | "fulfillmentMethod"
  >,
): Stripe.Checkout.SessionCreateParams {
  const parsed = persistedStripeSessionParamsSchema.safeParse(input);

  if (
    !parsed.success ||
    parsed.data.client_reference_id !== reservation.reservationToken ||
    parsed.data.metadata.pendingCheckoutToken !== reservation.pendingCheckoutToken ||
    parsed.data.metadata.reservationToken !== reservation.reservationToken ||
    // Sessions persisted before the fulfillment choice existed carry no method and are always
    // shipping.
    (parsed.data.metadata.fulfillmentMethod ?? "shipping") !== reservation.fulfillmentMethod ||
    parsed.data.expires_at !== Math.floor(reservation.expiresAt.getTime() / 1000)
  ) {
    throw new CheckoutError("Persisted Stripe Session request is invalid.", 500);
  }

  return parsed.data as unknown as Stripe.Checkout.SessionCreateParams;
}

/** The API version Stripe 19 sent with Checkout requests persisted before the Endive upgrade. */
const PRE_ENDIVE_API_VERSION = "2025-10-29.clover";

/**
 * Stripe request options for creating a Session from a persisted request. A request persisted
 * before the Endive upgrade still carries `payment_method_types`, which Endive rejects, so it is
 * sent on the API version it was built for. Its parameters and idempotency key stay unchanged:
 * Stripe returns the Session it already created, or creates one if the request never arrived.
 * Remove once every request persisted before the upgrade has expired.
 */
export function persistedSessionRequestOptions(
  params: Stripe.Checkout.SessionCreateParams,
  idempotencyKey: string,
): { idempotencyKey: string; apiVersion?: string } {
  return "payment_method_types" in params
    ? { idempotencyKey, apiVersion: PRE_ENDIVE_API_VERSION }
    : { idempotencyKey };
}

export function isDefinitiveStripeSessionCreationFailure(error: unknown): boolean {
  if (typeof error !== "object" || error === null || !("type" in error)) {
    return false;
  }

  return (
    error.type === "StripeInvalidRequestError" ||
    error.type === "StripeAuthenticationError" ||
    error.type === "StripePermissionError"
  );
}

export function isCheckoutValidationError(error: unknown): error is z.ZodError {
  return error instanceof z.ZodError;
}
