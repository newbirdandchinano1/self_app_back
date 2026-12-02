/**
 * Phase 2：habits-grid SQL 窗口查询。
 * 禁止对 habit_check_ins 无日期窗全表拉取；habits/contexts 只取网格列。
 * 组装逻辑仍在 tasks-bootstrap，避免与 resolveTasksBootstrapContext 循环依赖。
 */
import type { RowDataPacket } from 'mysql2';
import { db } from '../../db/index.js';

export async function loadHabitsForGridSql(): Promise<Record<string, unknown>[]> {
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT id, name, icon, note, extra_data, context, created_at
     FROM habits`,
  );
  return rows as Record<string, unknown>[];
}

export async function loadHabitContextsForGridSql(): Promise<Record<string, unknown>[]> {
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT id, name, sort_order FROM habit_contexts`,
  );
  return rows as Record<string, unknown>[];
}

/** SQL 层日期窗；与 list-query habit_check_ins 谓词对齐 */
export async function loadHabitCheckInsForGridSql(
  startYmd: string,
  endYmd: string,
): Promise<Record<string, unknown>[]> {
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT habit_id, record_date, count
     FROM habit_check_ins
     WHERE record_date >= ? AND record_date <= ?`,
    [startYmd, endYmd],
  );
  return rows as Record<string, unknown>[];
}
