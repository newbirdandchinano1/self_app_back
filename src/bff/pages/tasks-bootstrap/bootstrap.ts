import type { RowDataPacket } from 'mysql2';
import { getTableMeta, listAllRecords } from '../../../platform/crud/crud.js';
import { db } from '../../../db/index.js';
import { tasksPageConfig } from '../../../config/index.js';
import {
  isStandaloneTodoInTasksPageList,
  sortStandaloneTodos,
} from '../../calendar/aggregation/index.js';
import { formatRowsDateTimesForApi } from '../../../utils/logical-day.js';
import type { CalendarTaskRow } from '../../calendar/types.js';
import { COMPLETION_HEATMAP_WEEKS } from '../../calendar/heatmap-range.js';
import { isValidYmd } from '../../../utils/ymd.js';
import { TASKS_PAGE_FILTERS_VERSION, TasksBootstrapError } from './errors.js';
import {
  isDangerousTasksBootstrapInclude,
  logDangerousBootstrapAttempt,
  parseTasksBootstrapInclude,
} from './parse-include.js';
import {
  buildMatrixWeekScheduleFilter,
  getBootstrapListOptions,
  loadTableVersions,
  parseCsv,
  parseTaskPageViews,
  quoteIdent,
  resolveTaskViewPagination,
  resolveTasksBootstrapContext,
} from './context.js';
import {
  TASK_VIEW_DEFAULT_LIMIT,
  TASK_VIEW_SELECT_COLUMNS,
  type TaskPageView,
  type TasksBootstrapContext,
  type TasksBootstrapParams,
  type TasksBootstrapResult,
  type TasksBootstrapTable,
} from './types.js';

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
    // 写副作用（遗留）：getOrCreateDefaultWallet 在钱包不存在时会 INSERT。
    // BFF 读路径本应禁止隐式写；此处保留行为兼容，后续应改为只读 get 或迁至显式 ensure 接口。
    loaders.push(
      import('../../../domains/points/points.js').then(({ getOrCreateDefaultWallet }) =>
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
  // 仅 SELECT MAX(id)，无 ChangeLog 写入。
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
