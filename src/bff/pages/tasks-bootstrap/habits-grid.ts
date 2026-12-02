import {
  cachedGetOrSet,
  habitsGridCacheKey,
  habitsGridCacheOpts,
} from '../../../cache/index.js';
import { listAllRecords } from '../../../platform/crud/crud.js';
import { tasksPageConfig } from '../../../config/index.js';
import {
  buildHabitsGridItemsForDay,
  type HabitsGridItem,
} from '../../calendar/aggregation/index.js';
import {
  formatLocalYmdFromDate,
  logicalYmdToLocalDate,
  startOfWeekMonday,
} from '../../../utils/logical-day.js';
import type { TasksDayBoundary } from '../../calendar/types.js';
import {
  loadHabitCheckInsForGridSql,
  loadHabitContextsForGridSql,
  loadHabitsForGridSql,
} from '../habits-grid-query.js';
import { TASKS_PAGE_FILTERS_VERSION } from './errors.js';
import { resolveTasksBootstrapContext } from './context.js';
import type { TasksBootstrapParams } from './types.js';

export interface HabitsGridSection {
  id: string;
  title: string;
  items: HabitsGridItem[];
}

export interface HabitsGridResult {
  logicalToday: string;
  items: HabitsGridItem[];
  sections: HabitsGridSection[];
  meta: {
    serverFiltered: true;
    filtersVersion: string;
    serverTime: string;
  };
}

function extraDataForApi(value: unknown): string | null {
  if (value == null || value === '') return null;
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value);
  } catch {
    return null;
  }
}

/**
 * habits-grid 打卡窗口：养成/戒除只查逻辑今日；任务型查周期起点→今日。
 * 禁止默认 -400 天全量。
 */
export function resolveHabitsGridCheckInStartYmd(
  logicalToday: string,
  habits: Array<{ extra_data?: unknown }>,
): string {
  let earliest = logicalToday;
  for (const habit of habits) {
    const extra = extraDataForApi(habit.extra_data);
    if (!extra) continue;
    let parsed: { habitKind?: unknown; schedule?: { activeTab?: unknown } };
    try {
      parsed = JSON.parse(extra) as typeof parsed;
    } catch {
      continue;
    }
    if (parsed.habitKind !== 'task') continue;
    const tab = typeof parsed.schedule?.activeTab === 'string' ? parsed.schedule.activeTab : '每月';
    let periodStart = logicalToday;
    if (tab === '每日') {
      periodStart = logicalToday;
    } else if (tab === '每周') {
      periodStart = formatLocalYmdFromDate(startOfWeekMonday(logicalYmdToLocalDate(logicalToday)));
    } else if (tab === '每年') {
      periodStart = `${logicalToday.slice(0, 4)}-01-01`;
    } else {
      periodStart = `${logicalToday.slice(0, 7)}-01`;
    }
    if (periodStart < earliest) earliest = periodStart;
  }
  return earliest;
}

function resolveContextRef(
  raw: string | null | undefined,
  contexts: Record<string, unknown>[],
): { id: string; name: string } | null {
  const value = raw?.trim() || '';
  if (!value) return null;
  for (const ctx of contexts) {
    const id = String(ctx.id ?? '').trim();
    const name = String(ctx.name ?? '').trim();
    if (value === id || value === name) {
      return { id: id || name, name: name || id };
    }
  }
  return { id: value, name: value };
}

function buildCheckInsByHabit(
  rows: Record<string, unknown>[],
): Map<string, Record<string, number>> {
  const byHabit = new Map<string, Record<string, number>>();
  for (const row of rows) {
    const habitId = String(row.habit_id ?? '');
    const recordDate = String(row.record_date ?? '').trim().slice(0, 10);
    if (!habitId || !recordDate) continue;
    const count = Math.max(0, Math.floor(Number(row.count ?? 0)));
    const prev = byHabit.get(habitId) ?? {};
    prev[recordDate] = (prev[recordDate] ?? 0) + count;
    byHabit.set(habitId, prev);
  }
  return byHabit;
}

function buildTodayCheckIns(
  rows: Record<string, unknown>[],
  logicalToday: string,
): Map<string, number> {
  const map = new Map<string, number>();
  for (const row of rows) {
    const recordDate = String(row.record_date ?? '').trim().slice(0, 10);
    if (recordDate !== logicalToday) continue;
    const habitId = String(row.habit_id ?? '');
    if (!habitId) continue;
    const count = Math.max(0, Math.floor(Number(row.count ?? 0)));
    map.set(habitId, (map.get(habitId) ?? 0) + count);
  }
  return map;
}

/**
 * 情境内：未完成在前、已完成沉底；组内稳定按 id。
 * 情境间：按 contextSortOrder / 标题（不再使用标签权重）。
 */
function sortHabitsGridSections(
  sections: HabitsGridSection[],
  contextSortOrderById: Map<string, number>,
): HabitsGridSection[] {
  const done = (item: HabitsGridItem) => Boolean(item.displayCompleted);
  const sorted = sections.map((sec) => ({
    ...sec,
    items: [...sec.items].sort((a, b) => {
      const da = done(a);
      const db = done(b);
      if (da !== db) return da ? 1 : -1;
      return a.id.localeCompare(b.id);
    }),
  }));
  sorted.sort((a, b) => {
    const orderA = contextSortOrderById.get(a.id) ?? 1_000_000;
    const orderB = contextSortOrderById.get(b.id) ?? 1_000_000;
    if (orderA !== orderB) return orderA - orderB;
    return a.title.localeCompare(b.title, 'zh');
  });
  return sorted;
}

function assembleHabitsGridResult(params: {
  logicalToday: string;
  habits: Record<string, unknown>[];
  contexts: Record<string, unknown>[];
  checkInRows: Record<string, unknown>[];
  dayBoundary: TasksDayBoundary;
}): HabitsGridResult {
  const { logicalToday, habits, contexts, checkInRows, dayBoundary } = params;
  const habitCheckInsByHabit = buildCheckInsByHabit(checkInRows);
  const todayCheckIns = buildTodayCheckIns(checkInRows, logicalToday);

  const habitRows = habits.map((row) => ({
    id: String(row.id ?? ''),
    name: String(row.name ?? ''),
    icon: String(row.icon ?? ''),
    note: row.note == null ? null : String(row.note),
    extra_data: extraDataForApi(row.extra_data),
    context: row.context == null ? null : String(row.context),
    created_at: row.created_at == null ? undefined : String(row.created_at),
  }));

  const allItems = buildHabitsGridItemsForDay({
    logicalYmd: logicalToday,
    habits: habitRows,
    habitCheckInsByHabit,
    todayCheckIns,
    dayBoundary,
  }).map((item) => {
    const resolved = resolveContextRef(item.context, contexts);
    return {
      ...item,
      context: resolved?.id ?? item.context,
    };
  });

  const itemsByContext = new Map<string, HabitsGridItem[]>();
  for (const item of allItems) {
    const resolved = resolveContextRef(item.context, contexts);
    const bucketKey = resolved?.name ?? '';
    const bucket = itemsByContext.get(bucketKey) ?? [];
    bucket.push(item);
    itemsByContext.set(bucketKey, bucket);
  }

  const sortedContexts = [...contexts].sort(
    (a, b) => Number(a.sort_order ?? 0) - Number(b.sort_order ?? 0),
  );
  const contextSortOrderById = new Map<string, number>();
  for (const ctx of contexts) {
    const id = String(ctx.id ?? '').trim();
    if (!id) continue;
    contextSortOrderById.set(id, Number(ctx.sort_order ?? 1000));
  }

  const sections: HabitsGridSection[] = [];
  const usedContexts = new Set<string>();

  for (const ctx of sortedContexts) {
    const name = String(ctx.name ?? '').trim();
    if (!name) continue;
    const items = itemsByContext.get(name);
    if (!items || items.length === 0) continue;
    usedContexts.add(name);
    sections.push({
      id: String(ctx.id ?? name),
      title: name,
      items,
    });
  }

  for (const [ctxName, items] of itemsByContext) {
    if (!ctxName || usedContexts.has(ctxName)) continue;
    sections.push({
      id: ctxName,
      title: ctxName,
      items,
    });
  }

  const orphanItems = itemsByContext.get('') ?? [];
  if (orphanItems.length > 0) {
    sections.push({
      id: '__uncategorized__',
      title: '未分类',
      items: orphanItems,
    });
  }

  const sortedSections = sortHabitsGridSections(sections, contextSortOrderById);

  return {
    logicalToday,
    items: sortedSections.flatMap((sec) => sec.items),
    sections: sortedSections,
    meta: {
      serverFiltered: true,
      filtersVersion: TASKS_PAGE_FILTERS_VERSION,
      serverTime: new Date().toISOString(),
    },
  };
}

/** 旧路径：listAllRecords（HABITS_GRID_SQL_V2=false 回滚） */
export async function getHabitsGridLegacy(
  params: TasksBootstrapParams,
): Promise<HabitsGridResult> {
  const context = resolveTasksBootstrapContext(params);
  const logicalToday = context.logicalToday;

  const [habits, contexts] = await Promise.all([
    listAllRecords('habits'),
    listAllRecords('habit_contexts'),
  ]);
  const checkInStart = resolveHabitsGridCheckInStartYmd(logicalToday, habits);
  const checkInRows = await listAllRecords('habit_check_ins', {
    startDate: checkInStart,
    endDate: logicalToday,
  });

  return assembleHabitsGridResult({
    logicalToday,
    habits,
    contexts,
    checkInRows,
    dayBoundary: context.dayBoundary,
  });
}

/** SQL v2：列裁剪 + check_ins 日期窗直查 */
export async function getHabitsGridSqlV2(
  params: TasksBootstrapParams,
): Promise<HabitsGridResult> {
  const context = resolveTasksBootstrapContext(params);
  const logicalToday = context.logicalToday;

  const [habits, contexts] = await Promise.all([
    loadHabitsForGridSql(),
    loadHabitContextsForGridSql(),
  ]);
  const checkInStart = resolveHabitsGridCheckInStartYmd(logicalToday, habits);
  const checkInRows = await loadHabitCheckInsForGridSql(checkInStart, logicalToday);

  return assembleHabitsGridResult({
    logicalToday,
    habits,
    contexts,
    checkInRows,
    dayBoundary: context.dayBoundary,
  });
}

/**
 * Phase 2：默认 SQL v2 + 短 TTL 缓存；`HABITS_GRID_SQL_V2=false` 回 legacy。
 * agent snapshot 与路由共用本入口，避免双实现漂移。
 */
export async function getHabitsGrid(params: TasksBootstrapParams): Promise<HabitsGridResult> {
  const context = resolveTasksBootstrapContext(params);
  const key = habitsGridCacheKey({
    logicalToday: context.logicalToday,
    hour: context.dayBoundary.hour,
    minute: context.dayBoundary.minute,
  });
  const { value } = await cachedGetOrSet(
    key,
    () =>
      tasksPageConfig.habitsGridSqlV2
        ? getHabitsGridSqlV2(params)
        : getHabitsGridLegacy(params),
    habitsGridCacheOpts(),
  );
  return value;
}
