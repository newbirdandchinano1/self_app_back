/**
 * 青蛙指派日聚合（阶段 2.D）。
 * collectFrogAssignedDates 口径在 domains/tasks/frog；本文件保留日历行适配。
 */
import type { CalendarTaskRow, FrogCalendarDayStatus } from '../types.js';
import { isTaskTerminalStatus, parseTaskMeta } from './shared.js';
import {
  collectFrogAssignedDates,
  isFrogAssignedOn,
} from '../../../domains/tasks/frog/assigned-dates.js';

export { collectFrogAssignedDates, isFrogAssignedOn };

export function getFrogAssignedDates(task: CalendarTaskRow): string[] {
  return collectFrogAssignedDates(task.extra_data, task.frog_assigned_on);
}

export function getFrogSessionCompletedOn(extraData: string | null): string {
  const raw = parseTaskMeta(extraData).frogSessionCompletedOn;
  return typeof raw === 'string' ? raw.trim() : '';
}

export function resolveFrogCalendarDayStatus(params: {
  taskStatus: string;
  viewYmd: string;
  logicalTodayYmd: string;
  hasCompletionEvent: boolean;
  frogSessionCompletedOn: string;
}): FrogCalendarDayStatus {
  if (isTaskTerminalStatus(params.taskStatus)) return 'completed';
  if (params.hasCompletionEvent) return 'partial';
  if (
    params.viewYmd === params.logicalTodayYmd &&
    params.frogSessionCompletedOn === params.viewYmd
  ) {
    return 'partial';
  }
  if (params.viewYmd < params.logicalTodayYmd) return 'incomplete';
  return 'pending';
}
