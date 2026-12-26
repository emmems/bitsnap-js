// Compiled against dist by search.contract.test.cjs; never run.
import type { BitsnapModels } from "bitsnap-js/models";
import type * as search from "bitsnap-js/search";

// Also false when one side is `any`, which is what a broken alias turns into.
type Same<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;

export const same: [
  Same<BitsnapModels.AnswerCard, search.AnswerCard>,
  Same<BitsnapModels.ShopSearchCategory, search.ShopSearchCategory>,
  Same<BitsnapModels.ShopSearchKind, search.ShopSearchKind>,
  Same<BitsnapModels.ShopSearchOwnResult, search.ShopSearchOwnResult>,
  Same<BitsnapModels.ShopSearchPage, search.ShopSearchPage>,
  Same<BitsnapModels.ShopSearchPageKind, search.ShopSearchPageKind>,
  Same<BitsnapModels.ShopSearchPrice, search.ShopSearchPrice>,
  Same<BitsnapModels.ShopSearchProduct, search.ShopSearchProduct>,
  Same<BitsnapModels.ShopSearchResponse, search.ShopSearchResponse>,
  Same<BitsnapModels.ShopSearchSort, search.ShopSearchSort>,
] = [true, true, true, true, true, true, true, true, true, true];

// @ts-expect-error a product needs its fields
export const product: search.ShopSearchProduct = { nonsense: 1 };

/** `type` narrows an answer card. */
export function windowDays(card: search.AnswerCard): number | null {
  return card.type === "returns" ? card.windowDays : null;
}
