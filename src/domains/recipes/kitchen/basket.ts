/**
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

// —— 菜单篮 ——

export async function getBasket() {
  const store = parseBasket(await readSetting(KEYS.menuBasket));
  return { items: store.items, count: store.items.length };
}

export async function addBasketItem(input: {
  recipe_id?: unknown;
  recipe_title?: unknown;
  category_name?: unknown;
}) {
  const recipeId = asTrimmed(input.recipe_id);
  if (!recipeId) throw new RecipeError('recipe_id 不能为空');
  const store = parseBasket(await readSetting(KEYS.menuBasket));
  const existing = store.items.find((i) => i.recipeId === recipeId);
  if (existing) return { item: existing, already_added: true };
  const item: BasketItem = {
    recipeId,
    recipeTitle: (asTrimmed(input.recipe_title) || '未命名菜谱').slice(0, 80),
    categoryName: asTrimmed(input.category_name).slice(0, 40),
    added_at: nowIso(),
  };
  store.items.push(item);
  await writeSetting(KEYS.menuBasket, store);
  return { item, already_added: false };
}

export async function removeBasketItem(recipeIdRaw: unknown) {
  const recipeId = asTrimmed(recipeIdRaw);
  if (!recipeId) throw new RecipeError('recipe_id 不能为空');
  const store = parseBasket(await readSetting(KEYS.menuBasket));
  const next = store.items.filter((i) => i.recipeId !== recipeId);
  if (next.length === store.items.length) throw new RecipeError('菜单篮中没有该菜谱', 404);
  await writeSetting(KEYS.menuBasket, { version: 1, items: next });
  return { removed: true, recipe_id: recipeId, count: next.length };
}

export async function clearBasket() {
  await writeSetting(KEYS.menuBasket, emptyBasket());
  return { cleared: true, count: 0 };
}
