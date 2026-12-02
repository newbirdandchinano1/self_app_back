/**
 * 菜谱厨房域 barrel（阶段 2.G）。符号名与原 services/recipe-kitchen.ts 对齐。
 */
export { RecipeError as RecipeKitchenError } from '../recipes.js';
export {
  getKitchenStats,
  listCookLogs,
  getRecipeCookSummary,
  addCookLog,
  updateCookLogNote,
} from './stats-cook.js';
export {
  getBasket,
  addBasketItem,
  removeBasketItem,
  clearBasket,
} from './basket.js';
export {
  listPlanEntries,
  addPlanEntry,
  removePlanEntry,
} from './plan.js';
export {
  getShopState,
  addShopRecipe,
  setShopItemStatus,
  dismissShopItems,
  clearShop,
  basketToShop,
  basketToPlan,
} from './shop.js';
