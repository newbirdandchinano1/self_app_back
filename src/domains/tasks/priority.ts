/**
 * 任务 / 项目优先级：艾森豪威尔钳制、任务继承项目、项目级联子任务。
 * 通用 CRUD 只得调本文件 public API，禁止在 crud.ts 内联级联 SQL。
 */
import type { ResultSetHeader, RowDataPacket } from 'mysql2';
import type { PoolConnection } from 'mysql2/promise';
import { db } from '../../db/index.js';

type SqlExecutor = {
  query: PoolConnection['query'];
};

/** 艾森豪威尔优先级：0 未设，1–4 四象限；非法值钳制到 0 */
export function clampEisenhowerPriority(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return 0;
  const i = Math.trunc(n);
  if (i < 0 || i > 4) return 0;
  return i;
}

/** 写 tasks 时：若挂了 project_id，用项目 priority 覆盖任务 priority */
export async function inheritTaskPriorityFromProject(
  payload: Record<string, unknown>,
  existingProjectId?: string | null,
  executor: SqlExecutor = db,
): Promise<void> {
  let projectId: string | null = null;
  if ('project_id' in payload) {
    projectId =
      payload.project_id == null || payload.project_id === ''
        ? null
        : String(payload.project_id);
  } else if (existingProjectId) {
    projectId = existingProjectId;
  }
  if (!projectId) return;
  const [rows] = await executor.query<RowDataPacket[]>(
    `SELECT priority FROM projects WHERE id = ? LIMIT 1`,
    [projectId],
  );
  if (rows[0] && rows[0].priority != null) {
    payload.priority = clampEisenhowerPriority(rows[0].priority);
  }
}

/**
 * 写 projects.priority 后：级联更新同项目下全部 tasks.priority。
 * @returns 被更新的 task id 列表（供 ChangeLog）
 */
export async function cascadeProjectPriorityToTasks(
  projectId: string,
  priority: number,
  executor: SqlExecutor = db,
): Promise<string[]> {
  const clamped = clampEisenhowerPriority(priority);
  const [taskRows] = await executor.query<RowDataPacket[]>(
    `SELECT id FROM tasks WHERE project_id = ?`,
    [projectId],
  );
  await executor.query<ResultSetHeader>(`UPDATE tasks SET priority = ? WHERE project_id = ?`, [
    clamped,
    projectId,
  ]);
  return taskRows.map((r) => String(r.id));
}
