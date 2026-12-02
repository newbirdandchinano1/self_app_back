/**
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

// —— 用餐计划 ——

export async function listPlanEntries(params?: {
  date?: string;
  from?: string;
  to?: string;
  limit?: number;
}) {
  const store = parsePlan(await readSetting(KEYS.mealPlan));
  let entries = [...store.entries];
  const date = asTrimmed(params?.date);
  const from = asTrimmed(params?.from);
  const to = asTrimmed(params?.to);
  if (date) entries = entries.filter((e) => e.date === date);
  if (from) entries = entries.filter((e) => e.date >= from);
  if (to) entries = entries.filter((e) => e.date <= to);
  entries.sort((a, b) => {
    if (a.date !== b.date) return a.date.localeCompare(b.date);
    return a.created_at.localeCompare(b.created_at);
  });
  const limit = Math.max(1, Math.min(Number(params?.limit) || 100, 300));
  const sliced = entries.slice(0, limit);
  const planned_dates = [...new Set(sliced.map((e) => e.date))];
  return { entries: sliced, count: sliced.length, planned_dates };
}

export async function addPlanEntry(input: {
  date?: unknown;
  slot?: unknown;
  recipe_id?: unknown;
  recipe_title?: unknown;
}) {
  const date = asTrimmed(input.date);
  const slot = asMealSlot(input.slot);
  const recipeId = asTrimmed(input.recipe_id);
  const recipeTitle = (asTrimmed(input.recipe_title) || '未命名菜谱').slice(0, 80);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new RecipeError('date 须为 YYYY-MM-DD');
  if (!slot) throw new RecipeError('slot 无效（breakfast/lunch/dinner/snack）');
  if (!recipeId) throw new RecipeError('recipe_id 不能为空');

  const store = parsePlan(await readSetting(KEYS.mealPlan));
  const dup = store.entries.find(
    (e) => e.date === date && e.slot === slot && e.recipeId === recipeId,
  );
  if (dup) return { entry: dup, already_added: true };

  const entry: PlanEntry = {
    id: `rplan_${randomUUID().replace(/-/g, '').slice(0, 12)}`,
    date,
    slot,
    recipeId,
    recipeTitle,
    created_at: nowIso(),
  };
  store.entries.push(entry);
  await writeSetting(KEYS.mealPlan, store);
  return { entry, already_added: false };
}

export async function removePlanEntry(idRaw: unknown) {
  const id = asTrimmed(idRaw);
  if (!id) throw new RecipeError('id 不能为空');
  const store = parsePlan(await readSetting(KEYS.mealPlan));
  const next = store.entries.filter((e) => e.id !== id);
  if (next.length === store.entries.length) throw new RecipeError('计划条目不存在', 404);
  await writeSetting(KEYS.mealPlan, { version: 1, entries: next });
  return { removed: true, id };
}
