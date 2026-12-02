/**
 * Phase 2：completion-heatmap 冷路径 SQL 聚合。
 * 青蛙按天 COUNT；待办净完成在 SQL 窗口取最新后再按日聚合。
 * 逻辑日口径：naive `YYYY-MM-DD HH:MM:SS` 墙钟与 JS parseTaskAuditWallClockParts 对齐。
 */
import type { RowDataPacket } from 'mysql2';
import { db } from '../../db/index.js';
import { taskHasRepeatingSchedule } from '../calendar/aggregation/index.js';
import type { TasksDayBoundary } from '../calendar/types.js';
import { resolveHeatmapEventCreatedAtBounds } from '../calendar/heatmap-range.js';

/** 与 tasks-overview.overviewScopeTaskSql 对齐（避免循环依赖） */
function overviewScopeTaskSql(alias = ''): string {
  const p = alias ? `${alias}.project_id` : 'project_id';
  const pt = alias ? `${alias}.parent_task_id` : 'parent_task_id';
  return `(${p} IS NULL OR TRIM(${p}) = '') AND (${pt} IS NULL OR TRIM(${pt}) = '')`;
}

function overviewScopeEventSql(teeAlias = 'tee'): string {
  const tScope = overviewScopeTaskSql('t');
  return `(
    EXISTS (
      SELECT 1 FROM tasks t
      WHERE t.id = ${teeAlias}.task_id
      AND ${tScope}
    )
    OR (
      ${teeAlias}.task_id IS NOT NULL AND TRIM(${teeAlias}.task_id) != ''
      AND NOT EXISTS (SELECT 1 FROM tasks t WHERE t.id = ${teeAlias}.task_id)
    )
  )`;
}

export type HeatmapDayAgg = {
  frogs: number;
  todos: number;
  frogTaskIds: string[];
};

/** 与 getLogicalYmdFromWallClock 对齐的 SQL 表达式（naive created_at） */
export function sqlLogicalYmdExpr(
  createdAtCol: string,
  boundary: TasksDayBoundary,
): string {
  const h = Math.min(23, Math.max(0, boundary.hour));
  const m = Math.min(59, Math.max(0, boundary.minute));
  const wall = `STR_TO_DATE(LEFT(TRIM(${createdAtCol}), 19), '%Y-%m-%d %H:%i:%s')`;
  return `CASE
    WHEN ${wall} IS NULL THEN NULL
    WHEN TIME(${wall}) < MAKETIME(${h}, ${m}, 0)
      THEN DATE_FORMAT(DATE_SUB(DATE(${wall}), INTERVAL 1 DAY), '%Y-%m-%d')
    ELSE DATE_FORMAT(DATE(${wall}), '%Y-%m-%d')
  END`;
}

/**
 * 青蛙：窗口取最新后按 assigned_ymd 聚合 completed。
 * 同时返回当日 task_id 列表供待办互斥。
 */
export async function loadFrogDayAggregatesSql(
  startYmd: string,
  endYmd: string,
): Promise<{
  countsByDay: Record<string, number>;
  taskIdsByDay: Map<string, Set<string>>;
}> {
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT
       LEFT(TRIM(assigned_ymd), 10) AS ymd,
       COALESCE(NULLIF(TRIM(task_id), ''), id) AS subject_id
     FROM (
       SELECT
         id,
         task_id,
         assigned_ymd,
         action,
         ROW_NUMBER() OVER (
           PARTITION BY
             COALESCE(NULLIF(TRIM(task_id), ''), id),
             LEFT(TRIM(assigned_ymd), 10)
           ORDER BY created_at DESC, id DESC
         ) AS rn
       FROM frog_completion_events
       WHERE LEFT(TRIM(assigned_ymd), 10) BETWEEN ? AND ?
     ) ranked
     WHERE rn = 1 AND action = 'completed'`,
    [startYmd, endYmd],
  );

  const countsByDay: Record<string, number> = {};
  const taskIdsByDay = new Map<string, Set<string>>();
  for (const row of rows) {
    const ymd = String(row.ymd ?? '').trim().slice(0, 10);
    const subjectId = String(row.subject_id ?? '').trim();
    if (!ymd || ymd < startYmd || ymd > endYmd) continue;
    countsByDay[ymd] = (countsByDay[ymd] ?? 0) + 1;
    if (!subjectId) continue;
    const bucket = taskIdsByDay.get(ymd) ?? new Set<string>();
    bucket.add(subjectId);
    taskIdsByDay.set(ymd, bucket);
  }
  return { countsByDay, taskIdsByDay };
}

/**
 * 待办净完成按日 COUNT（SQL 窗口）。
 * repeatingTaskIds 决定分区键：重复按 (task_id, logical_ymd)，非重复按 task_id。
 */
export async function loadTodoNetDayAggregatesSql(
  startYmd: string,
  endYmd: string,
  boundary: TasksDayBoundary,
  repeatingTaskIds: Set<string>,
  frogTaskIdsByDay: Map<string, Set<string>>,
): Promise<{
  countsByDay: Record<string, number>;
  /** includeDayDetail 用：净完成事件行 */
  netEventsByDay: Map<
    string,
    Array<{ id: string; task_id: string; task_title: string; action: string; created_at: string }>
  >;
}> {
  const { createdAtGte } = resolveHeatmapEventCreatedAtBounds(startYmd, startYmd, boundary);
  const logicalYmdSql = sqlLogicalYmdExpr('tee.created_at', boundary);

  // 重复任务集合：空则全走非重复分区；非空用 IN 列表
  const repeatingList = [...repeatingTaskIds].filter(Boolean);
  const repeatingPred =
    repeatingList.length === 0
      ? '0'
      : `tee.task_id IN (${repeatingList.map(() => '?').join(', ')})`;

  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT id, task_id, task_title, action, created_at, logical_ymd
     FROM (
       SELECT
         tee.id,
         tee.task_id,
         tee.task_title,
         tee.action,
         tee.created_at,
         (${logicalYmdSql}) AS logical_ymd,
         ROW_NUMBER() OVER (
           PARTITION BY
             CASE
               WHEN ${repeatingPred} THEN CONCAT(TRIM(tee.task_id), '::', (${logicalYmdSql}))
               ELSE TRIM(tee.task_id)
             END
           ORDER BY tee.created_at DESC, tee.id DESC
         ) AS rn
       FROM task_execution_events tee
       WHERE tee.action IN ('completed', 'reopened')
         AND tee.created_at >= ?
         AND tee.task_id IS NOT NULL AND TRIM(tee.task_id) != ''
         AND ${overviewScopeEventSql('tee')}
     ) ranked
     WHERE rn = 1
       AND action = 'completed'
       AND logical_ymd IS NOT NULL
       AND logical_ymd >= ?
       AND logical_ymd <= ?`,
    [...repeatingList, createdAtGte, startYmd, endYmd],
  );

  const countsByDay: Record<string, number> = {};
  const netEventsByDay = new Map<
    string,
    Array<{ id: string; task_id: string; task_title: string; action: string; created_at: string }>
  >();

  for (const row of rows) {
    const ymd = String(row.logical_ymd ?? '').trim().slice(0, 10);
    const taskId = String(row.task_id ?? '').trim();
    if (!ymd || !taskId) continue;
    const frogIds = frogTaskIdsByDay.get(ymd);
    if (frogIds?.has(taskId)) continue;

    countsByDay[ymd] = (countsByDay[ymd] ?? 0) + 1;
    const bucket = netEventsByDay.get(ymd) ?? [];
    bucket.push({
      id: String(row.id ?? ''),
      task_id: taskId,
      task_title: String(row.task_title ?? ''),
      action: String(row.action ?? ''),
      created_at: String(row.created_at ?? ''),
    });
    netEventsByDay.set(ymd, bucket);
  }

  return { countsByDay, netEventsByDay };
}

/** overview-scope 重复独立待办 id（与 loadRepeatingStandaloneTaskIds 同口径） */
export async function loadRepeatingStandaloneTaskIdsForHeatmap(): Promise<Set<string>> {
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

/** 纯函数：合并青蛙/待办按日计数（自测对比用） */
export function mergeHeatmapDayCounts(
  startYmd: string,
  endYmd: string,
  frogCounts: Record<string, number>,
  todoCounts: Record<string, number>,
  addDays: (ymd: string, delta: number) => string,
): Record<string, { frogs: number; todos: number; total: number }> {
  const out: Record<string, { frogs: number; todos: number; total: number }> = {};
  let cursor = startYmd;
  while (cursor <= endYmd) {
    const frogs = frogCounts[cursor] ?? 0;
    const todos = todoCounts[cursor] ?? 0;
    out[cursor] = { frogs, todos, total: frogs + todos };
    cursor = addDays(cursor, 1);
  }
  return out;
}
