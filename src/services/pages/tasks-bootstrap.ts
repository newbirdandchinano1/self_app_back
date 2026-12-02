import type { RowDataPacket } from 'mysql2';
import {
  cachedGetOrSet,
  habitsGridCacheKey,
  habitsGridCacheOpts,
} from '../../cache/index.js';
import {
  getTableFilteredSnapshotMeta,
  getTableMeta,
  listAllRecords,
  type ListOptions,
} from '../crud.js';
import { db } from '../../db/index.js';
import { tasksPageConfig } from '../../config/index.js';
import {
  buildHabitsGridItemsForDay,
  isStandaloneTodoInTasksPageList,
  sortStandaloneTodos,
  type HabitsGridItem,
} from '../calendar/aggregation.js';
import {
  addDaysToLogicalYmd,
  formatLocalYmdFromDate,
  formatRowsDateTimesForApi,
  logicalYmdToLocalDate,
  normalizeTasksDayBoundary,
  startOfWeekMonday,
} from '../calendar/logical-day.js';
import type { CalendarTaskRow, TasksDayBoundary } from '../calendar/types.js';
import {
  COMPLETION_HEATMAP_WEEKS,
  resolveHeatmapRange,
  resolveHabitCheckInStartYmd,
  resolveHeatmapEventCreatedAtBounds,
} from '../calendar/heatmap-range.js';
import { dueDateYmd, isValidYmd } from '../../utils/ymd.js';
import { formatScheduleDateToYMD } from '../../utils/schedule-meta.js';
import { getRequestContext } from '../../utils/request-context.js';
import {
  loadHabitCheckInsForGridSql,
  loadHabitContextsForGridSql,
  loadHabitsForGridSql,
} from './habits-grid-query.js';

export const TASKS_PAGE_FILTERS_VERSION = 'tasks-page-v1';

/** 阶段 B1：危险大 bootstrap 拒绝 / 迁移提示 */
export class TasksBootstrapError extends Error {
  constructor(
    message: string,
    public status = 410,
  ) {
    super(message);
    this.name = 'TasksBootstrapError';
  }
}

/** 任务视图只选页面字段（与 CalendarTaskRow / 客户端同步列对齐） */
const TASK_VIEW_SELECT_COLUMNS = [
  'id',
  'title',
  'description',
  'status',
  'priority',
  'due_date',
  'frog_assigned_on',
  'completed_at',
  'created_at',
  'updated_at',
  'sync_status',
  'project_id',
  'category_id',
  'parent_task_id',
  'note',
  'extra_data',
  'sort_order',
] as const;

const FULL_TABLES = [
  'projects',
  'project_categories',
  'tasks',
  'task_categories',
  'task_items',
  'habits',
  'habit_contexts',
] as const;

export const TASKS_BOOTSTRAP_TABLES = [
  ...FULL_TABLES,
  'habit_check_ins',
  'task_execution_events',
  'frog_completion_events',
] as const;

export type TasksBootstrapTable = (typeof TASKS_BOOTSTRAP_TABLES)[number];

const INCLUDE_ALIASES: Record<string, keyof TasksBootstrapInclude | 'heatmap'> = {
  projects: 'projects',
  projectcategories: 'projects',
  project_categories: 'projects',
  projectCategories: 'projects',
  tasks: 'tasks',
  taskcategories: 'taskCategories',
  task_categories: 'taskCategories',
  taskCategories: 'taskCategories',
  taskitems: 'taskItems',
  task_items: 'taskItems',
  taskItems: 'taskItems',
  habits: 'habits',
  habitcontexts: 'habitContexts',
  habit_contexts: 'habitContexts',
  habitContexts: 'habitContexts',
  habitcheckins: 'habitCheckIns',
  habit_check_ins: 'habitCheckIns',
  habitCheckIns: 'habitCheckIns',
  taskexecutionevents: 'taskExecutionEvents',
  task_execution_events: 'taskExecutionEvents',
  taskExecutionEvents: 'taskExecutionEvents',
  frogcompletionevents: 'frogCompletionEvents',
  frog_completion_events: 'frogCompletionEvents',
  frogCompletionEvents: 'frogCompletionEvents',
  pointswallet: 'pointsWallet',
  points_wallet: 'pointsWallet',
  pointsWallet: 'pointsWallet',
  heatmap: 'heatmap',
};

export type TasksBootstrapInclude = {
  projects: boolean;
  projectCategories: boolean;
  tasks: boolean;
  taskCategories: boolean;
  taskItems: boolean;
  habits: boolean;
  habitContexts: boolean;
  habitCheckIns: boolean;
  taskExecutionEvents: boolean;
  frogCompletionEvents: boolean;
  pointsWallet: boolean;
};

export interface TasksBootstrapParams {
  dayBoundaryHour?: number;
  dayBoundaryMinute?: number;
  heatmapStart?: string;
  heatmapEnd?: string;
  habitCheckInStart?: string;
  habitCheckInEnd?: string;
  habitCheckInMonths?: number;
  include?: string;
  taskView?: string;
  taskViews?: string;
  logicalToday?: string;
  weekStart?: string;
  weekEnd?: string;
  projectIds?: string;
  includeCompleted?: boolean;
  includeCancelled?: boolean;
  includeShelved?: boolean;
  page?: number;
  limit?: number;
}

export interface TasksBootstrapContext {
  dayBoundary: TasksDayBoundary;
  logicalToday: string;
  heatmapStart: string;
  heatmapEnd: string;
  habitCheckInStart: string;
  habitCheckInEnd: string;
  habitCheckInMonths: number;
}

export interface TableVersionInfo {
  count: number;
  version: string | null;
  maxUpdatedAt: string | null;
}

type TaskPageView = 'standaloneTodos' | 'matrixWeek' | 'projectTrees';

const TASK_PAGE_VIEWS = new Set<TaskPageView>([
  'standaloneTodos',
  'matrixWeek',
  'projectTrees',
]);

export const TASK_VIEW_DEFAULT_LIMIT = 200;
export const TASK_VIEW_MAX_LIMIT = 500;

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

function quoteIdent(name: string): string {
  return `\`${name.replace(/`/g, '``')}\``;
}

function isBlankColumn(column: string): string {
  const q = quoteIdent(column);
  return `(${q} IS NULL OR ${q} = '')`;
}

function isPresentColumn(column: string): string {
  const q = quoteIdent(column);
  return `(${q} IS NOT NULL AND ${q} != '')`;
}

function optionalNotPendingDelete(columns: Set<string>): string[] {
  return columns.has('sync_status') ? [`(sync_status IS NULL OR sync_status != 'pending_delete')`] : [];
}

function optionalNotDeleted(columns: Set<string>): string[] {
  return columns.has('deleted_at') ? ['deleted_at IS NULL'] : [];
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

function addStatusFilters(
  where: string[],
  values: unknown[],
  columns: Set<string>,
  params: TasksBootstrapParams,
): void {
  if (!columns.has('status')) return;
  const excluded = new Set<string>();
  if (!params.includeCompleted) excluded.add('done');
  if (!params.includeCancelled) excluded.add('cancelled');
  if (params.includeShelved === false) excluded.add('shelved');
  if (excluded.size === 0) return;
  where.push(`(status IS NULL OR status NOT IN (${[...excluded].map(() => '?').join(', ')}))`);
  values.push(...excluded);
}

function toCalendarTaskRow(row: Record<string, unknown>): CalendarTaskRow {
  return {
    id: String(row.id ?? ''),
    project_id: (row.project_id as string | null) ?? null,
    parent_task_id: (row.parent_task_id as string | null) ?? null,
    title: String(row.title ?? ''),
    status: String(row.status ?? ''),
    priority: Number(row.priority ?? 0),
    due_date: (row.due_date as string | null) ?? null,
    completed_at: (row.completed_at as string | null) ?? null,
    created_at: String(row.created_at ?? ''),
    updated_at: String(row.updated_at ?? ''),
    extra_data: (row.extra_data as string | null) ?? null,
    frog_assigned_on: (row.frog_assigned_on as string | null) ?? null,
  };
}

function filterStandaloneTodosRows(
  rows: Record<string, unknown>[],
  context: TasksBootstrapContext,
  params: TasksBootstrapParams,
): Record<string, unknown>[] {
  let filtered = rows.filter((row) =>
    isStandaloneTodoInTasksPageList(toCalendarTaskRow(row), context.logicalToday, context.dayBoundary),
  );
  if (params.includeShelved === false) {
    filtered = filtered.filter((row) => row.status !== 'shelved');
  }
  return sortStandaloneTodos(filtered, context.logicalToday);
}

async function loadFilteredTasks(params: TasksBootstrapParams, context: TasksBootstrapContext) {
  const views = parseTaskPageViews(params);
  if (views.length === 0) return null;

  const meta = await getTableMeta('tasks');
  const columns = new Set(meta.columns);
  const selectCols = TASK_VIEW_SELECT_COLUMNS.filter((c) => columns.has(c))
    .map(quoteIdent)
    .join(', ');
  const baseWhere = [...optionalNotDeleted(columns), ...optionalNotPendingDelete(columns)];
  const projectIds = parseCsv(params.projectIds);
  const byId = new Map<string, Record<string, unknown>>();
  const grouped: Record<TaskPageView, Record<string, unknown>[]> = {
    standaloneTodos: [],
    matrixWeek: [],
    projectTrees: [],
  };

  /** 稳定排序：updated_at DESC, id DESC，保证分页可复现 */
  async function selectRows(
    where: string[],
    values: unknown[],
    orderBy = 'updated_at DESC, id DESC',
  ) {
    const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const [rows] = await db.query<RowDataPacket[]>(
      `SELECT ${selectCols} FROM tasks ${whereSql} ORDER BY ${orderBy}`,
      values,
    );
    return rows.map((row) => row as Record<string, unknown>);
  }

  for (const view of views) {
    if (view === 'standaloneTodos') {
      const where = [...baseWhere, isBlankColumn('project_id'), isBlankColumn('parent_task_id')];
      const values: unknown[] = [];
      // SQL 先排除明确不需要的状态；日界/重复仍保留 Node 过滤（口径复杂，不可贸然下推）
      addStatusFilters(where, values, columns, {
        ...params,
        includeCompleted: true,
        includeCancelled: true,
      });
      const rawRows = await selectRows(where, values);
      grouped.standaloneTodos = filterStandaloneTodosRows(rawRows, context, params);
    }

    if (view === 'matrixWeek') {
      const where = [...baseWhere];
      const values: unknown[] = [];
      if (projectIds.length > 0) {
        where.push(`project_id IN (${projectIds.map(() => '?').join(', ')})`);
        values.push(...projectIds);
      } else {
        where.push(`(${isPresentColumn('project_id')} OR ${isPresentColumn('parent_task_id')})`);
      }
      addStatusFilters(where, values, columns, {
        ...params,
        includeCompleted: false,
        includeCancelled: false,
      });
      const start =
        params.weekStart?.trim() && isValidYmd(params.weekStart)
          ? params.weekStart.trim()
          : context.logicalToday;
      const end =
        params.weekEnd?.trim() && isValidYmd(params.weekEnd) ? params.weekEnd.trim() : start;
      const scheduleFilter = buildMatrixWeekScheduleFilter(start, end, columns);
      where.push(scheduleFilter.sql);
      values.push(...scheduleFilter.values);
      grouped.matrixWeek = await selectRows(where, values);
    }

    if (view === 'projectTrees') {
      // B2：无 projectIds 禁止扫用户全部项目任务
      if (projectIds.length === 0) {
        grouped.projectTrees = [];
        continue;
      }
      const where = [...baseWhere];
      const values: unknown[] = [];
      where.push(`project_id IN (${projectIds.map(() => '?').join(', ')})`);
      values.push(...projectIds);
      // 状态过滤留到调用方/客户端；树结构完整性要求先拉全树再裁
      const roots = await selectRows(where, values);
      const treeById = new Map<string, Record<string, unknown>>();
      const queue = [...roots];
      for (const row of roots) {
        treeById.set(String(row.id), row);
      }
      // 子节点扇出上限：每批 200，总节点软顶 5000，防止异常深树拖垮连接池
      const MAX_TREE_NODES = 5000;
      while (queue.length > 0 && treeById.size < MAX_TREE_NODES) {
        const batch = queue.splice(0, 200);
        const ids = batch.map((row) => String(row.id)).filter(Boolean);
        if (ids.length === 0) continue;
        const childWhere = [
          ...baseWhere,
          `parent_task_id IN (${ids.map(() => '?').join(', ')})`,
        ];
        const children = await selectRows(childWhere, ids);
        for (const child of children) {
          const id = String(child.id);
          if (treeById.has(id)) continue;
          if (treeById.size >= MAX_TREE_NODES) break;
          treeById.set(id, child);
          queue.push(child);
        }
      }
      grouped.projectTrees = [...treeById.values()];
    }
  }

  for (const rows of Object.values(grouped)) {
    for (const row of rows) {
      byId.set(String(row.id), row);
    }
  }

  const singleView = views.length === 1 ? views[0] : null;
  const allRows = singleView ? grouped[singleView] : [...byId.values()];
  const paging = resolveTaskViewPagination(params, allRows.length);

  return {
    unionRows: formatRowsDateTimesForApi(
      allRows.slice(paging.offset, paging.offset + paging.limit),
      'tasks',
    ),
    grouped,
    meta: {
      tasksScope: singleView ?? 'tasksPageFiltered',
      serverFiltered: true as const,
      filtersVersion: TASKS_PAGE_FILTERS_VERSION,
      taskViews: views,
      logicalToday: context.logicalToday,
      weekStart: params.weekStart,
      weekEnd: params.weekEnd,
      page: paging.page,
      limit: paging.limit,
      total: paging.total,
      totalPages: paging.totalPages,
    },
  };
}

function defaultInclude(): TasksBootstrapInclude {
  return {
    projects: true,
    projectCategories: true,
    tasks: true,
    taskCategories: true,
    taskItems: true,
    habits: true,
    habitContexts: true,
    habitCheckIns: true,
    taskExecutionEvents: true,
    frogCompletionEvents: true,
    pointsWallet: true,
  };
}

export function parseTasksBootstrapInclude(raw?: string): TasksBootstrapInclude {
  const flags = defaultInclude();
  if (!raw?.trim()) return flags;

  const next = { ...flags };
  for (const key of Object.keys(next) as (keyof TasksBootstrapInclude)[]) {
    next[key] = false;
  }

  const tokens = raw.split(',').map((s) => s.trim()).filter(Boolean);
  for (const token of tokens) {
    const normalized = INCLUDE_ALIASES[token] ?? INCLUDE_ALIASES[token.toLowerCase()];
    if (normalized === 'heatmap') {
      next.taskExecutionEvents = true;
      next.frogCompletionEvents = true;
      continue;
    }
    if (normalized) {
      next[normalized] = true;
    }
  }

  return next;
}

/** 无 taskView 且含事件/打卡或多个大表 → 危险 bootstrap */
export function isDangerousTasksBootstrapInclude(include: TasksBootstrapInclude): boolean {
  if (include.taskExecutionEvents || include.frogCompletionEvents || include.habitCheckIns) {
    return true;
  }
  const largeTables = [
    include.projects,
    include.tasks,
    include.habits,
    include.taskItems,
    include.taskCategories,
    include.projectCategories,
    include.habitContexts,
  ].filter(Boolean).length;
  return largeTables >= 3;
}

export function countEnabledBootstrapIncludes(include: TasksBootstrapInclude): number {
  return (Object.keys(include) as (keyof TasksBootstrapInclude)[]).filter((k) => include[k]).length;
}

function logDangerousBootstrapAttempt(opts: {
  include: TasksBootstrapInclude;
  rejected: boolean;
  userAgent?: string;
}): void {
  const ctx = getRequestContext();
  console.warn(
    JSON.stringify({
      type: 'dangerous_tasks_bootstrap',
      rejected: opts.rejected,
      request_id: ctx?.requestId ?? null,
      route: ctx?.route ?? '/pages/tasks',
      identity: ctx?.identityMasked ?? '-',
      ua: (opts.userAgent ?? '').slice(0, 160) || null,
      includes: (Object.keys(opts.include) as (keyof TasksBootstrapInclude)[])
        .filter((k) => opts.include[k]),
    }),
  );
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

async function loadTableVersions(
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

export interface TasksBootstrapResult {
  projects?: Record<string, unknown>[];
  projectCategories?: Record<string, unknown>[];
  tasks?: Record<string, unknown>[] | {
    standaloneTodos: Record<string, unknown>[];
    matrixWeek: Record<string, unknown>[];
    projectTreeTasks: Record<string, unknown>[];
  };
  taskCategories?: Record<string, unknown>[];
  taskItems?: Record<string, unknown>[];
  habits?: Record<string, unknown>[];
  habitContexts?: Record<string, unknown>[];
  habitCheckIns?: Record<string, unknown>[];
  taskExecutionEvents?: Record<string, unknown>[];
  frogCompletionEvents?: Record<string, unknown>[];
  /** 缺省积分钱包；未 include 时不返回 */
  pointsWallet?: Record<string, unknown> | null;
  meta: {
    serverTime: string;
    logicalToday: string;
    heatmapStart: string;
    heatmapEnd: string;
    habitCheckInStart: string;
    habitCheckInEnd: string;
    completionHeatmapWeeks: number;
    tablesVersion: Record<string, TableVersionInfo>;
    tasksScope?: string;
    serverFiltered?: boolean;
    filtersVersion?: string;
    taskViews?: TaskPageView[];
    weekStart?: string;
    weekEnd?: string;
    page?: number;
    limit?: number;
    total?: number;
    totalPages?: number;
    snapshotAt?: string;
  };
}

export interface TasksSummaryResult {
  tables: Record<string, { count: number; version: string | null }>;
  meta: {
    serverTime: string;
    logicalToday: string;
    heatmapStart: string;
    heatmapEnd: string;
    habitCheckInStart: string;
    habitCheckInEnd: string;
    completionHeatmapWeeks: number;
  };
}

export async function getTasksPageSummary(params: TasksBootstrapParams): Promise<TasksSummaryResult> {
  const context = resolveTasksBootstrapContext(params);
  const versions = await loadTableVersions(TASKS_BOOTSTRAP_TABLES, context);

  const tables: Record<string, { count: number; version: string | null }> = {};
  for (const [table, info] of Object.entries(versions)) {
    tables[table] = { count: info.count, version: info.version };
  }

  return {
    tables,
    meta: {
      serverTime: new Date().toISOString(),
      logicalToday: context.logicalToday,
      heatmapStart: context.heatmapStart,
      heatmapEnd: context.heatmapEnd,
      habitCheckInStart: context.habitCheckInStart,
      habitCheckInEnd: context.habitCheckInEnd,
      completionHeatmapWeeks: COMPLETION_HEATMAP_WEEKS,
    },
  };
}

export async function getTasksPageBootstrap(
  params: TasksBootstrapParams & { userAgent?: string },
): Promise<TasksBootstrapResult> {
  const context = resolveTasksBootstrapContext(params);
  const views = parseTaskPageViews(params);
  // Phase 3: snapshot 会话开始时读取一次 cursor0，后续分页原样回传，禁止每页重读 MAX(id)。
  // taskView 视图请求不是 snapshot，不带 syncCursor/snapshotComplete。
  if (views.length > 0) {
    const filtered = await loadFilteredTasks(params, context);
    const serverTime = new Date().toISOString();
    const paging = resolveTaskViewPagination(params, filtered?.meta.total ?? 0);
    return {
      tasks: filtered?.unionRows ?? [],
      meta: {
        serverTime,
        logicalToday: context.logicalToday,
        heatmapStart: context.heatmapStart,
        heatmapEnd: context.heatmapEnd,
        habitCheckInStart: context.habitCheckInStart,
        habitCheckInEnd: context.habitCheckInEnd,
        completionHeatmapWeeks: COMPLETION_HEATMAP_WEEKS,
        tablesVersion: {},
        snapshotAt: serverTime,
        tasksScope: filtered?.meta.tasksScope ?? views[0] ?? 'tasksPageFiltered',
        serverFiltered: true,
        filtersVersion: TASKS_PAGE_FILTERS_VERSION,
        taskViews: views,
        weekStart: params.weekStart,
        weekEnd: params.weekEnd,
        page: filtered?.meta.page ?? paging.page,
        limit: filtered?.meta.limit ?? paging.limit,
        total: filtered?.meta.total ?? paging.total,
        totalPages: filtered?.meta.totalPages ?? paging.totalPages,
      },
    };
  }

  const include = parseTasksBootstrapInclude(params.include);

  // B1：无 taskView 的危险大包 → 记录调用方；生产默认拒绝
  if (isDangerousTasksBootstrapInclude(include)) {
    const reject = tasksPageConfig.dangerousBootstrapReject;
    logDangerousBootstrapAttempt({
      include,
      rejected: reject,
      userAgent: params.userAgent,
    });
    if (reject) {
      throw new TasksBootstrapError(
        '危险 tasks bootstrap 已停用：请改用 taskView 专用接口、/pages/tasks/habits-grid、/pages/tasks/completion-heatmap 或 /sync/snapshot-*。设置 TASKS_DANGEROUS_BOOTSTRAP_REJECT=false 可临时回滚为只告警。',
        410,
      );
    }
  }

  const loaders: Promise<void>[] = [];
  const result: TasksBootstrapResult = {
    meta: {
      serverTime: new Date().toISOString(),
      logicalToday: context.logicalToday,
      heatmapStart: context.heatmapStart,
      heatmapEnd: context.heatmapEnd,
      habitCheckInStart: context.habitCheckInStart,
      habitCheckInEnd: context.habitCheckInEnd,
      completionHeatmapWeeks: COMPLETION_HEATMAP_WEEKS,
      tablesVersion: {},
    },
  };

  if (include.projects) {
    loaders.push(
      listAllRecords('projects').then((rows) => {
        result.projects = rows;
      }),
    );
  }
  if (include.projectCategories) {
    loaders.push(
      listAllRecords('project_categories').then((rows) => {
        result.projectCategories = rows;
      }),
    );
  }
  if (include.tasks) {
    loaders.push(
      loadFilteredTasks(params, context).then((filtered) => {
        if (!filtered) {
          // B1/B2：禁止失败后链式全表 List
          result.tasks = [];
          Object.assign(result.meta, {
            tasksScope: 'tasksPageFiltered',
            serverFiltered: true,
            filtersVersion: TASKS_PAGE_FILTERS_VERSION,
            taskViews: [] as TaskPageView[],
            snapshotAt: result.meta.serverTime,
            page: 1,
            limit: TASK_VIEW_DEFAULT_LIMIT,
            total: 0,
            totalPages: 0,
          });
          return;
        }
        result.tasks = filtered.unionRows;
        Object.assign(result.meta, filtered.meta, { snapshotAt: result.meta.serverTime });
      }),
    );
  }
  if (include.taskCategories) {
    loaders.push(
      listAllRecords('task_categories').then((rows) => {
        result.taskCategories = rows;
      }),
    );
  }
  if (include.taskItems) {
    loaders.push(
      listAllRecords('task_items').then((rows) => {
        result.taskItems = rows;
      }),
    );
  }
  if (include.habits) {
    loaders.push(
      listAllRecords('habits').then((rows) => {
        result.habits = rows;
      }),
    );
  }
  if (include.habitContexts) {
    loaders.push(
      listAllRecords('habit_contexts').then((rows) => {
        result.habitContexts = rows;
      }),
    );
  }
  if (include.habitCheckIns) {
    loaders.push(
      listAllRecords('habit_check_ins', getBootstrapListOptions('habit_check_ins', context)).then(
        (rows) => {
          result.habitCheckIns = rows;
        },
      ),
    );
  }
  if (include.taskExecutionEvents) {
    loaders.push(
      listAllRecords(
        'task_execution_events',
        getBootstrapListOptions('task_execution_events', context),
      ).then((rows) => {
        result.taskExecutionEvents = rows;
      }),
    );
  }
  if (include.frogCompletionEvents) {
    loaders.push(
      listAllRecords(
        'frog_completion_events',
        getBootstrapListOptions('frog_completion_events', context),
      ).then((rows) => {
        result.frogCompletionEvents = rows;
      }),
    );
  }
  if (include.pointsWallet) {
    loaders.push(
      import('../points.js').then(({ getOrCreateDefaultWallet }) =>
        getOrCreateDefaultWallet().then((wallet) => {
          result.pointsWallet = wallet as unknown as Record<string, unknown>;
        }),
      ),
    );
  }

  await Promise.all(loaders);

  const versionTables: TasksBootstrapTable[] = [];
  if (include.projects) versionTables.push('projects');
  if (include.projectCategories) versionTables.push('project_categories');
  if (include.tasks) versionTables.push('tasks');
  if (include.taskCategories) versionTables.push('task_categories');
  if (include.taskItems) versionTables.push('task_items');
  if (include.habits) versionTables.push('habits');
  if (include.habitContexts) versionTables.push('habit_contexts');
  if (include.habitCheckIns) versionTables.push('habit_check_ins');
  if (include.taskExecutionEvents) versionTables.push('task_execution_events');
  if (include.frogCompletionEvents) versionTables.push('frog_completion_events');

  result.meta.tablesVersion = await loadTableVersions(versionTables, context);

  // Phase 3 (Decision 1/5): snapshot 模式唯一全量协议。会话开始时读一次 cursor0，
  // 后续分页由客户端原样回传（此处单次返回即为完整 snapshot，snapshotComplete=true）。
  try {
    const [maxRows] = await db.query<RowDataPacket[]>(
      'SELECT MAX(id) AS max_id FROM sync_change_log',
    );
    const cursor0 = maxRows[0]?.max_id == null ? 0 : Number(maxRows[0].max_id);
    (result.meta as Record<string, unknown>).syncCursor = cursor0;
    (result.meta as Record<string, unknown>).snapshotComplete = true;
  } catch {
    (result.meta as Record<string, unknown>).syncCursor = 0;
    (result.meta as Record<string, unknown>).snapshotComplete = true;
  }

  return result;
}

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
