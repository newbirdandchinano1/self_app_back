/**
 * 心愿板域对外 barrel（阶段 2.B）。
 * 符号名与原 services/wish-board.ts 对齐。
 */
export { WishBoardError } from './errors.js';
export {
  AVAILABLE_FROM_CHECK_ID,
  AVAILABLE_FROM_DEFERRED,
  NET_WORTH_CHECK_ID,
  REDEEM_CONDITIONS_KEY,
  emptyWishBoardRedeemConditions,
  formatAvailableFromLabel,
  formatAvailableFromPendingMessage,
  isAvailableFromDeferred,
  isAvailableFromMet,
  mergeWishBoardRedeemConditions,
  normalizeWishBoardRedeemConditionsInput,
  parseWishBoardRedeemConditions,
  type WishBoardRedeemConditions,
  type WishBoardRedeemConditionsInput,
} from './redeem-conditions.js';
export {
  redeemWishBoardItem,
  type RedeemResult,
  type RedeemResultItem,
} from './redeem.js';
export {
  createWishBoardItem,
  deleteRedeemedWishBoardItems,
  deleteWishBoardItem,
  getWishBoardItem,
  listActiveWishBoardItems,
  listRedeemedWishBoardItems,
  updateWishBoardItem,
  type CreateWishBoardItemInput,
  type RedeemedWishRecord,
  type UpdateWishBoardItemInput,
  type WishBoardItemRecord,
} from './items.js';
export {
  evaluateWishBoardEligibility,
  updateWishBoardRedeemConditions,
  type EvaluateWishBoardEligibilityOptions,
  type WishBoardEligibilityCheck,
  type WishBoardEligibilityCheckKind,
  type WishBoardEligibilityResult,
  type WishBoardGapGuide,
} from './eligibility.js';
