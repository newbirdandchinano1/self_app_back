/**
 * 厨房域共享：settings 键 / 解析 / DB 读写 / 格式化辅助（阶段 2.G）。
 */
import type { ResultSetHeader, RowDataPacket } from 'mysql2';
import { db } from '../../../db/index.js';
import { formatUtcMySQLDateTime } from '../../../utils/logical-day.js';

export const KEYS = {
  mealPlan: '@selfapp/recipe_meal_plan_v1',
  shopList: '@selfapp/recipe_shop_list_v1',
  menuBasket: '@selfapp/recipe_menu_basket_v1',
  cookLogs: '@selfapp/recipe_cook_logs_v1',
} as const;

export const MEAL_SLOTS = ['breakfast', 'lunch', 'dinner', 'snack'] as const;
export type MealSlot = (typeof MEAL_SLOTS)[number];
export type ShopStatus = 'todo' | 'stock' | 'bought';

export type BasketItem = {
  recipeId: string;
  recipeTitle: string;
  categoryName: string;
  added_at: string;
};

export type BasketStore = { version: 1; items: BasketItem[] };

export type PlanEntry = {
  id: string;
  date: string;
  slot: MealSlot;
  recipeId: string;
  recipeTitle: string;
  created_at: string;
};

export type PlanStore = { version: 1; entries: PlanEntry[] };

export type ShopAddedRecipe = { recipeId: string; recipeTitle: string };
export type ShopState = {
  version: 1;
  overrides: Record<string, ShopStatus>;
  addedRecipes: ShopAddedRecipe[];
  dismissedKeys: string[];
};

export type CookLog = {
  id: string;
  recipeId: string;
  cookedAt: string;
  rating: number;
  note?: string;
};

export type CookLogStore = { version: 1; logs: CookLog[] };

export function nowIso(): string {
  return new Date().toISOString();
}

export function asTrimmed(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

export function parseJsonValue(raw: unknown): unknown {
  if (raw == null) return null;
  if (typeof raw !== 'string') return raw;
  const text = raw.trim();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export async function readSetting(key: string): Promise<unknown> {
  const [rows] = await db.query<RowDataPacket[]>(
    'SELECT value_json FROM app_settings WHERE `key` = ? LIMIT 1',
    [key],
  );
  return parseJsonValue(rows[0]?.value_json);
}

export async function writeSetting(key: string, value: unknown): Promise<void> {
  const payload = JSON.stringify(value);
  const now = formatUtcMySQLDateTime(new Date());
  await db.query<ResultSetHeader>(
    `INSERT INTO app_settings (\`key\`, value_json, updated_at, sync_status)
     VALUES (?, ?, ?, 'synced')
     ON DUPLICATE KEY UPDATE
       value_json = VALUES(value_json),
       updated_at = VALUES(updated_at),
       sync_status = 'synced'`,
    [key, payload, now],
  );
}

export function emptyBasket(): BasketStore {
  return { version: 1, items: [] };
}

export function emptyPlan(): PlanStore {
  return { version: 1, entries: [] };
}

export function emptyShop(): ShopState {
  return { version: 1, overrides: {}, addedRecipes: [], dismissedKeys: [] };
}

export function emptyCookLogs(): CookLogStore {
  return { version: 1, logs: [] };
}

export function parseBasket(raw: unknown): BasketStore {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return emptyBasket();
  const o = raw as Record<string, unknown>;
  if (o.version !== 1 || !Array.isArray(o.items)) return emptyBasket();
  const items: BasketItem[] = [];
  const seen = new Set<string>();
  for (const row of o.items) {
    if (!row || typeof row !== 'object') continue;
    const r = row as Record<string, unknown>;
    const recipeId = asTrimmed(r.recipeId);
    if (!recipeId || seen.has(recipeId)) continue;
    seen.add(recipeId);
    items.push({
      recipeId,
      recipeTitle: (asTrimmed(r.recipeTitle) || '未命名菜谱').slice(0, 80),
      categoryName: asTrimmed(r.categoryName).slice(0, 40),
      added_at: asTrimmed(r.added_at) || nowIso(),
    });
  }
  return { version: 1, items };
}

export function parsePlan(raw: unknown): PlanStore {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return emptyPlan();
  const o = raw as Record<string, unknown>;
  if (o.version !== 1 || !Array.isArray(o.entries)) return emptyPlan();
  const entries: PlanEntry[] = [];
  for (const row of o.entries) {
    if (!row || typeof row !== 'object') continue;
    const r = row as Record<string, unknown>;
    const id = asTrimmed(r.id);
    const date = asTrimmed(r.date);
    const slot = asTrimmed(r.slot) as MealSlot;
    const recipeId = asTrimmed(r.recipeId);
    const recipeTitle = asTrimmed(r.recipeTitle);
    const created_at = asTrimmed(r.created_at);
    if (!id || !/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
    if (!MEAL_SLOTS.includes(slot)) continue;
    if (!recipeId || !recipeTitle || !created_at) continue;
    entries.push({ id, date, slot, recipeId, recipeTitle, created_at });
  }
  return { version: 1, entries };
}

export function parseShop(raw: unknown): ShopState {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return emptyShop();
  const o = raw as Record<string, unknown>;
  if (o.version !== 1) return emptyShop();
  const overrides: Record<string, ShopStatus> = {};
  if (o.overrides && typeof o.overrides === 'object' && !Array.isArray(o.overrides)) {
    for (const [k, v] of Object.entries(o.overrides as Record<string, unknown>)) {
      if (v === 'todo' || v === 'stock' || v === 'bought') overrides[k] = v;
    }
  }
  const addedRecipes: ShopAddedRecipe[] = [];
  const seen = new Set<string>();
  if (Array.isArray(o.addedRecipes)) {
    for (const row of o.addedRecipes) {
      if (!row || typeof row !== 'object') continue;
      const r = row as Record<string, unknown>;
      const recipeId = asTrimmed(r.recipeId);
      if (!recipeId || seen.has(recipeId)) continue;
      seen.add(recipeId);
      addedRecipes.push({
        recipeId,
        recipeTitle: (asTrimmed(r.recipeTitle) || '未命名菜谱').slice(0, 80),
      });
    }
  }
  const dismissedKeys = Array.isArray(o.dismissedKeys)
    ? o.dismissedKeys.map((k) => asTrimmed(k)).filter(Boolean)
    : [];
  return { version: 1, overrides, addedRecipes, dismissedKeys };
}

export function clampRating(n: unknown): number | null {
  const v = typeof n === 'number' ? n : typeof n === 'string' ? Number(n) : NaN;
  if (!Number.isFinite(v)) return null;
  const r = Math.round(v);
  if (r < 1 || r > 5) return null;
  return r;
}

export function parseCookLogs(raw: unknown): CookLogStore {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return emptyCookLogs();
  const o = raw as Record<string, unknown>;
  if (o.version !== 1 || !Array.isArray(o.logs)) return emptyCookLogs();
  const logs: CookLog[] = [];
  for (const row of o.logs) {
    if (!row || typeof row !== 'object') continue;
    const r = row as Record<string, unknown>;
    const id = asTrimmed(r.id);
    const recipeId = asTrimmed(r.recipeId);
    const cookedAt = asTrimmed(r.cookedAt);
    const rating = clampRating(r.rating);
    const note = asTrimmed(r.note);
    if (!id || !recipeId || !cookedAt || rating == null) continue;
    logs.push({
      id,
      recipeId,
      cookedAt,
      rating,
      ...(note ? { note: note.slice(0, 200) } : {}),
    });
  }
  return { version: 1, logs };
}

export function localYmd(d = new Date()): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function ymdFromIso(iso: string): string | null {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return localYmd(d);
}

export function isoInMonth(iso: string | undefined | null, year: number, monthIndex: number): boolean {
  if (!iso) return false;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return false;
  return d.getFullYear() === year && d.getMonth() === monthIndex;
}

export function consecutiveCookStreak(lastCookedAts: Array<string | null | undefined>): number {
  const days = new Set<string>();
  for (const iso of lastCookedAts) {
    if (!iso) continue;
    const ymd = ymdFromIso(iso);
    if (ymd) days.add(ymd);
  }
  if (days.size === 0) return 0;
  const today = localYmd();
  const yDate = new Date();
  yDate.setDate(yDate.getDate() - 1);
  const yesterday = localYmd(yDate);
  let cursor = days.has(today) ? today : days.has(yesterday) ? yesterday : null;
  if (!cursor) return 0;
  let streak = 0;
  while (cursor && days.has(cursor)) {
    streak += 1;
    const d = new Date(`${cursor}T12:00:00`);
    d.setDate(d.getDate() - 1);
    cursor = localYmd(d);
  }
  return streak;
}

export function ingredientsNonEmpty(ingredients: unknown): boolean {
  if (Array.isArray(ingredients)) return ingredients.length > 0;
  if (typeof ingredients === 'string') {
    try {
      const parsed = JSON.parse(ingredients);
      return Array.isArray(parsed) && parsed.length > 0;
    } catch {
      return ingredients.trim().length > 0;
    }
  }
  return false;
}

export function stepsNonEmpty(steps: unknown): boolean {
  return ingredientsNonEmpty(steps);
}

export function asMealSlot(raw: unknown): MealSlot | null {
  const s = asTrimmed(raw).toLowerCase();
  if (s === 'breakfast' || s === '早' || s === '早餐') return 'breakfast';
  if (s === 'lunch' || s === '午' || s === '午餐' || s === '中餐') return 'lunch';
  if (s === 'dinner' || s === '晚' || s === '晚餐') return 'dinner';
  if (s === 'snack' || s === '加餐' || s === '点心') return 'snack';
  return null;
}

export function asShopStatus(raw: unknown): ShopStatus | null {
  const s = asTrimmed(raw).toLowerCase();
  if (s === 'todo' || s === '待采购' || s === '待买') return 'todo';
  if (s === 'stock' || s === '库存' || s === '已有库存' || s === '已有') return 'stock';
  if (s === 'bought' || s === '已采购' || s === '已买') return 'bought';
  return null;
}

/** 与 App `recipe-shop.shopItemKey` 对齐：去空白后小写 */
export function shopItemKey(name: string): string {
  return name.trim().replace(/\s+/g, '').toLowerCase();
}

/** 常见调料 / 常备料：默认归入「已有库存」，不进待采购（与 App 一致） */
export const COMMON_SEASONING_NAMES = [
  '盐',
  '食盐',
  '糖',
  '白糖',
  '冰糖',
  '红糖',
  '酱油',
  '生抽',
  '老抽',
  '醋',
  '香醋',
  '米醋',
  '陈醋',
  '料酒',
  '黄酒',
  '胡椒',
  '胡椒粉',
  '白胡椒',
  '黑胡椒',
  '花椒',
  '八角',
  '大料',
  '桂皮',
  '香叶',
  '干辣椒',
  '辣椒粉',
  '辣椒面',
  '花椒粉',
  '五香粉',
  '十三香',
  '味精',
  '鸡精',
  '蚝油',
  '香油',
  '芝麻油',
  '麻油',
  '淀粉',
  '生粉',
  '玉米淀粉',
  '食用油',
  '油',
  '植物油',
  '菜籽油',
  '花生油',
  '大豆油',
  '橄榄油',
  '色拉油',
  '水',
  '开水',
  '温水',
  '冷水',
];

export function isCommonSeasoning(name: string): boolean {
  const n = shopItemKey(name);
  if (!n) return false;
  return COMMON_SEASONING_NAMES.some((s) => shopItemKey(s) === n);
}

export function mergeAmounts(amounts: string[]): string {
  const cleaned = amounts.map((a) => a.trim()).filter(Boolean);
  if (cleaned.length === 0) return '适量';
  const uniq = [...new Set(cleaned)];
  if (uniq.length === 1) return uniq[0]!;
  return uniq.join('、');
}

export type RecipeIngredient = { name: string; amount: string };

export function parseIngredients(raw: unknown): RecipeIngredient[] {
  if (!Array.isArray(raw)) return [];
  const out: RecipeIngredient[] = [];
  for (const row of raw) {
    if (typeof row === 'string') {
      const name = row.trim();
      if (name) out.push({ name, amount: '' });
      continue;
    }
    if (!row || typeof row !== 'object') continue;
    const o = row as Record<string, unknown>;
    const name = asTrimmed(o.name ?? o.title);
    if (!name) continue;
    out.push({ name, amount: asTrimmed(o.amount ?? o.qty ?? o.quantity) });
  }
  return out;
}

export function recipePreviewTitle(title: string, ingredients: RecipeIngredient[]): string {
  const t = title.trim();
  if (t) return t;
  const first = ingredients[0]?.name.trim() ?? '';
  if (first) return first.length > 48 ? `${first.slice(0, 48)}…` : first;
  return '未命名菜谱';
}

export type ShopListItem = {
  key: string;
  name: string;
  amount: string;
  recipe_ids: string[];
  recipe_titles: string[];
  is_common_seasoning: boolean;
  status: ShopStatus;
};

export type IngredientAcc = {
  name: string;
  amounts: string[];
  recipeIds: Set<string>;
  recipeTitles: Set<string>;
};

export function absorbRecipeIngredients(
  byKey: Map<string, IngredientAcc>,
  recipeId: string,
  title: string,
  ingredients: RecipeIngredient[],
) {
  for (const ing of ingredients) {
    const name = ing.name.trim();
    if (!name) continue;
    const key = shopItemKey(name);
    let acc = byKey.get(key);
    if (!acc) {
      acc = { name, amounts: [], recipeIds: new Set(), recipeTitles: new Set() };
      byKey.set(key, acc);
    }
    if (ing.amount.trim()) acc.amounts.push(ing.amount.trim());
    acc.recipeIds.add(recipeId);
    acc.recipeTitles.add(title);
  }
}

/**
 * 从用餐计划 +「加入采购」菜谱 + 菜谱库汇总采购清单（与 App buildShopList 对齐）。
 */
export function buildShopList(
  plan: PlanStore,
  recipes: Array<Record<string, unknown>>,
  state: ShopState,
): ShopListItem[] {
  const recipeById = new Map<string, { title: string; ingredients: RecipeIngredient[] }>();
  for (const r of recipes) {
    const id = asTrimmed(r.id);
    if (!id) continue;
    const ingredients = parseIngredients(r.ingredients_json);
    recipeById.set(id, {
      title: recipePreviewTitle(asTrimmed(r.title), ingredients),
      ingredients,
    });
  }

  const byKey = new Map<string, IngredientAcc>();

  for (const entry of plan.entries) {
    const recipe = recipeById.get(entry.recipeId);
    const title = recipe?.title || entry.recipeTitle;
    absorbRecipeIngredients(byKey, entry.recipeId, title, recipe?.ingredients ?? []);
  }

  for (const added of state.addedRecipes) {
    const recipe = recipeById.get(added.recipeId);
    const title = recipe?.title || added.recipeTitle;
    absorbRecipeIngredients(byKey, added.recipeId, title, recipe?.ingredients ?? []);
  }

  const dismissed = new Set(state.dismissedKeys.map((k) => shopItemKey(k)));
  const items: ShopListItem[] = [];
  for (const [key, acc] of byKey) {
    if (dismissed.has(key)) continue;
    const common = isCommonSeasoning(acc.name);
    const override = state.overrides[key];
    const status: ShopStatus = override ?? (common ? 'stock' : 'todo');
    items.push({
      key,
      name: acc.name,
      amount: mergeAmounts(acc.amounts),
      recipe_ids: [...acc.recipeIds],
      recipe_titles: [...acc.recipeTitles],
      is_common_seasoning: common,
      status,
    });
  }

  return items.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
}
