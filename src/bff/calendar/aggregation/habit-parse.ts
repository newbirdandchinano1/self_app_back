/**
 * 习惯解析 / 目标 / 周期进度（阶段 2.D）。
 */
import { addDaysToYmd } from '../../../utils/ymd.js';
import { parseExtraObject } from '../../../utils/schedule-meta.js';
import {
  addDaysToLogicalYmd,
  formatLocalYmdFromDate,
  getLogicalYmdFromCreatedAt,
  logicalYmdToLocalDate,
  startOfWeekMonday,
} from '../../../utils/logical-day.js';
import type { HabitKind, TasksCalendarHabitItem, TasksDayBoundary } from '../types.js';

type BuildHabitExpectedGoalType = 'days' | 'times' | 'consecutive_days';
type BuildHabitExpectedGoal = { type: BuildHabitExpectedGoalType; value: number };
type TaskRepeatPeriod = '每日' | '每周' | '每月' | '每年';

const HABIT_CN_WEEKDAY_LABELS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] as const;

export function parseHabitKind(extraData: string | null): HabitKind {
  const kind = parseExtraObject(extraData).habitKind;
  if (kind === 'break') return 'break';
  if (kind === 'task') return 'task';
  return 'build';
}

/** habits.extra_data.reward_points：可负可小数，缺省 0，范围 -99999..99999 */
export function parseHabitRewardPoints(extraData: string | null): number {
  const raw = parseExtraObject(extraData).reward_points;
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return 0;
  return Math.min(99999, Math.max(-99999, Math.round(raw * 100) / 100));
}

function parseQuantifyRaw(extraData: string | null) {
  const q = parseExtraObject(extraData).quantify;
  if (!q || typeof q !== 'object' || Array.isArray(q)) return null;
  return q as { dailyGoal?: unknown; consecutiveTargetDays?: unknown; expectedGoal?: unknown };
}

export function parseHabitDailyGoal(extraData: string | null, kind?: HabitKind): number | null {
  const resolvedKind = kind ?? parseHabitKind(extraData);
  const g = parseQuantifyRaw(extraData)?.dailyGoal;
  if (g === null || g === undefined) return resolvedKind === 'break' ? 0 : null;
  let numeric: number | null = null;
  if (typeof g === 'number' && Number.isFinite(g)) numeric = g;
  else if (typeof g === 'string' && g.trim() !== '') {
    const n = Number(g);
    if (Number.isFinite(n)) numeric = n;
  }
  if (numeric == null) return resolvedKind === 'break' ? 0 : null;
  const rounded = Math.min(99, Math.max(0, Math.round(numeric)));
  if ((resolvedKind === 'build' || resolvedKind === 'task') && rounded <= 0) return null;
  return rounded;
}

export function isHabitDayGoalMet(params: {
  kind: HabitKind;
  todayCount: number;
  dailyGoal?: number | null;
}): boolean {
  const { kind, todayCount } = params;
  const count = Math.max(0, Math.floor(todayCount));
  const dailyGoal = params.dailyGoal ?? (kind === 'break' ? 0 : null);
  if (kind === 'break') {
    const threshold = dailyGoal ?? 0;
    if (threshold <= 0) return count === 0;
    return count < threshold;
  }
  if (dailyGoal != null) return count >= dailyGoal;
  return count > 0;
}

function parseBuildHabitExpectedGoal(extraData: string | null): BuildHabitExpectedGoal | null {
  const raw = parseQuantifyRaw(extraData)?.expectedGoal;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as { type?: unknown; value?: unknown };
  const type = obj.type;
  if (type !== 'days' && type !== 'times' && type !== 'consecutive_days') return null;
  if (typeof obj.value !== 'number' || !Number.isFinite(obj.value)) return null;
  const value = Math.round(obj.value);
  if (value < 1) return null;
  const max = type === 'times' ? 9999 : 999;
  return { type, value: Math.min(max, Math.max(1, value)) };
}

function countBuildAchievedDays(checkIns: Record<string, number>, dailyGoal: number | null): number {
  return Object.values(checkIns).filter((c) =>
    isHabitDayGoalMet({ kind: 'build', todayCount: c, dailyGoal }),
  ).length;
}

function computeTotalCheckInCount(checkIns: Record<string, number>): number {
  return Object.values(checkIns).reduce((sum, c) => sum + Math.max(0, Math.floor(c)), 0);
}

function computeConsecutiveGoalMetDays(params: {
  checkIns: Record<string, number>;
  endYmd: string;
  kind: HabitKind;
  dailyGoal?: number | null;
  maxLookback?: number;
  minYmd?: string | null;
}): number {
  const { checkIns, endYmd, kind, dailyGoal, maxLookback = 999, minYmd } = params;
  let streak = 0;
  let cursor = endYmd;
  for (let i = 0; i < maxLookback; i++) {
    if (minYmd && cursor < minYmd) break;
    const cnt = checkIns[cursor] ?? 0;
    if (!isHabitDayGoalMet({ kind, todayCount: cnt, dailyGoal })) break;
    streak++;
    cursor = addDaysToYmd(cursor, -1);
  }
  return streak;
}

function computeBuildExpectedGoalProgress(params: {
  expectedGoal: BuildHabitExpectedGoal;
  checkIns: Record<string, number>;
  dailyGoal?: number | null;
  endYmd?: string;
  kind?: HabitKind;
}): number {
  const { expectedGoal, checkIns } = params;
  const dailyGoal = params.dailyGoal ?? null;
  const kind = params.kind ?? 'build';
  if (expectedGoal.type === 'days') return countBuildAchievedDays(checkIns, dailyGoal);
  if (expectedGoal.type === 'consecutive_days') {
    let endYmd = params.endYmd?.trim() ?? '';
    if (!endYmd) endYmd = Object.keys(checkIns).sort().at(-1) ?? '';
    if (!endYmd) return 0;
    return computeConsecutiveGoalMetDays({ checkIns, endYmd, kind, dailyGoal });
  }
  return computeTotalCheckInCount(checkIns);
}

function parseBreakHabitCycle(extraData: string | null): { completedAt: string | null } {
  const raw = parseExtraObject(extraData).breakHabitCycle;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { completedAt: null };
  const completedAt = (raw as { completedAt?: unknown }).completedAt;
  if (typeof completedAt === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(completedAt.trim())) {
    return { completedAt: completedAt.trim() };
  }
  return { completedAt: null };
}

export function isBreakHabitSucceeded(extraData: string | null): boolean {
  return parseBreakHabitCycle(extraData).completedAt != null;
}

function parseBuildHabitCycle(extraData: string | null): { completedAt: string | null } {
  const raw = parseExtraObject(extraData).buildHabitCycle;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { completedAt: null };
  const completedAt = (raw as { completedAt?: unknown }).completedAt;
  if (typeof completedAt === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(completedAt.trim())) {
    return { completedAt: completedAt.trim() };
  }
  return { completedAt: null };
}

export function isBuildHabitSucceeded(extraData: string | null): boolean {
  return parseBuildHabitCycle(extraData).completedAt != null;
}

function parseHabitSchedule(extraData: string | null) {
  const s = parseExtraObject(extraData).schedule;
  if (!s || typeof s !== 'object' || Array.isArray(s)) return null;
  return s as { activeTab?: string; selectedDays?: unknown; monthlySpecificDays?: unknown };
}

export function isHabitScheduledOnLogicalYmd(extraData: string | null, logicalYmd: string): boolean {
  const schedule = parseHabitSchedule(extraData);
  const tab = schedule?.activeTab;
  if (!tab || typeof tab !== 'string') return true;
  if (tab === '每天' || tab === '每周N天' || tab === '每月N天') return true;
  const d = logicalYmdToLocalDate(logicalYmd);
  if (tab === '每周定期') {
    const selected = Array.isArray(schedule?.selectedDays)
      ? schedule.selectedDays.filter((x): x is string => typeof x === 'string')
      : [];
    if (selected.length === 0) return false;
    return selected.includes(HABIT_CN_WEEKDAY_LABELS[d.getDay()]);
  }
  if (tab === '每月定期') {
    const dom = d.getDate();
    const days = Array.isArray(schedule?.monthlySpecificDays)
      ? schedule.monthlySpecificDays.filter(
          (n): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 1 && n <= 31,
        )
      : [];
    if (days.length === 0) return false;
    return days.includes(dom);
  }
  return true;
}

function ymdFromDate(d: Date): string {
  return formatLocalYmdFromDate(d);
}

function parseTaskRepeatPeriod(extraData: string | null): TaskRepeatPeriod {
  const tab = parseExtraObject(extraData).schedule;
  if (!tab || typeof tab !== 'object' || Array.isArray(tab)) return '每月';
  const activeTab = (tab as { activeTab?: unknown }).activeTab;
  const periods: TaskRepeatPeriod[] = ['每日', '每周', '每月', '每年'];
  if (typeof activeTab === 'string' && periods.includes(activeTab as TaskRepeatPeriod)) {
    return activeTab as TaskRepeatPeriod;
  }
  return '每月';
}

function getTaskPeriodRange(logicalYmd: string, period: TaskRepeatPeriod) {
  const d = logicalYmdToLocalDate(logicalYmd);
  if (period === '每日') return { startYmd: logicalYmd, endYmd: logicalYmd };
  if (period === '每周') {
    const monday = startOfWeekMonday(d);
    const sunday = new Date(monday);
    sunday.setDate(monday.getDate() + 6);
    return { startYmd: ymdFromDate(monday), endYmd: ymdFromDate(sunday) };
  }
  if (period === '每月') {
    const start = new Date(d.getFullYear(), d.getMonth(), 1, 12, 0, 0, 0);
    const end = new Date(d.getFullYear(), d.getMonth() + 1, 0, 12, 0, 0, 0);
    return { startYmd: ymdFromDate(start), endYmd: ymdFromDate(end) };
  }
  const start = new Date(d.getFullYear(), 0, 1, 12, 0, 0, 0);
  const end = new Date(d.getFullYear(), 11, 31, 12, 0, 0, 0);
  return { startYmd: ymdFromDate(start), endYmd: ymdFromDate(end) };
}

function filterCheckInsInRange(
  checkIns: Record<string, number>,
  startYmd: string,
  endYmd: string,
  asOfYmd?: string,
): Record<string, number> {
  const effectiveEnd = asOfYmd && asOfYmd < endYmd ? asOfYmd : endYmd;
  const out: Record<string, number> = {};
  for (const [ymd, count] of Object.entries(checkIns)) {
    if (ymd >= startYmd && ymd <= effectiveEnd) out[ymd] = count;
  }
  return out;
}

function computeTaskPeriodGoalProgress(params: {
  expectedGoal: BuildHabitExpectedGoal;
  checkIns: Record<string, number>;
  dailyGoal?: number | null;
  logicalYmd: string;
  period: TaskRepeatPeriod;
  asOfYmd?: string;
}): number {
  const { expectedGoal, checkIns, logicalYmd, period, asOfYmd } = params;
  const dailyGoal = params.dailyGoal ?? null;
  const { startYmd, endYmd } = getTaskPeriodRange(logicalYmd, period);
  const periodCheckIns = filterCheckInsInRange(checkIns, startYmd, endYmd, asOfYmd);
  return computeBuildExpectedGoalProgress({ expectedGoal, checkIns: periodCheckIns, dailyGoal });
}

export function getTaskHabitTasksViewState(params: {
  extraData: string | null;
  checkIns: Record<string, number>;
  logicalYmd: string;
}) {
  if (parseHabitKind(params.extraData) !== 'task') return null;
  const expectedGoal = parseBuildHabitExpectedGoal(params.extraData);
  if (expectedGoal == null) return null;
  const period = parseTaskRepeatPeriod(params.extraData);
  const dailyGoal = parseHabitDailyGoal(params.extraData, 'task');
  const periodProgress = computeTaskPeriodGoalProgress({
    expectedGoal,
    checkIns: params.checkIns,
    dailyGoal,
    logicalYmd: params.logicalYmd,
    period,
    asOfYmd: params.logicalYmd,
  });
  const { startYmd } = getTaskPeriodRange(params.logicalYmd, period);
  const yesterday = addDaysToLogicalYmd(params.logicalYmd, -1);
  const progressAsOfYesterday =
    yesterday >= startYmd
      ? computeTaskPeriodGoalProgress({
          expectedGoal,
          checkIns: params.checkIns,
          dailyGoal,
          logicalYmd: params.logicalYmd,
          period,
          asOfYmd: yesterday,
        })
      : 0;
  const goalValue = expectedGoal.value;
  const periodGoalMet = periodProgress >= goalValue;
  const wasMetBeforeViewDay = progressAsOfYesterday >= goalValue;
  return {
    periodProgress,
    periodGoal: goalValue,
    showPeriodCheckOnViewDay: periodGoalMet && !wasMetBeforeViewDay,
    hiddenOnViewDay: wasMetBeforeViewDay,
  };
}

export function isHabitVisibleOnCalendarDay(
  habitCreatedAt: string | null | undefined,
  viewYmd: string,
  boundary: TasksDayBoundary,
): boolean {
  if (!habitCreatedAt?.trim()) return true;
  const createdYmd = getLogicalYmdFromCreatedAt(habitCreatedAt, boundary);
  if (!createdYmd) return true;
  return viewYmd >= createdYmd;
}

function truthyFlag(value: unknown): boolean {
  return value === true || value === 1 || value === '1' || value === 'true';
}

function parseSubHabitIds(extraData: string | null): string[] {
  const raw = parseExtraObject(extraData).subHabits;
  if (!Array.isArray(raw)) return [];
  const ids: string[] = [];
  for (const item of raw) {
    if (typeof item === 'string' && item.trim()) {
      ids.push(item.trim());
      continue;
    }
    if (item && typeof item === 'object' && !Array.isArray(item)) {
      const rec = item as Record<string, unknown>;
      const id = rec.id ?? rec.key;
      if (typeof id === 'string' && id.trim()) ids.push(id.trim());
    }
  }
  return ids;
}

function isSubHabitCheckedOnDay(checkIns: unknown, subId: string, ymd: string): boolean {
  if (!checkIns || typeof checkIns !== 'object' || Array.isArray(checkIns)) return false;
  const obj = checkIns as Record<string, unknown>;

  const byDay = obj[ymd];
  if (Array.isArray(byDay)) return byDay.map(String).includes(subId);
  if (byDay && typeof byDay === 'object' && !Array.isArray(byDay)) {
    return truthyFlag((byDay as Record<string, unknown>)[subId]);
  }

  const bySub = obj[subId];
  if (Array.isArray(bySub)) return bySub.map(String).includes(ymd);
  if (bySub && typeof bySub === 'object' && !Array.isArray(bySub)) {
    return truthyFlag((bySub as Record<string, unknown>)[ymd]);
  }
  return false;
}

/** 子习惯未全完成时父习惯不得显示完成；未启用子习惯时返回 null。
 * 戒除：任一项已勾选（破戒）→ true（已确认当日状态）；全无破戒 → null（由打卡记录决定是否守住）。 */
export function areSubHabitsCompleteForDay(extraData: string | null, logicalYmd: string): boolean | null {
  const extra = parseExtraObject(extraData);
  if (extra.subHabitsEnabled !== true && extra.subHabitsEnabled !== 1 && extra.subHabitsEnabled !== 'true') {
    return null;
  }
  const ids = parseSubHabitIds(extraData);
  if (ids.length === 0) return null;
  const kind = parseHabitKind(extraData);
  if (kind === 'break') {
    const anyBroken = ids.some((id) => isSubHabitCheckedOnDay(extra.subHabitCheckIns, id, logicalYmd));
    return anyBroken ? true : null;
  }
  return ids.every((id) => isSubHabitCheckedOnDay(extra.subHabitCheckIns, id, logicalYmd));
}

export function isCalendarHabitGoalMet(habit: TasksCalendarHabitItem): boolean {
  if (habit.kind === 'break' && habit.hasDayRecord !== true) return false;
  return isHabitDayGoalMet({
    kind: habit.kind,
    todayCount: habit.todayCount,
    dailyGoal: habit.dailyGoal,
  });
}
