import type { Route } from "next";
import Link from "next/link";

import { ProductComposer } from "@/components/admin/product-composer";
import { Button } from "@/components/ui/button";
import { requireAdmin } from "@/lib/auth/require-admin";
import { isR2Configured } from "@/lib/r2";

export default async function NewAdminProductPage() {
  // The admin layout checks too, but a layout does not re-run on every navigation, so each admin
  // page authorizes itself. Every other admin page does this through its lib/admin/queries call.
  await requireAdmin();

  return (
    <div className="space-y-6">
      <div className="space-y-3">
        <Button asChild className="-ml-3" size="sm" variant="ghost">
          <Link href={"/admin/products" as Route} prefetch={false}>
            ← Back to products
          </Link>
        </Button>
        <div>
          <h1 className="font-grotesk font-semibold text-4xl tracking-tight">New product</h1>
          <p className="mt-2 text-muted-foreground">
            Everything on one page — publish immediately, or save a draft at any point.
          </p>
        </div>
      </div>

      <ProductComposer r2Configured={isR2Configured()} />
    </div>
  );
}
