import { and, eq } from "drizzle-orm";
import { z } from "zod";

import { getLineQuantityLimit, MAX_CART_LINE_QUANTITY } from "@/lib/cart/constants";
import type { CartStockResponse } from "@/lib/cart/stock";
import { getDb } from "@/lib/db/client";
import { products, productVariants } from "@/lib/db/schema";

export const dynamic = "force-dynamic";

/** Reads sellable stock without reserving it. Checkout still checks and reserves atomically. */
export async function GET(request: Request): Promise<Response> {
  const variantId = z.string().uuid().safeParse(new URL(request.url).searchParams.get("variantId"));
  if (!variantId.success) {
    return Response.json({ error: "Invalid variant." }, { status: 400 });
  }

  const [variant] = await getDb()
    .select({
      inventoryQty: productVariants.inventoryQty,
      reservedQty: productVariants.reservedQty,
      shippingProfile: products.shippingProfile,
    })
    .from(productVariants)
    .innerJoin(products, eq(products.id, productVariants.productId))
    .where(and(eq(productVariants.id, variantId.data), eq(products.status, "active")));

  const stock: CartStockResponse = variant
    ? {
        availableQty: Math.max(0, variant.inventoryQty - variant.reservedQty),
        lineLimit: getLineQuantityLimit(variant.shippingProfile),
      }
    : { availableQty: 0, lineLimit: MAX_CART_LINE_QUANTITY };

  return Response.json(stock, { headers: { "Cache-Control": "no-store" } });
}
