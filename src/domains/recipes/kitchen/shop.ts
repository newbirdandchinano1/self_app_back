/**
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

// —— 采购清单 ——

export async function getShopState() {
  const [shopRaw, planRaw, recipes] = await Promise.all([
    readSetting(KEYS.shopList),
    readSetting(KEYS.mealPlan),
    listAllRecipeItems({ parseJson: true }),
  ]);
  const state = parseShop(shopRaw);
  const plan = parsePlan(planRaw);
  const items = buildShopList(plan, recipes as Array<Record<string, unknown>>, state);
  const todo_items = items.filter((i) => i.status === 'todo');
  const stock_items = items.filter((i) => i.status === 'stock');
  const bought_items = items.filter((i) => i.status === 'bought');
  return {
    added_recipes: state.addedRecipes,
    overrides: state.overrides,
    dismissed_keys: state.dismissedKeys,
    added_count: state.addedRecipes.length,
    items,
    todo_items,
    stock_items,
    bought_items,
    todo_count: todo_items.length,
    stock_count: stock_items.length,
    bought_count: bought_items.length,
    item_count: items.length,
  };
}

export async function addShopRecipe(input: {
  recipe_id?: unknown;
  recipe_title?: unknown;
}) {
  const recipeId = asTrimmed(input.recipe_id);
  if (!recipeId) throw new RecipeError('recipe_id 不能为空');
  const state = parseShop(await readSetting(KEYS.shopList));
  if (state.addedRecipes.some((r) => r.recipeId === recipeId)) {
    return {
      already_added: true,
      recipe_id: recipeId,
      added_count: state.addedRecipes.length,
    };
  }
  state.addedRecipes.push({
    recipeId,
    recipeTitle: (asTrimmed(input.recipe_title) || '未命名菜谱').slice(0, 80),
  });
  await writeSetting(KEYS.shopList, state);
  return { already_added: false, recipe_id: recipeId, added_count: state.addedRecipes.length };
}

export async function setShopItemStatus(input: {
  key?: unknown;
  keys?: unknown;
  status?: unknown;
}) {
  const status = asShopStatus(input.status);
  if (!status) throw new RecipeError('status 须为 todo/stock/bought');
  const keys: string[] = [];
  const one = asTrimmed(input.key);
  if (one) keys.push(shopItemKey(one));
  if (Array.isArray(input.keys)) {
    for (const k of input.keys) {
      const t = asTrimmed(k);
      if (t) keys.push(shopItemKey(t));
    }
  }
  if (keys.length === 0) throw new RecipeError('请指定 key 或 keys');
  const state = parseShop(await readSetting(KEYS.shopList));
  for (const k of keys) state.overrides[k] = status;
  await writeSetting(KEYS.shopList, state);
  return { updated: keys, status, overrides: state.overrides };
}

export async function dismissShopItems(input: { key?: unknown; keys?: unknown }) {
  const keys: string[] = [];
  const one = asTrimmed(input.key);
  if (one) keys.push(shopItemKey(one));
  if (Array.isArray(input.keys)) {
    for (const k of input.keys) {
      const t = asTrimmed(k);
      if (t) keys.push(shopItemKey(t));
    }
  }
  if (keys.length === 0) throw new RecipeError('请指定 key 或 keys');
  const state = parseShop(await readSetting(KEYS.shopList));
  const dismissed = new Set(state.dismissedKeys);
  for (const k of keys) {
    dismissed.add(k);
    delete state.overrides[k];
  }
  state.dismissedKeys = [...dismissed];
  await writeSetting(KEYS.shopList, state);
  return { dismissed: keys, dismissed_keys: state.dismissedKeys };
}

export async function clearShop(input?: { dismiss_keys?: unknown }) {
  const prev = parseShop(await readSetting(KEYS.shopList));
  const next = emptyShop();
  const dismissed = new Set(prev.dismissedKeys);
  if (Array.isArray(input?.dismiss_keys)) {
    for (const k of input!.dismiss_keys) {
      const t = asTrimmed(k);
      if (t) dismissed.add(shopItemKey(t));
    }
  }
  next.dismissedKeys = [...dismissed];
  await writeSetting(KEYS.shopList, next);
  return { cleared: true, dismissed_keys: next.dismissedKeys };
}

/** 菜单篮 → 采购：把篮内菜谱写入采购 addedRecipes */
export async function basketToShop() {
  const basket = parseBasket(await readSetting(KEYS.menuBasket));
  if (basket.items.length === 0) {
    return { added: 0, already: 0, added_recipes: [] as ShopAddedRecipe[] };
  }
  const state = parseShop(await readSetting(KEYS.shopList));
  const seen = new Set(state.addedRecipes.map((r) => r.recipeId));
  let added = 0;
  let already = 0;
  for (const item of basket.items) {
    if (seen.has(item.recipeId)) {
      already += 1;
      continue;
    }
    state.addedRecipes.push({
      recipeId: item.recipeId,
      recipeTitle: item.recipeTitle,
    });
    seen.add(item.recipeId);
    added += 1;
  }
  await writeSetting(KEYS.shopList, state);
  return { added, already, added_recipes: state.addedRecipes };
}

/** 菜单篮 → 计划：把篮内菜谱写入某日某餐次 */
export async function basketToPlan(input: { date?: unknown; slot?: unknown }) {
  const date = asTrimmed(input.date) || localYmd();
  const slot = asMealSlot(input.slot) || 'dinner';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new RecipeError('date 须为 YYYY-MM-DD');
  const basket = parseBasket(await readSetting(KEYS.menuBasket));
  if (basket.items.length === 0) {
    return { added: 0, already: 0, entries: [] as PlanEntry[] };
  }
  const store = parsePlan(await readSetting(KEYS.mealPlan));
  let added = 0;
  let already = 0;
  const created: PlanEntry[] = [];
  for (const item of basket.items) {
    const dup = store.entries.find(
      (e) => e.date === date && e.slot === slot && e.recipeId === item.recipeId,
    );
    if (dup) {
      already += 1;
      continue;
    }
    const entry: PlanEntry = {
      id: `rplan_${randomUUID().replace(/-/g, '').slice(0, 12)}`,
      date,
      slot,
      recipeId: item.recipeId,
      recipeTitle: item.recipeTitle,
      created_at: nowIso(),
    };
    store.entries.push(entry);
    created.push(entry);
    added += 1;
  }
  await writeSetting(KEYS.mealPlan, store);
  return { added, already, entries: created, date, slot };
}

