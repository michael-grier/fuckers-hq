import { z } from "zod";

/** Public availability only; prices and purchase authorization remain checkout's responsibility. */
export const cartStockResponseSchema = z.object({
  availableQty: z.number().int().nonnegative(),
  /** Most units of this variant one checkout accepts, which depends on how it ships. */
  lineLimit: z.number().int().positive(),
});

export type CartStockResponse = z.infer<typeof cartStockResponseSchema>;
