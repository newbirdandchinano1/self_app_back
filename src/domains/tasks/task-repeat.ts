/**
 * 任务重复日程 / 独立待办可见性与排序。
 * 阶段 6：从 bff/calendar/aggregation 上移，避免 domains→bff。
 */
import { addDaysToYmd, dueDateYmd, ymdToLocalDate } from '../../utils/ymd.js';
import {
  formatScheduleDateToYMD,
  isLogicalDayInYmdRange,
  parseExtraObject,
  parseScheduleMetaFromExtra,
} from '../../utils/schedule-meta.js';
import { getLogicalYmdFromCreatedAt, type TasksDayBoundary } from '../../utils/logical-day.js';
import type { CalendarTaskRow } from './calendar-row.js';
import {
  isTaskActiveStatus,
  isTaskShelvedStatus,
  isTaskTerminalStatus,
} from './task-status.js';

type TaskRepeatOption = '不重复' | '每天' | '每周' | '每月' | '每年';
export type TaskRepeatSchedule = {
  repeatOption: TaskRepeatOption;
  weeklyDays: number[];
  monthlyDays: number[];
  yearlyDate: string;
};

const REPEAT_OPTIONS: TaskRepeatOption[] = ['不重复', '每天', '每周', '每月', '每年'];
const CN_WEEKDAY_TO_MON1: Record<string, number> = {
  周一: 1,
  周二: 2,
  周三: 3,
  周四: 4,
  周五: 5,
  周六: 6,
  周日: 7,
};

function normalizeWeeklyDays(raw: unknown): number[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((x) => (typeof x === 'number' ? Math.round(x) : parseInt(String(x), 10)))
    .filter((n) => n >= 1 && n <= 7);
}

function normalizeMonthlyDays(raw: unknown): number[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((x) => (typeof x === 'number' ? Math.round(x) : parseInt(String(x), 10)))
    .filter((n) => n >= 1 && n <= 31);
}

function parseWeeklyDaysFromRepeatText(repeat: string): number[] {
  const days: number[] = [];
  for (const [label, value] of Object.entries(CN_WEEKDAY_TO_MON1)) {
    if (repeat.includes(label)) days.push(value);
  }
  return days;
}

function parseMonthlyDaysFromRepeatText(repeat: string): number[] {
  const m = repeat.match(/每月\s*([\d、,，\s]+)/);
  if (!m) return [];
  return m[1]
    .split(/[、,，\s]+/)
    .map((s) => parseInt(s.replace(/日/g, ''), 10))
    .filter((n) => n >= 1 && n <= 31);
}

function resolveRepeatDayFields(
  repeatOption: TaskRepeatOption,
  schedule: Record<string, unknown>,
  repeatFromRoot: string,
) {
  const repeatSummary = typeof schedule.repeatSummary === 'string' ? schedule.repeatSummary.trim() : '';
  const textFallback = repeatSummary || repeatFromRoot;
  let weeklyDays = normalizeWeeklyDays(schedule.weeklyDays);
  let monthlyDays = normalizeMonthlyDays(schedule.monthlyDays);
  let yearlyDate = typeof schedule.yearlyDate === 'string' ? schedule.yearlyDate.trim() : '';
  if (repeatOption === '每周' && weeklyDays.length === 0 && textFallback) {
    weeklyDays = parseWeeklyDaysFromRepeatText(textFallback);
  }
  if (repeatOption === '每月' && monthlyDays.length === 0 && textFallback) {
    monthlyDays = parseMonthlyDaysFromRepeatText(textFallback);
  }
  if (repeatOption === '每年' && !yearlyDate && textFallback) {
    const m = textFallback.match(/(\d{1,2})月(\d{1,2})日/);
    if (m) {
      yearlyDate = `2000-${String(Number(m[1])).padStart(2, '0')}-${String(Number(m[2])).padStart(2, '0')}`;
    }
  }
  return { weeklyDays, monthlyDays, yearlyDate };
}

export function parseTaskRepeatSchedule(extraData: string | null): TaskRepeatSchedule | null {
  const root = parseExtraObject(extraData);
  const repeatFromRoot = typeof root.repeat === 'string' ? root.repeat.trim() : '';
  const schedule = root.schedule;
  if (schedule && typeof schedule === 'object' && !Array.isArray(schedule)) {
    const s = schedule as Record<string, unknown>;
    const opt = s.repeatOption;
    if (typeof opt === 'string' && REPEAT_OPTIONS.includes(opt as TaskRepeatOption) && opt !== '不重复') {
      return { repeatOption: opt as TaskRepeatOption, ...resolveRepeatDayFields(opt as TaskRepeatOption, s, repeatFromRoot) };
    }
  }
  const repeat = repeatFromRoot;
  if (!repeat || repeat === '不重复') return null;
  if (repeat === '每天' || repeat.startsWith('每天')) {
    return { repeatOption: '每天', weeklyDays: [], monthlyDays: [], yearlyDate: '' };
  }
  if (repeat.startsWith('每周')) {
    return { repeatOption: '每周', weeklyDays: parseWeeklyDaysFromRepeatText(repeat), monthlyDays: [], yearlyDate: '' };
  }
  if (repeat.startsWith('每月')) {
    return { repeatOption: '每月', weeklyDays: [], monthlyDays: parseMonthlyDaysFromRepeatText(repeat), yearlyDate: '' };
  }
  if (repeat.startsWith('每年')) {
    const m = repeat.match(/(\d{1,2})月(\d{1,2})日/);
    if (m) {
      const mo = String(Number(m[1])).padStart(2, '0');
      const day = String(Number(m[2])).padStart(2, '0');
      return { repeatOption: '每年', weeklyDays: [], monthlyDays: [], yearlyDate: `2000-${mo}-${day}` };
    }
    return { repeatOption: '每年', weeklyDays: [], monthlyDays: [], yearlyDate: '' };
  }
  return null;
}

export function taskHasRepeatingSchedule(extraData: string | null): boolean {
  return parseTaskRepeatSchedule(extraData) != null;
}

function getWeekdayMonAs1(ymd: string): number {
  const d = ymdToLocalDate(ymd);
  if (!d) return 1;
  return ((d.getDay() + 6) % 7) + 1;
}

function getDayOfMonth(ymd: string): number {
  const d = ymdToLocalDate(ymd);
  return d ? d.getDate() : 1;
}

export function isTaskRepeatDueOnLogicalDay(logicalYmd: string, schedule: TaskRepeatSchedule): boolean {
  switch (schedule.repeatOption) {
    case '每天':
      return true;
    case '每周':
      return schedule.weeklyDays.length > 0 && schedule.weeklyDays.includes(getWeekdayMonAs1(logicalYmd));
    case '每月':
      return schedule.monthlyDays.length > 0 && schedule.monthlyDays.includes(getDayOfMonth(logicalYmd));
    case '每年': {
      const anchor = schedule.yearlyDate;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(anchor)) return false;
      return logicalYmd.slice(5) === anchor.slice(5);
    }
    default:
      return false;
  }
}

function isTaskDueOverdue(dueYmd: string, isDone: boolean, todayYmd: string): boolean {
  if (isDone || !dueYmd.trim()) return false;
  const due = ymdToLocalDate(dueYmd);
  const today = ymdToLocalDate(todayYmd);
  if (!due || !today) return false;
  return due.getTime() < today.getTime();
}

function isTaskRowOverdue(task: CalendarTaskRow, logicalTodayYmd: string): boolean {
  const isDone = task.status === 'done' || task.status === 'cancelled';
  return isTaskDueOverdue(dueDateYmd(task.due_date), isDone, logicalTodayYmd);
}

function isStandaloneTodoOpen(task: CalendarTaskRow): boolean {
  return isTaskActiveStatus(task.status);
}

function isStandaloneTodoScheduleExpired(task: CalendarTaskRow, logicalTodayYmd: string): boolean {
  if (!isStandaloneTodoOpen(task)) return false;
  const schedule = parseScheduleMetaFromExtra(task.extra_data);
  if (!schedule) return false;
  if (schedule.mode === 'time' && schedule.range?.start && schedule.range?.end) {
    const start = formatScheduleDateToYMD(schedule.range.start);
    const end = formatScheduleDateToYMD(schedule.range.end);
    return !isLogicalDayInYmdRange(logicalTodayYmd, start, end);
  }
  if (schedule.date) {
    return logicalTodayYmd > formatScheduleDateToYMD(schedule.date);
  }
  return false;
}

function hasMissedRepeatOccurrenceBeforeToday(
  task: CalendarTaskRow,
  logicalTodayYmd: string,
  repeatSchedule: TaskRepeatSchedule,
): boolean {
  const createdYmd = task.created_at?.trim().slice(0, 10) ?? '';
  let cursor = addDaysToYmd(logicalTodayYmd, -1);
  for (let i = 0; i < 400; i += 1) {
    if (createdYmd && /^\d{4}-\d{2}-\d{2}$/.test(createdYmd) && cursor < createdYmd) break;
    if (isTaskRepeatDueOnLogicalDay(cursor, repeatSchedule)) return true;
    cursor = addDaysToYmd(cursor, -1);
  }
  return false;
}

function standaloneTodoPassesDayBoundaryFilter(
  task: CalendarTaskRow,
  boundary: TasksDayBoundary,
  logicalTodayYmd: string,
): boolean {
  if (task.status !== 'done' && task.status !== 'cancelled') return true;
  // 只用 completed_at：updated_at 会被同步/任意编辑刷新，会把「昨日已完成」误当成今日。
  // 无法证明完成落在今日日界内则隐藏。
  const raw = task.completed_at?.trim();
  if (!raw) return false;
  const doneLogicalYmd = getLogicalYmdFromCreatedAt(raw, boundary);
  if (!doneLogicalYmd) return false;
  return doneLogicalYmd >= logicalTodayYmd;
}

/**
 * 任务 Tab 独立待办列表：含搁置、未到执行日的重复待办、今日日界内已完成/取消。
 * 已完成且超出日界的不再出现。
 */
export function isStandaloneTodoInTasksPageList(
  task: CalendarTaskRow,
  logicalViewYmd: string,
  boundary: TasksDayBoundary,
): boolean {
  if (task.project_id || task.parent_task_id) return false;
  return standaloneTodoPassesDayBoundaryFilter(task, boundary, logicalViewYmd);
}

function standaloneTodoPassesRepeatDayFilter(task: CalendarTaskRow, logicalTodayYmd: string): boolean {
  if (isTaskShelvedStatus(task.status)) return true;
  const schedule = parseTaskRepeatSchedule(task.extra_data);
  if (!schedule) return true;
  if (isTaskRepeatDueOnLogicalDay(logicalTodayYmd, schedule)) return true;
  if (!isStandaloneTodoOpen(task)) return false;
  if (isTaskRowOverdue(task, logicalTodayYmd)) return true;
  if (isStandaloneTodoScheduleExpired(task, logicalTodayYmd)) return true;
  return hasMissedRepeatOccurrenceBeforeToday(task, logicalTodayYmd, schedule);
}

function standaloneTodoPassesScheduleWindowFilter(task: CalendarTaskRow, logicalTodayYmd: string): boolean {
  if (isTaskShelvedStatus(task.status)) return true;
  if (parseTaskRepeatSchedule(task.extra_data)) return true;
  const schedule = parseScheduleMetaFromExtra(task.extra_data);
  if (schedule?.mode === 'time' && schedule.range?.start && schedule.range?.end) {
    const start = formatScheduleDateToYMD(schedule.range.start);
    const end = formatScheduleDateToYMD(schedule.range.end);
    if (isLogicalDayInYmdRange(logicalTodayYmd, start, end)) return true;
    return isStandaloneTodoOpen(task) && isStandaloneTodoScheduleExpired(task, logicalTodayYmd);
  }
  if (schedule?.date) {
    const schedYmd = formatScheduleDateToYMD(schedule.date);
    if (logicalTodayYmd === schedYmd) return true;
    return isStandaloneTodoOpen(task) && logicalTodayYmd > schedYmd;
  }
  return true;
}

export function isStandaloneTodoVisibleOnDay(
  task: CalendarTaskRow,
  logicalViewYmd: string,
  boundary: TasksDayBoundary,
): boolean {
  if (task.project_id || task.parent_task_id) return false;
  return (
    standaloneTodoPassesDayBoundaryFilter(task, boundary, logicalViewYmd) &&
    standaloneTodoPassesRepeatDayFilter(task, logicalViewYmd) &&
    standaloneTodoPassesScheduleWindowFilter(task, logicalViewYmd)
  );
}

/**
 * 独立待办列表排序（与客户端 sortStandaloneTodosLocally 对齐）：
 * 1. 活跃（组内过期置顶）
 * 2. 未到执行日的重复待办（waiting）
 * 3. 搁置
 * 4. 已完成 / 取消
 * 5. 明天预览 → 今日已完成之下
 * 6. 标签权重分降序（缺省 0；无 map 时一律 0）
 * 7. priority 降序
 * 8. 有有效截止在前且越早越前；无截止靠后
 * 9. reward_points 降序
 * 10. updated_at 降序 → id 升序
 */
export function sortStandaloneTodos<
  T extends {
    id?: string;
    status?: string;
    priority?: number;
    due_date?: string | null;
    extra_data?: string | null;
    updated_at?: string;
    created_at?: string;
  },
>(
  rows: T[],
  logicalTodayYmd?: string,
  tagWeightByTaskId?: Map<string, number>,
): T[] {
  const isDoneRow = (t: T) => t.status === 'done' || t.status === 'cancelled';

  const safeTime = (value: string | null | undefined) => {
    if (!value) return 0;
    const ms = Date.parse(value);
    return Number.isNaN(ms) ? 0 : ms;
  };

  const getTagWeight = (taskId: string): number => {
    const w = tagWeightByTaskId?.get(taskId);
    return typeof w === 'number' && Number.isFinite(w) ? w : 0;
  };

  const getDueMs = (t: T): number | null => {
    const dueRaw = typeof t.due_date === 'string' ? t.due_date.trim() : '';
    if (dueRaw) {
      const ymd = dueDateYmd(dueRaw);
      if (ymd) {
        const d = ymdToLocalDate(ymd);
        if (d) return d.getTime();
      }
      const ms = Date.parse(dueRaw);
      if (!Number.isNaN(ms)) return ms;
    }
    const schedule = parseScheduleMetaFromExtra(t.extra_data ?? null);
    if (schedule?.mode === 'time' && schedule.range?.end) {
      const endRaw = schedule.range.end.trim();
      const endYmd = formatScheduleDateToYMD(endRaw);
      const d = ymdToLocalDate(endYmd);
      if (d) return d.getTime();
      const ms = Date.parse(endRaw);
      if (!Number.isNaN(ms)) return ms;
    }
    if (schedule?.date) {
      const dateRaw = schedule.date.trim();
      const d = ymdToLocalDate(formatScheduleDateToYMD(dateRaw));
      if (d) return d.getTime();
      const ms = Date.parse(dateRaw);
      if (!Number.isNaN(ms)) return ms;
    }
    return null;
  };

  const rewardPoints = (t: T): number => {
    const raw = parseExtraObject(t.extra_data ?? null).reward_points;
    if (typeof raw === 'number' && Number.isFinite(raw)) {
      return Math.min(99999, Math.max(-99999, Math.round(raw * 100) / 100));
    }
    if (typeof raw === 'string' && raw.trim() !== '') {
      const n = Number(raw);
      if (Number.isFinite(n)) return Math.min(99999, Math.max(-99999, Math.round(n * 100) / 100));
    }
    return 0;
  };

  const toCalendarLike = (t: T): CalendarTaskRow => ({
    id: String(t.id ?? ''),
    project_id: null,
    parent_task_id: null,
    title: '',
    status: String(t.status ?? ''),
    priority: Number(t.priority ?? 0),
    due_date: t.due_date ?? null,
    completed_at: null,
    created_at: String(t.created_at ?? ''),
    updated_at: String(t.updated_at ?? ''),
    extra_data: t.extra_data ?? null,
    frog_assigned_on: null,
  });

  const isOverdueForList = (task: CalendarTaskRow, today: string): boolean => {
    if (isTaskShelvedStatus(task.status) || isTaskTerminalStatus(task.status)) return false;
    if (isTaskRowOverdue(task, today)) return true;
    if (isStandaloneTodoScheduleExpired(task, today)) return true;
    const repeat = parseTaskRepeatSchedule(task.extra_data);
    if (repeat && !isTaskRepeatDueOnLogicalDay(today, repeat)) {
      return hasMissedRepeatOccurrenceBeforeToday(task, today, repeat);
    }
    return false;
  };

  const isTomorrowPreview = (row: CalendarTaskRow, today: string): boolean => {
    if (!isStandaloneTodoOpen(row) || isTaskShelvedStatus(row.status)) return false;
    if (parseTaskRepeatSchedule(row.extra_data)) return false;
    if (isOverdueForList(row, today)) return false;
    const tomorrowYmd = addDaysToYmd(today, 1);
    const schedule = parseScheduleMetaFromExtra(row.extra_data);
    if (schedule?.mode === 'time' && schedule.range?.start && schedule.range?.end) {
      const start = formatScheduleDateToYMD(schedule.range.start);
      const end = formatScheduleDateToYMD(schedule.range.end);
      if (start && end && (start === end || end === addDaysToYmd(start, 1))) {
        return start === tomorrowYmd;
      }
      return start === tomorrowYmd;
    }
    if (schedule?.date) {
      return formatScheduleDateToYMD(schedule.date) === tomorrowYmd;
    }
    const due = dueDateYmd(row.due_date);
    return due === tomorrowYmd;
  };

  const isRepeatWaiting = (t: T): boolean => {
    if (!logicalTodayYmd) return false;
    const row = toCalendarLike(t);
    if (!isStandaloneTodoOpen(row) || isTaskShelvedStatus(row.status)) return false;
    if (isTomorrowPreview(row, logicalTodayYmd)) return false;
    const schedule = parseTaskRepeatSchedule(row.extra_data);
    if (!schedule) return false;
    if (isTaskRepeatDueOnLogicalDay(logicalTodayYmd, schedule)) return false;
    if (isOverdueForList(row, logicalTodayYmd)) return false;
    return true;
  };

  /** 越小越靠前：活跃 → waiting → 搁置 → 已完成 → 明天预览 */
  const structureRank = (t: T): number => {
    if (logicalTodayYmd && isTomorrowPreview(toCalendarLike(t), logicalTodayYmd)) return 4;
    if (isDoneRow(t)) return 3;
    if (t.status === 'shelved') return 2;
    if (isRepeatWaiting(t)) return 1;
    return 0;
  };

  const isOverdue = (t: T): boolean => {
    if (!logicalTodayYmd) return false;
    const row = toCalendarLike(t);
    if (isTaskShelvedStatus(row.status) || !isStandaloneTodoOpen(row)) return false;
    return isOverdueForList(row, logicalTodayYmd);
  };

  return rows.slice().sort((a, b) => {
    const rankA = structureRank(a);
    const rankB = structureRank(b);
    if (rankA !== rankB) return rankA - rankB;

    const oa = isOverdue(a);
    const ob = isOverdue(b);
    if (oa !== ob) return oa ? -1 : 1;

    const tagA = getTagWeight(String(a.id ?? ''));
    const tagB = getTagWeight(String(b.id ?? ''));
    if (tagA !== tagB) return tagB - tagA;

    const priorityA = Number(a.priority ?? 0);
    const priorityB = Number(b.priority ?? 0);
    if (priorityA !== priorityB) return priorityB - priorityA;

    const dueA = getDueMs(a);
    const dueB = getDueMs(b);
    const hasDueA = dueA != null;
    const hasDueB = dueB != null;
    if (hasDueA !== hasDueB) return hasDueA ? -1 : 1;
    if (hasDueA && hasDueB && dueA !== dueB) return dueA - dueB;

    const rewardA = rewardPoints(a);
    const rewardB = rewardPoints(b);
    if (rewardA !== rewardB) return rewardB - rewardA;

    const byUpdated = safeTime(b.updated_at) - safeTime(a.updated_at);
    if (byUpdated !== 0) return byUpdated;

    return String(a.id ?? '').localeCompare(String(b.id ?? ''));
  });
}
