/**
 * Completion heatmap 读路径（阶段 2.G）。
 * SQL 聚合复用 ../completion-heatmap-sql；BFF 只读：无写副作用。
 */
import type { RowDataPacket } from 'mysql2';
import { db } from '../../../db/index.js';
import {
  cachedGetOrSet,
  heatmapCacheKey,
  heatmapCacheOpts,
} from '../../../cache/index.js';
import {
  addDaysToLogicalYmd,
  compareTaskAuditDatetime,
  getLogicalYmdFromCreatedAt,
} from '../../../utils/logical-day.js';
import { taskHasRepeatingSchedule } from '../../calendar/aggregation/index.js';
import type { TasksDayBoundary } from '../../calendar/types.js';
import { isValidYmd } from '../../../utils/ymd.js';
import {
  COMPLETION_HEATMAP_WEEKS,
  resolveHeatmapEventCreatedAtBounds,
  resolveHeatmapRange,
} from '../../calendar/heatmap-range.js';
import {
  excludeTodosAlreadyCountedAsFrogs,
  filterNetCompletedEvents,
} from '../../calendar/net-completion.js';
import { tasksPageConfig } from '../../../config/index.js';
import {
  resolveTasksBootstrapContext,
  type TasksBootstrapParams,
} from '../tasks-bootstrap/index.js';
import {
  loadFrogDayAggregatesSql,
  loadRepeatingStandaloneTaskIdsForHeatmap,
  loadTodoNetDayAggregatesSql,
  mergeHeatmapDayCounts,
} from '../completion-heatmap-sql.js';
import { aggregateFrogEvents, type FrogLatest } from './frog-events.js';
import { overviewScopeEventSql, overviewScopeTaskSql } from './scope.js';

export interface DayCount {
  frogs: number;
  todos: number;
  total: number;
}

export type CompletionHeatmapFrogSubject = 'task' | 'project';

export interface CompletionHeatmapDayDetail {
  ymd: string;
  /** task_id 为青蛙主体：任务 id 或项目 id；主体已删时仍返回，标题优先快照 */
  frogs: Array<{
    task_id: string;
    task_title: string;
    subject?: CompletionHeatmapFrogSubject;
  }>;
  todos: Array<{ id: string; task_id: string; task_title: string; title: string }>;
}

export interface CompletionHeatmapResult {
  meta: {
    logicalToday: string;
    heatmapStart: string;
    heatmapEnd: string;
    completionHeatmapWeeks: number;
    serverTime: string;
    todoNetCompleted: true;
  };
  countsByDay: Record<string, DayCount>;
  dayDetail?: CompletionHeatmapDayDetail;
}

function normalizeAction(raw: unknown): string {
  return String(raw ?? '').trim();
}

type TodoEventRow = {
  id: string;
  task_id: string;
  task_title: string;
  action: string;
  created_at: string;
  logicalYmd: string;
};

async function loadRepeatingStandaloneTaskIds(): Promise<Set<string>> {
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT id, extra_data FROM tasks WHERE ${overviewScopeTaskSql()}`,
  );
  const ids = new Set<string>();
  for (const row of rows) {
    const id = String(row.id ?? '').trim();
    if (!id) continue;
    const extra = row.extra_data == null ? null : String(row.extra_data);
    if (taskHasRepeatingSchedule(extra)) ids.add(id);
  }
  return ids;
}

/**
 * B5：待办事件必须带日期下界（逻辑日 → created_at 墙上时钟）。
 * 不下上界：非重复净完成需要窗口后的 reopen 才能正确「不计」；
 * 禁止无范围把全表事件拉进内存。
 */
async function loadScopedTodoEvents(
  startYmd: string,
  boundary: TasksDayBoundary,
): Promise<Record<string, unknown>[]> {
  const { createdAtGte } = resolveHeatmapEventCreatedAtBounds(startYmd, startYmd, boundary);
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT tee.id, tee.task_id, tee.action, tee.created_at, tee.task_title
     FROM task_execution_events tee
     WHERE tee.action IN ('completed', 'reopened')
       AND tee.created_at >= ?
       AND ${overviewScopeEventSql('tee')}`,
    [createdAtGte],
  );
  return rows as Record<string, unknown>[];
}

/**
 * 直接查库，避免 listAllRecords 把 created_at 转成 ISO/Z 后影响墙上时钟比较。
 * 禁止 JOIN/EXISTS tasks：项目青蛙的 task_id 存的是 projects.id，内连接会被滤掉。
 */
/**
 * B5 下推：每个 (subject, assigned_ymd) 只取最新一条，减少进 Node 的行数。
 * 分组键与 aggregateFrogEvents 一致：有 task_id 用 task_id，否则用事件 id。
 * 禁止 JOIN tasks（项目青蛙 task_id 可能是 projects.id）。
 */
async function loadFrogCompletionEvents(
  startYmd: string,
  endYmd: string,
): Promise<Record<string, unknown>[]> {
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT id, task_id, assigned_ymd, action, created_at, task_title
     FROM (
       SELECT
         id,
         task_id,
         assigned_ymd,
         action,
         created_at,
         task_title,
         ROW_NUMBER() OVER (
           PARTITION BY
             COALESCE(NULLIF(TRIM(task_id), ''), id),
             LEFT(TRIM(assigned_ymd), 10)
           ORDER BY created_at DESC, id DESC
         ) AS rn
       FROM frog_completion_events
       WHERE LEFT(TRIM(assigned_ymd), 10) BETWEEN ? AND ?
     ) ranked
     WHERE rn = 1`,
    [startYmd, endYmd],
  );
  return rows as Record<string, unknown>[];
}

/** 标题：tasks.title → projects.name → 事件表 task_title 快照（主体已删仍可用快照） */
async function resolveFrogTitles(
  latestByKey: Map<string, FrogLatest>,
): Promise<{ titleById: Map<string, string>; projectIds: Set<string> }> {
  const ids = new Set<string>();
  for (const latest of latestByKey.values()) {
    if (latest.action !== 'completed') continue;
    if (latest.task_id) ids.add(latest.task_id);
  }
  const titleById = new Map<string, string>();
  const projectIds = new Set<string>();
  if (ids.size === 0) return { titleById, projectIds };

  const idList = [...ids];
  const placeholders = idList.map(() => '?').join(', ');

  const [taskRows] = await db.query<RowDataPacket[]>(
    `SELECT id, title FROM tasks WHERE id IN (${placeholders})`,
    idList,
  );
  for (const row of taskRows) {
    const id = String(row.id ?? '').trim();
    const title = String(row.title ?? '').trim();
    if (id && title) titleById.set(id, title);
  }

  // 项目青蛙 / 误写入项目 id：始终查 projects（含仍存活的行），并记下 subject
  const [projectRows] = await db.query<RowDataPacket[]>(
    `SELECT id, name FROM projects WHERE id IN (${placeholders})`,
    idList,
  );
  for (const row of projectRows) {
    const id = String(row.id ?? '').trim();
    const name = String(row.name ?? '').trim();
    if (!id) continue;
    projectIds.add(id);
    if (name && !titleById.has(id)) titleById.set(id, name);
  }

  return { titleById, projectIds };
}

function inferFrogSubject(
  taskId: string,
  projectIds: Set<string>,
): CompletionHeatmapFrogSubject | undefined {
  if (projectIds.has(taskId) || taskId.startsWith('p_')) return 'project';
  if (taskId.startsWith('tsk_') || taskId.startsWith('t_')) return 'task';
  return undefined;
}

function aggregateTodoEvents(
  events: Record<string, unknown>[],
  boundary: TasksDayBoundary,
  startYmd: string,
  endYmd: string,
  repeatingTaskIds: Set<string>,
): {
  countsByDay: Record<string, number>;
  netEventsByDay: Map<string, TodoEventRow[]>;
} {
  const scoped: TodoEventRow[] = [];

  for (const event of events) {
    const action = normalizeAction(event.action);
    if (action !== 'completed' && action !== 'reopened') continue;

    const taskId = String(event.task_id ?? '').trim();
    if (!taskId) continue;

    const logicalYmd = getLogicalYmdFromCreatedAt(event.created_at, boundary);
    if (!logicalYmd) continue;

    scoped.push({
      id: String(event.id ?? ''),
      task_id: taskId,
      task_title: String(event.task_title ?? ''),
      action,
      created_at: String(event.created_at ?? ''),
      logicalYmd,
    });
  }

  const net = filterNetCompletedEvents(scoped, repeatingTaskIds);
  const countsByDay: Record<string, number> = {};
  const netEventsByDay = new Map<string, TodoEventRow[]>();

  for (const latest of net) {
    if (latest.logicalYmd < startYmd || latest.logicalYmd > endYmd) continue;
    countsByDay[latest.logicalYmd] = (countsByDay[latest.logicalYmd] ?? 0) + 1;
    const bucket = netEventsByDay.get(latest.logicalYmd) ?? [];
    bucket.push(latest);
    netEventsByDay.set(latest.logicalYmd, bucket);
  }

  for (const [ymd, dayEvents] of netEventsByDay) {
    dayEvents.sort((a, b) => compareTaskAuditDatetime(a.created_at, b.created_at));
    netEventsByDay.set(ymd, dayEvents);
  }

  return { countsByDay, netEventsByDay };
}

function excludeFrogTodos(
  events: TodoEventRow[],
  frogTaskIds: Set<string> | undefined,
): TodoEventRow[] {
  return excludeTodosAlreadyCountedAsFrogs(events, frogTaskIds ?? new Set());
}

function buildTodoDayDetail(
  events: TodoEventRow[],
): Array<{ id: string; task_id: string; task_title: string; title: string }> {
  return events.map((event) => ({
    id: event.id,
    task_id: event.task_id,
    task_title: event.task_title,
    title: event.task_title,
  }));
}

function buildFrogDayDetail(
  latestByKey: Map<string, FrogLatest>,
  ymd: string,
  titleById: Map<string, string>,
  projectIds: Set<string>,
): Array<{
  task_id: string;
  task_title: string;
  subject?: CompletionHeatmapFrogSubject;
}> {
  const frogs: Array<{
    task_id: string;
    task_title: string;
    subject?: CompletionHeatmapFrogSubject;
  }> = [];
  for (const [key, latest] of latestByKey) {
    if (latest.action !== 'completed') continue;
    const [taskId, assignedYmd] = key.split('\0');
    if (assignedYmd !== ymd || !taskId) continue;
    const subject = inferFrogSubject(taskId, projectIds);
    frogs.push({
      task_id: taskId,
      task_title: titleById.get(taskId) || latest.task_title || taskId,
      ...(subject ? { subject } : {}),
    });
  }
  frogs.sort((a, b) => a.task_id.localeCompare(b.task_id));
  return frogs;
}

export interface CompletionHeatmapParams extends TasksBootstrapParams {
  day?: string;
  includeDayDetail?: boolean;
}

/** 旧路径：拉事件再内存聚合（HEATMAP_SQL_AGG=false 或 includeDayDetail） */
export async function loadCompletionHeatmapUncachedLegacy(
  params: CompletionHeatmapParams,
): Promise<CompletionHeatmapResult> {
  const context = resolveTasksBootstrapContext(params);
  const boundary = context.dayBoundary;

  const range = resolveHeatmapRange({
    heatmapStart: params.heatmapStart,
    heatmapEnd: params.heatmapEnd,
    dayBoundary: boundary,
  });

  const [frogEvents, todoEvents, repeatingTaskIds] = await Promise.all([
    loadFrogCompletionEvents(range.startYmd, range.endYmd),
    loadScopedTodoEvents(range.startYmd, boundary),
    loadRepeatingStandaloneTaskIds(),
  ]);

  const {
    countsByDay: frogCounts,
    latestByKey,
    taskIdsByDay: frogTaskIdsByDay,
  } = aggregateFrogEvents(frogEvents, range.startYmd, range.endYmd);

  const { netEventsByDay } = aggregateTodoEvents(
    todoEvents,
    boundary,
    range.startYmd,
    range.endYmd,
    repeatingTaskIds,
  );

  const countsByDay: Record<string, DayCount> = {};
  let cursor = range.startYmd;
  while (cursor <= range.endYmd) {
    const frogs = frogCounts[cursor] ?? 0;
    const todosNet = excludeFrogTodos(netEventsByDay.get(cursor) ?? [], frogTaskIdsByDay.get(cursor));
    netEventsByDay.set(cursor, todosNet);
    const todos = todosNet.length;
    countsByDay[cursor] = { frogs, todos, total: frogs + todos };
    cursor = addDaysToLogicalYmd(cursor, 1);
  }

  const result: CompletionHeatmapResult = {
    meta: {
      logicalToday: context.logicalToday,
      heatmapStart: range.startYmd,
      heatmapEnd: range.endYmd,
      completionHeatmapWeeks: COMPLETION_HEATMAP_WEEKS,
      serverTime: new Date().toISOString(),
      todoNetCompleted: true,
    },
    countsByDay,
  };

  const detailDay = params.day?.trim();
  if (params.includeDayDetail === true && detailDay && isValidYmd(detailDay)) {
    const { titleById, projectIds } = await resolveFrogTitles(latestByKey);
    result.dayDetail = {
      ymd: detailDay,
      frogs: buildFrogDayDetail(latestByKey, detailDay, titleById, projectIds),
      todos: buildTodoDayDetail(netEventsByDay.get(detailDay) ?? []),
    };
  }

  return result;
}

/**
 * SQL 聚合冷路径：counts 总览。
 * includeDayDetail 走 legacy（明细仍需事件行）。
 */
export async function loadCompletionHeatmapUncachedSql(
  params: CompletionHeatmapParams,
): Promise<CompletionHeatmapResult> {
  if (params.includeDayDetail === true) {
    return loadCompletionHeatmapUncachedLegacy(params);
  }

  const context = resolveTasksBootstrapContext(params);
  const boundary = context.dayBoundary;
  const range = resolveHeatmapRange({
    heatmapStart: params.heatmapStart,
    heatmapEnd: params.heatmapEnd,
    dayBoundary: boundary,
  });

  const repeatingTaskIds = await loadRepeatingStandaloneTaskIdsForHeatmap();
  const frogAgg = await loadFrogDayAggregatesSql(range.startYmd, range.endYmd);
  const todoAgg = await loadTodoNetDayAggregatesSql(
    range.startYmd,
    range.endYmd,
    boundary,
    repeatingTaskIds,
    frogAgg.taskIdsByDay,
  );

  const countsByDay = mergeHeatmapDayCounts(
    range.startYmd,
    range.endYmd,
    frogAgg.countsByDay,
    todoAgg.countsByDay,
    addDaysToLogicalYmd,
  );

  return {
    meta: {
      logicalToday: context.logicalToday,
      heatmapStart: range.startYmd,
      heatmapEnd: range.endYmd,
      completionHeatmapWeeks: COMPLETION_HEATMAP_WEEKS,
      serverTime: new Date().toISOString(),
      todoNetCompleted: true,
    },
    countsByDay,
  };
}

async function loadCompletionHeatmapUncached(
  params: CompletionHeatmapParams,
): Promise<CompletionHeatmapResult> {
  if (tasksPageConfig.heatmapSqlAgg) {
    return loadCompletionHeatmapUncachedSql(params);
  }
  return loadCompletionHeatmapUncachedLegacy(params);
}

export async function getCompletionHeatmap(
  params: CompletionHeatmapParams,
): Promise<CompletionHeatmapResult> {
  const context = resolveTasksBootstrapContext(params);
  const range = resolveHeatmapRange({
    heatmapStart: params.heatmapStart,
    heatmapEnd: params.heatmapEnd,
    dayBoundary: context.dayBoundary,
  });
  const detailDay = params.day?.trim();
  const key = heatmapCacheKey({
    start: range.startYmd,
    end: range.endYmd,
    hour: context.dayBoundary.hour,
    minute: context.dayBoundary.minute,
    day: detailDay,
    includeDayDetail: params.includeDayDetail === true,
  });
  const { value } = await cachedGetOrSet(
    key,
    () => loadCompletionHeatmapUncached(params),
    heatmapCacheOpts(),
  );
  return value;
}
