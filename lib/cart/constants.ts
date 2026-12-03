import type { ShippingProfile } from "@/lib/catalog/shipping-profiles";

export const MAX_CART_LINES = 50;
/** Ceiling for any single line. Letter-mail items such as stickers may be ordered up to it. */
export const MAX_CART_LINE_QUANTITY = 99;
/**
 * Decks, apparel, and parts ship as parcels and sell in small runs. Checkout holds stock for every
 * unpaid session, so these caps bound how much of a drop one checkout can tie up.
 */
export const MAX_PARCEL_LINE_QUANTITY = 10;
export const MAX_PARCEL_UNITS_PER_CHECKOUT = 25;

/** The most of one variant a shopper may buy in a single checkout. */
export function getLineQuantityLimit(shippingProfile: ShippingProfile): number {
  return shippingProfile === "flat" ? MAX_CART_LINE_QUANTITY : MAX_PARCEL_LINE_QUANTITY;
}
