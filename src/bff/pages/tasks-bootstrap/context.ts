import {
  getTableFilteredSnapshotMeta,
  type ListOptions,
} from '../../../platform/crud/crud.js';
import {
  normalizeTasksDayBoundary,
} from '../../../utils/logical-day.js';
import {
  COMPLETION_HEATMAP_WEEKS,
  resolveHeatmapRange,
  resolveHabitCheckInStartYmd,
  resolveHeatmapEventCreatedAtBounds,
} from '../../calendar/heatmap-range.js';
import { dueDateYmd, isValidYmd } from '../../../utils/ymd.js';
import { formatScheduleDateToYMD } from '../../../utils/schedule-meta.js';
import {
  TASK_PAGE_VIEWS,
  TASK_VIEW_DEFAULT_LIMIT,
  TASK_VIEW_MAX_LIMIT,
  type TaskPageView,
  type TasksBootstrapContext,
  type TasksBootstrapParams,
  type TasksBootstrapTable,
  type TableVersionInfo,
} from './types.js';
import type { TasksDayBoundary } from '../../calendar/types.js';

export { COMPLETION_HEATMAP_WEEKS };

export function resolveTaskViewPagination(
  params: { page?: number; limit?: number },
  total: number,
): { page: number; limit: number; total: number; totalPages: number; offset: number } {
  const page = Math.max(1, params.page ?? 1);
  const limit = Math.min(
    TASK_VIEW_MAX_LIMIT,
    Math.max(1, params.limit ?? TASK_VIEW_DEFAULT_LIMIT),
  );
  const safeTotal = Math.max(0, total);
  return {
    page,
    limit,
    total: safeTotal,
    totalPages: Math.ceil(safeTotal / limit),
    offset: (page - 1) * limit,
  };
}

export function quoteIdent(name: string): string {
  return `\`${name.replace(/`/g, '``')}\``;
}

function parseCsv(raw?: string): string[] {
  return raw?.split(',').map((s) => s.trim()).filter(Boolean) ?? [];
}

export function parseTaskPageViews(params: TasksBootstrapParams): TaskPageView[] {
  const tokens = parseCsv(params.taskViews ?? params.taskView);
  if (tokens.length === 0) return [];
  if (tokens.includes('tasksPage')) return ['standaloneTodos', 'matrixWeek', 'projectTrees'];
  return tokens.filter((token): token is TaskPageView => TASK_PAGE_VIEWS.has(token as TaskPageView));
}

export { parseCsv };

function jsonUnquoteStr(path: string, column = 'extra_data'): string {
  const extra = quoteIdent(column);
  return `IF(JSON_VALID(${extra}), JSON_UNQUOTE(JSON_EXTRACT(${extra}, '${path}')), NULL)`;
}

function jsonUnquoteYmd(path: string, column = 'extra_data'): string {
  const extra = quoteIdent(column);
  return `IF(JSON_VALID(${extra}), LEFT(JSON_UNQUOTE(JSON_EXTRACT(${extra}, '${path}')), 10), NULL)`;
}

/** 本周列表：计划窗与 [weekStart, weekEnd] 有交集（按 schedule 优先级，最后才看 due_date） */
export function buildMatrixWeekScheduleFilter(
  weekStart: string,
  weekEnd: string,
  columns: Set<string>,
): { sql: string; values: unknown[] } {
  const scheduleMode = jsonUnquoteStr('$.schedule.mode');
  const rangeStart = jsonUnquoteYmd('$.schedule.range.start');
  const rangeEnd = jsonUnquoteYmd('$.schedule.range.end');
  const scheduleDate = jsonUnquoteYmd('$.schedule.date');

  const hasTimeRange = `(
    ${scheduleMode} = 'time'
    AND ${rangeStart} IS NOT NULL AND ${rangeStart} != ''
    AND ${rangeEnd} IS NOT NULL AND ${rangeEnd} != ''
  )`;

  const timeRangeIntersect = `(
    ${hasTimeRange}
    AND ${rangeStart} <= ?
    AND ? <= ${rangeEnd}
  )`;

  const scheduleDateInWeek = `(
    NOT ${hasTimeRange}
    AND ${scheduleDate} IS NOT NULL AND ${scheduleDate} != ''
    AND ${scheduleDate} BETWEEN ? AND ?
  )`;

  const parts = [timeRangeIntersect, scheduleDateInWeek];
  const values: unknown[] = [weekEnd, weekStart, weekStart, weekEnd];

  if (columns.has('due_date')) {
    const dueCol = quoteIdent('due_date');
    parts.push(`(
      NOT ${hasTimeRange}
      AND (${scheduleDate} IS NULL OR ${scheduleDate} = '')
      AND ${dueCol} IS NOT NULL AND ${dueCol} != ''
      AND LEFT(${dueCol}, 10) BETWEEN ? AND ?
    )`);
    values.push(weekStart, weekEnd);
  }

  return { sql: `(${parts.join(' OR ')})`, values };
}

export function matchesMatrixWeekScheduleWindow(
  extraData: string | null | undefined,
  dueDate: string | null | undefined,
  weekStart: string,
  weekEnd: string,
): boolean {
  let schedule: Record<string, unknown> | null = null;
  try {
    if (extraData?.trim()) {
      const parsed = JSON.parse(extraData) as { schedule?: Record<string, unknown> };
      schedule = parsed.schedule ?? null;
    }
  } catch {
    /* ignore */
  }

  const mode = typeof schedule?.mode === 'string' ? schedule.mode : '';
  const range = schedule?.range as { start?: string; end?: string } | undefined;

  if (mode === 'time' && range?.start?.trim() && range?.end?.trim()) {
    const start = formatScheduleDateToYMD(range.start);
    const end = formatScheduleDateToYMD(range.end);
    return start <= weekEnd && weekStart <= end;
  }

  const dateRaw = schedule?.date;
  if (typeof dateRaw === 'string' && dateRaw.trim()) {
    const date = formatScheduleDateToYMD(dateRaw);
    return date >= weekStart && date <= weekEnd;
  }

  const due = dueDateYmd(dueDate);
  if (due) {
    return due >= weekStart && due <= weekEnd;
  }

  return false;
}

export function resolveTasksBootstrapContext(params: TasksBootstrapParams): TasksBootstrapContext {
  const dayBoundary: TasksDayBoundary = normalizeTasksDayBoundary({
    hour: params.dayBoundaryHour ?? 0,
    minute: params.dayBoundaryMinute ?? 0,
  });

  const { startYmd: heatmapStart, endYmd: heatmapEnd, logicalToday } = resolveHeatmapRange({
    heatmapStart: params.heatmapStart,
    heatmapEnd: params.heatmapEnd,
    dayBoundary,
  });

  const habitCheckInMonths = Number.isFinite(params.habitCheckInMonths)
    ? Math.max(1, Math.min(120, params.habitCheckInMonths!))
    : 24;

  const habitCheckInStart =
    params.habitCheckInStart?.trim() && isValidYmd(params.habitCheckInStart)
      ? params.habitCheckInStart.trim()
      : resolveHabitCheckInStartYmd(logicalToday, habitCheckInMonths);

  const habitCheckInEnd =
    params.habitCheckInEnd?.trim() && isValidYmd(params.habitCheckInEnd)
      ? params.habitCheckInEnd.trim()
      : logicalToday;

  const resolvedLogicalToday =
    params.logicalToday?.trim() && isValidYmd(params.logicalToday)
      ? params.logicalToday.trim()
      : logicalToday;

  return {
    dayBoundary,
    logicalToday: resolvedLogicalToday,
    heatmapStart,
    heatmapEnd,
    habitCheckInStart,
    habitCheckInEnd,
    habitCheckInMonths,
  };
}

export function getBootstrapListOptions(
  table: TasksBootstrapTable,
  context: TasksBootstrapContext,
): ListOptions {
  if (table === 'habit_check_ins') {
    return {
      startDate: context.habitCheckInStart,
      endDate: context.habitCheckInEnd,
    };
  }
  if (table === 'task_execution_events') {
    return resolveHeatmapEventCreatedAtBounds(
      context.heatmapStart,
      context.heatmapEnd,
      context.dayBoundary,
    );
  }
  if (table === 'frog_completion_events') {
    return {
      assignedYmdGte: context.heatmapStart,
      assignedYmdLte: context.heatmapEnd,
    };
  }
  return {};
}

export async function loadTableVersions(
  tables: readonly TasksBootstrapTable[],
  context: TasksBootstrapContext,
): Promise<Record<string, TableVersionInfo>> {
  const entries = await Promise.all(
    tables.map(async (table) => {
      const snap = await getTableFilteredSnapshotMeta(table, getBootstrapListOptions(table, context));
      return [
        table,
        {
          count: snap.count,
          version: snap.version,
          maxUpdatedAt: snap.maxUpdatedAt,
        },
      ] as const;
    }),
  );
  return Object.fromEntries(entries);
}
