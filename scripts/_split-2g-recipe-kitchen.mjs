import fs from 'fs';
import path from 'path';

const root = 'src/services';
const src = fs.readFileSync(path.join(root, 'recipe-kitchen.ts'), 'utf8');
const lines = src.split(/\r?\n/);

let sharedBody = lines.slice(14, 500).join('\n');
const statsCookBody = lines.slice(501, 666).join('\n');
const basketBody = lines.slice(667, 709).join('\n');
const planBody = lines.slice(710, 778).join('\n');
const shopBody = lines.slice(779).join('\n');

// Promote shared symbols used by sibling modules.
const exportConsts = ['KEYS', 'MEAL_SLOTS', 'COMMON_SEASONING_NAMES'];
const exportTypes = [
  'MealSlot',
  'ShopStatus',
  'BasketItem',
  'BasketStore',
  'PlanEntry',
  'PlanStore',
  'ShopAddedRecipe',
  'ShopState',
  'CookLog',
  'CookLogStore',
  'RecipeIngredient',
  'ShopListItem',
  'IngredientAcc',
];
const exportFns = [
  'nowIso',
  'asTrimmed',
  'parseJsonValue',
  'readSetting',
  'writeSetting',
  'emptyBasket',
  'emptyPlan',
  'emptyShop',
  'emptyCookLogs',
  'parseBasket',
  'parsePlan',
  'parseShop',
  'clampRating',
  'parseCookLogs',
  'localYmd',
  'ymdFromIso',
  'isoInMonth',
  'consecutiveCookStreak',
  'ingredientsNonEmpty',
  'stepsNonEmpty',
  'asMealSlot',
  'asShopStatus',
  'shopItemKey',
  'isCommonSeasoning',
  'mergeAmounts',
  'parseIngredients',
  'recipePreviewTitle',
  'absorbRecipeIngredients',
  'buildShopList',
];

for (const name of exportConsts) {
  sharedBody = sharedBody.replace(new RegExp(`^const ${name}\\b`, 'm'), `export const ${name}`);
}
for (const name of exportTypes) {
  sharedBody = sharedBody.replace(new RegExp(`^type ${name}\\b`, 'm'), `export type ${name}`);
}
for (const name of exportFns) {
  sharedBody = sharedBody.replace(new RegExp(`^function ${name}\\b`, 'm'), `export function ${name}`);
  sharedBody = sharedBody.replace(new RegExp(`^async function ${name}\\b`, 'm'), `export async function ${name}`);
}

const shared = `/**
 * 厨房域共享：settings 键 / 解析 / DB 读写 / 格式化辅助（阶段 2.G）。
 */
import type { ResultSetHeader, RowDataPacket } from 'mysql2';
import { db } from '../../db/index.js';
import { formatUtcMySQLDateTime } from '../calendar/logical-day.js';

${sharedBody}
`;

const statsCook = `/**
 * 厨房统计 + 制作记录（阶段 2.G）。
 */
import { randomUUID } from 'crypto';
import type { SyncWriteOptions } from '../sync-change-log.js';
import { listAllRecipeItems, RecipeError, updateRecipe } from '../recipes.js';
import {
  KEYS,
  asTrimmed,
  clampRating,
  consecutiveCookStreak,
  ingredientsNonEmpty,
  isoInMonth,
  nowIso,
  parseCookLogs,
  parsePlan,
  readSetting,
  stepsNonEmpty,
  writeSetting,
  type CookLog,
} from './shared.js';

${statsCookBody}
`;

const basket = `/**
 * 菜单篮 CRUD（阶段 2.G）。
 */
import { RecipeError } from '../recipes.js';
import {
  KEYS,
  asTrimmed,
  emptyBasket,
  nowIso,
  parseBasket,
  readSetting,
  writeSetting,
  type BasketItem,
} from './shared.js';

${basketBody}
`;

const plan = `/**
 * 用餐计划条目（阶段 2.G）。
 */
import { randomUUID } from 'crypto';
import { RecipeError } from '../recipes.js';
import {
  KEYS,
  asMealSlot,
  asTrimmed,
  nowIso,
  parsePlan,
  readSetting,
  writeSetting,
  type PlanEntry,
} from './shared.js';

${planBody}
`;

const shop = `/**
 * 采购清单 + 篮→购/计划（阶段 2.G）。
 */
import { randomUUID } from 'crypto';
import { listAllRecipeItems, RecipeError } from '../recipes.js';
import {
  KEYS,
  asMealSlot,
  asShopStatus,
  asTrimmed,
  buildShopList,
  emptyShop,
  localYmd,
  nowIso,
  parseBasket,
  parsePlan,
  parseShop,
  readSetting,
  shopItemKey,
  writeSetting,
  type PlanEntry,
  type ShopAddedRecipe,
} from './shared.js';

${shopBody}
`;

const index = `/**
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
`;

const compat = `/**
 * @deprecated 兼容层：实现已迁至 ./recipe-kitchen/（阶段 2.G）。
 */
export * from './recipe-kitchen/index.js';
`;

const dir = path.join(root, 'recipe-kitchen');
fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(path.join(dir, 'shared.ts'), shared);
fs.writeFileSync(path.join(dir, 'stats-cook.ts'), statsCook);
fs.writeFileSync(path.join(dir, 'basket.ts'), basket);
fs.writeFileSync(path.join(dir, 'plan.ts'), plan);
fs.writeFileSync(path.join(dir, 'shop.ts'), shop);
fs.writeFileSync(path.join(dir, 'index.ts'), index);
fs.writeFileSync(path.join(root, 'recipe-kitchen.ts'), compat);
console.log('recipe-kitchen split written');
