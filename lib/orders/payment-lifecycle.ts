import type { Order, OrderShippingPaymentRequest } from "@/lib/db/schema";

export type RefundStatus = Order["refundStatus"];
export type DisputeStatus = Order["disputeStatus"];

export type PaymentLifecycleUpdate = {
  stripeEventId: string;
  stripePaymentIntentId: string;
  kind: "refund" | "dispute";
  refundedCents: number | null;
  currency: string | null;
  disputeStatus: Exclude<DisputeStatus, "none"> | null;
  occurredAt: Date;
};

export type PaymentLifecycleState = {
  refundStatus: RefundStatus;
  refundedCents: number;
  disputeStatus: DisputeStatus;
};

export type RecordPaymentLifecycleResult = {
  changed: boolean;
  orderId: string | null;
  refundEmailDeliveryId?: string;
};

export type PaymentLifecycleWriter = {
  recordPaymentLifecycleUpdate: (
    update: PaymentLifecycleUpdate,
  ) => Promise<RecordPaymentLifecycleResult>;
};

export class PaymentLifecycleError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PaymentLifecycleError";
  }
}

export function derivePaymentLifecycleState(
  totalCents: number,
  currency: string,
  events: PaymentLifecycleUpdate[],
): PaymentLifecycleState {
  let refundedCents = 0;
  let latestDispute: PaymentLifecycleUpdate | null = null;

  for (const event of events) {
    if (event.kind === "refund") {
      if (event.refundedCents === null || event.currency === null) {
        throw new PaymentLifecycleError("A persisted refund event is missing financial data.");
      }

      if (event.currency !== currency) {
        throw new PaymentLifecycleError("A Stripe refund currency does not match its order.");
      }

      refundedCents = Math.max(refundedCents, event.refundedCents);
      continue;
    }

    if (!event.disputeStatus) {
      throw new PaymentLifecycleError("A persisted dispute event is missing its status.");
    }

    if (
      !latestDispute ||
      event.occurredAt > latestDispute.occurredAt ||
      (event.occurredAt.getTime() === latestDispute.occurredAt.getTime() &&
        disputePrecedence(event.disputeStatus) >
          disputePrecedence(latestDispute.disputeStatus ?? "won"))
    ) {
      latestDispute = event;
    }
  }

  if (refundedCents > totalCents) {
    throw new PaymentLifecycleError("Stripe refunded more than the persisted order total.");
  }

  return {
    refundStatus: refundedCents === 0 ? "none" : refundedCents === totalCents ? "full" : "partial",
    refundedCents,
    disputeStatus: latestDispute?.disputeStatus ?? "none",
  };
}

/**
 * Whether payment state still permits fulfillment work. `delivery_scheduled` counts because a
 * delivery order stays awaiting drop-off after it is scheduled, and a refund or dispute landing in
 * the meantime has to stop the drop-off just as it would stop a shipment.
 */
export function isOrderFulfillmentEligible(
  order: Pick<Order, "status" | "refundStatus" | "disputeStatus">,
): boolean {
  return (
    (order.status === "paid" || order.status === "delivery_scheduled") &&
    order.refundStatus !== "full" &&
    (order.disputeStatus === "none" || order.disputeStatus === "won")
  );
}

/**
 * Whether a delivery order converted to shipping may still ship, judged from every supplemental
 * shipping-payment request it has. Only the newest generation can have converted the order (no
 * generation is created once it ships), so that payment must be unrefunded with no open or lost
 * dispute. An older generation paid late is a duplicate charge and keeps the order in review until
 * it is fully refunded.
 */
export function canShipAfterShippingPayments(
  requests: Pick<
    OrderShippingPaymentRequest,
    "generation" | "status" | "refundStatus" | "disputeStatus"
  >[],
): boolean {
  const [newest, ...older] = requests.toSorted((left, right) => right.generation - left.generation);

  return (
    newest?.status === "paid" &&
    newest.refundStatus === "none" &&
    (newest.disputeStatus === "none" || newest.disputeStatus === "won") &&
    older.every((request) => request.status !== "paid" || request.refundStatus === "full")
  );
}

function disputePrecedence(status: Exclude<DisputeStatus, "none">): number {
  switch (status) {
    case "open":
      return 3;
    case "lost":
      return 2;
    case "prevented":
      return 2;
    case "won":
      return 1;
  }
}
