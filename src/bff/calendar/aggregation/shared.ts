/**
 * 日历聚合共享小工具（阶段 2.D）。
 */
import { parseExtraObject, formatScheduleDateToYMD, isLogicalDayInYmdRange } from '../../../utils/schedule-meta.js';
import type {
  CalendarTaskRow,
  TasksCalendarDaySummary,
  TasksCalendarTaskItem,
} from '../types.js';

export type TaskMetaExtra = {
  frogAssignedOn?: string;
  frogAssignedDates?: unknown;
  frogSessionCompletedOn?: string;
};

export function parseTaskMeta(extraData: string | null): TaskMetaExtra {
  return parseExtraObject(extraData) as TaskMetaExtra;
}

export function normalizeYmd(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(trimmed) ? trimmed : null;
}

export function extraDataToString(extraData: unknown): string | null {
  if (extraData == null || extraData === '') return null;
  if (typeof extraData === 'string') return extraData;
  try {
    return JSON.stringify(extraData);
  } catch {
    return null;
  }
}

/** @deprecated 使用 utils/schedule-meta；保留 re-export 供 bootstrap 等旧导入 */
export { formatScheduleDateToYMD, isLogicalDayInYmdRange };

export function isTaskTerminalStatus(status: string): boolean {
  return status === 'done' || status === 'cancelled';
}

export function isTaskShelvedStatus(status: string): boolean {
  return status === 'shelved';
}

export function isTaskActiveStatus(status: string): boolean {
  return !isTaskTerminalStatus(status) && !isTaskShelvedStatus(status);
}

export function isMatrixTask(task: CalendarTaskRow): boolean {
  return !!(task.project_id || task.parent_task_id);
}

export function toTaskItem(task: CalendarTaskRow, kind: TasksCalendarTaskItem['kind']): TasksCalendarTaskItem {
  return {
    id: task.id,
    title: task.title,
    status: task.status,
    priority: task.priority,
    kind,
    projectId: task.project_id,
  };
}

export function emptyDay(ymd: string): TasksCalendarDaySummary {
  return {
    ymd,
    frogs: [],
    standaloneTodos: [],
    matrixTasks: [],
    dueTasks: [],
    habits: [],
    projectsDue: [],
  };
}
