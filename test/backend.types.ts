// Compiled against dist by types.contract.test.cjs; never run.
import type * as backend from "bitsnap-js/backend";
import type { BitsnapBackend } from "bitsnap-js";

// Also false when one side is `any`, which is what a broken alias turns into.
type Same<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;

export const same: [
  Same<BitsnapBackend.GetTestimonialsOptions, { rating?: number; limit?: number; offset?: number }>,
  Same<BitsnapBackend.GetGoogleReviewsOptions, { limit?: number }>,
  Same<BitsnapBackend.ProductVariantInput, backend.ProductVariantInput>,
  Same<BitsnapBackend.CreateProductInput, backend.CreateProductInput>,
  Same<BitsnapBackend.UpdateProductInput, backend.UpdateProductInput>,
] = [true, true, true, true, true];

// @ts-expect-error a product needs a name, a price and a currency
export const product: BitsnapBackend.CreateProductInput = { nonsense: 1 };
// @ts-expect-error a variant needs a name and a price
export const variant: BitsnapBackend.ProductVariantInput = { nonsense: 1 };
// @ts-expect-error an update takes only the fields of a product and `revision`
export const update: BitsnapBackend.UpdateProductInput = { nonsense: 1 };
