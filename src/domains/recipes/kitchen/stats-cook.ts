/**
 * 厨房统计 + 制作记录（阶段 2.G）。
 */
import { randomUUID } from 'crypto';
import type { SyncWriteOptions } from '../../../platform/sync/sync-change-log.js';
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

// —— 厨房统计 ——

export async function getKitchenStats() {
  const [recipes, planRaw] = await Promise.all([
    listAllRecipeItems({ parseJson: true }),
    readSetting(KEYS.mealPlan),
  ]);
  const plan = parsePlan(planRaw);
  const now = new Date();
  const year = now.getFullYear();
  const monthIndex = now.getMonth();
  const monthPrefix = `${year}-${String(monthIndex + 1).padStart(2, '0')}-`;

  let organizedCount = 0;
  let cookedTotal = 0;
  let monthCooked = 0;
  let monthAdded = 0;
  const lastCookedAts: Array<string | null | undefined> = [];

  for (const row of recipes) {
    const r = row as Record<string, unknown>;
    if (ingredientsNonEmpty(r.ingredients_json) && stepsNonEmpty(r.steps_json)) {
      organizedCount += 1;
    }
    const times = Number(r.times_cooked ?? 0);
    cookedTotal += Number.isFinite(times) && times > 0 ? Math.floor(times) : 0;
    const lastCooked = r.last_cooked_at == null ? null : String(r.last_cooked_at);
    lastCookedAts.push(lastCooked);
    if (isoInMonth(lastCooked, year, monthIndex)) monthCooked += 1;
    const created = r.created_at == null ? null : String(r.created_at);
    if (isoInMonth(created, year, monthIndex)) monthAdded += 1;
  }

  const planDays = new Set(
    plan.entries.filter((e) => e.date.startsWith(monthPrefix)).map((e) => e.date),
  ).size;

  return {
    favorite_count: recipes.length,
    organized_count: organizedCount,
    cooked_total: cookedTotal,
    month_cooked: monthCooked,
    month_added: monthAdded,
    plan_days: planDays,
    cook_streak: consecutiveCookStreak(lastCookedAts),
  };
}

// —— 制作记录 ——

export async function listCookLogs(params?: { recipe_id?: string; limit?: number }) {
  const store = parseCookLogs(await readSetting(KEYS.cookLogs));
  const recipeId = asTrimmed(params?.recipe_id);
  let logs = store.logs;
  if (recipeId) logs = logs.filter((l) => l.recipeId === recipeId);
  logs = [...logs].sort((a, b) => b.cookedAt.localeCompare(a.cookedAt));
  const limit = Math.max(1, Math.min(Number(params?.limit) || 50, 200));
  const sliced = logs.slice(0, limit);
  const avg =
    sliced.length === 0
      ? null
      : Math.round((sliced.reduce((s, l) => s + l.rating, 0) / sliced.length) * 10) / 10;
  return {
    logs: sliced,
    count: sliced.length,
    average_rating: avg,
    times_logged: sliced.length,
  };
}

export async function getRecipeCookSummary(recipeIdRaw: unknown) {
  const recipeId = asTrimmed(recipeIdRaw);
  if (!recipeId) throw new RecipeError('recipe_id 不能为空');
  const detail = await listCookLogs({ recipe_id: recipeId, limit: 200 });
  const recipes = await listAllRecipeItems({ parseJson: false });
  const recipe = recipes.find((r) => String((r as { id: string }).id) === recipeId) as
    | Record<string, unknown>
    | undefined;
  return {
    recipe_id: recipeId,
    recipe_title: recipe ? String(recipe.title ?? '') : null,
    times_cooked: recipe ? Number(recipe.times_cooked ?? 0) : 0,
    last_cooked_at: recipe?.last_cooked_at ?? null,
    average_rating: detail.average_rating,
    log_count: detail.count,
    logs: detail.logs,
  };
}

export async function addCookLog(
  input: {
    recipe_id?: unknown;
    rating?: unknown;
    note?: unknown;
    cooked_at?: unknown;
  },
  options?: SyncWriteOptions,
) {
  const recipeId = asTrimmed(input.recipe_id);
  const rating = clampRating(input.rating);
  if (!recipeId) throw new RecipeError('recipe_id 不能为空');
  if (rating == null) throw new RecipeError('请选择 1～5 星评分');

  const store = parseCookLogs(await readSetting(KEYS.cookLogs));
  const note = asTrimmed(input.note);
  const cookedAt = asTrimmed(input.cooked_at) || nowIso();
  const entry: CookLog = {
    id: `rcook_${randomUUID().replace(/-/g, '').slice(0, 12)}`,
    recipeId,
    cookedAt,
    rating,
    ...(note ? { note: note.slice(0, 200) } : {}),
  };
  store.logs.push(entry);
  await writeSetting(KEYS.cookLogs, store);

  // 同步累加 recipe_items 制作次数（与 App recordRecipeCooked 对齐）
  try {
    const recipes = await listAllRecipeItems({ parseJson: false });
    const prev = recipes.find((r) => String((r as { id: string }).id) === recipeId) as
      | Record<string, unknown>
      | undefined;
    if (prev) {
      const times = Math.max(0, Number(prev.times_cooked ?? 0)) + 1;
      await updateRecipe(
        recipeId,
        {
          times_cooked: times,
          last_cooked_at: cookedAt,
        },
        options,
      );
    }
  } catch {
    /* 菜谱缺失时仍保留 log */
  }

  return entry;
}

export async function updateCookLogNote(input: {
  log_id?: unknown;
  recipe_id?: unknown;
  note?: unknown;
}) {
  const logId = asTrimmed(input.log_id);
  const recipeId = asTrimmed(input.recipe_id);
  const note = asTrimmed(input.note);
  if (!logId && !recipeId) throw new RecipeError('请指定 log_id 或 recipe_id');

  const store = parseCookLogs(await readSetting(KEYS.cookLogs));
  let target: CookLog | undefined;
  if (logId) {
    target = store.logs.find((l) => l.id === logId);
  } else {
    target = [...store.logs]
      .filter((l) => l.recipeId === recipeId)
      .sort((a, b) => b.cookedAt.localeCompare(a.cookedAt))[0];
  }
  if (!target) throw new RecipeError('找不到制作记录', 404);
  if (note) target.note = note.slice(0, 200);
  else delete target.note;
  await writeSetting(KEYS.cookLogs, store);
  return target;
}
