/**
 * 衣橱域对外 barrel（阶段 2.A）。
 * 符号名与原 services/wardrobe.ts 对齐；routes 可继续 import `../wardrobe.js` 兼容层。
 */
export { WardrobeError } from './errors.js';
export type {
  CreateItemInput,
  CreateOutfitInput,
  ListItemsQuery,
  UpdateItemInput,
  UpdateOutfitInput,
  UpsertBodyProfileInput,
} from './types.js';

export {
  createCloset,
  createOption,
  deleteCloset,
  deleteOption,
  getBodyProfile,
  listClosets,
  listOptions,
  updateCloset,
  updateOption,
  upsertBodyProfile,
} from './closets-options.js';

export {
  countItems,
  createCategory,
  createItem,
  deleteCategory,
  deleteItem,
  getItemDetail,
  listCategories,
  listCategoriesWithItems,
  listItems,
  updateCategory,
  updateItem,
} from './items.js';

export {
  createOccasion,
  createOutfit,
  deleteOccasion,
  deleteOutfit,
  getOutfitDetail,
  listOccasions,
  listOutfits,
  updateOccasion,
  updateOutfit,
} from './outfits-wear.js';

export {
  deleteWearLog,
  getItemWearHistory,
  getWearWeek,
  wearItem,
  wearOutfit,
} from './wear.js';

export { getStatsSummary } from './stats.queries.js';
export { bootstrapWardrobe } from './bootstrap.queries.js';
