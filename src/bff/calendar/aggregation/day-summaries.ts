/**
 * 日历日汇总 / grid 投影 / 习惯格子（阶段 2.D）。
 */
import { addDaysToYmd, dueDateYmd } from '../../../utils/ymd.js';
import {
  formatScheduleDateToYMD,
  isLogicalDayInYmdRange,
  parseScheduleMetaFromExtra,
} from '../../../utils/schedule-meta.js';
import { getLogicalYmdFromCreatedAt } from '../../../utils/logical-day.js';
import {
  DEFAULT_TASKS_DAY_BOUNDARY,
  type CalendarHabitRow,
  type CalendarProjectRow,
  type CalendarTaskRow,
  type HabitKind,
  type TasksCalendarDaySummary,
  type TasksCalendarGridDay,
  type TasksCalendarHabitItem,
  type TasksCalendarTaskItem,
  type TasksDayBoundary,
  type TodoCalendarDayReason,
} from '../types.js';
import {
  getFrogAssignedDates,
  getFrogSessionCompletedOn,
  resolveFrogCalendarDayStatus,
} from './frog-dates.js';
import {
  areSubHabitsCompleteForDay,
  getTaskHabitTasksViewState,
  isBreakHabitSucceeded,
  isBuildHabitSucceeded,
  isCalendarHabitGoalMet,
  isHabitDayGoalMet,
  isHabitScheduledOnLogicalYmd,
  isHabitVisibleOnCalendarDay,
  parseHabitDailyGoal,
  parseHabitKind,
  parseHabitRewardPoints,
} from './habit-parse.js';
import {
  emptyDay,
  extraDataToString,
  isMatrixTask,
  isTaskActiveStatus,
  isTaskTerminalStatus,
  toTaskItem,
} from './shared.js';

function isStandaloneCalendarTask(task: CalendarTaskRow): boolean {
  return !task.project_id && !task.parent_task_id;
}

function todoCalendarSortRank(reason: TodoCalendarDayReason | undefined): number {
  if (reason === 'due') return 0;
  if (reason === 'completed-and-due') return 1;
  return 2;
}

function taskCompletedOnLogicalDay(
  task: CalendarTaskRow,
  ymd: string,
  boundary: TasksDayBoundary,
): boolean {
  if (!isTaskTerminalStatus(task.status)) return false;
  const raw = task.completed_at?.trim() || task.updated_at?.trim();
  if (!raw) return false;
  return getLogicalYmdFromCreatedAt(raw, boundary) === ymd;
}

export function emptyGridDay(ymd: string): TasksCalendarGridDay {
  return {
    ymd,
    level: 0,
    frogs: 0,
    openTodos: 0,
    habits: 0,
    projectsDue: 0,
    frogDone: false,
    habitChecked: false,
    dueCount: 0,
  };
}

export function getTasksCalendarCellLevel(
  summary: TasksCalendarDaySummary | undefined,
  logicalTodayYmd?: string,
): 0 | 1 | 2 | 3 | 4 {
  if (!summary) return 0;
  const openTasks =
    summary.frogs.filter((t) => isTaskActiveStatus(t.status)).length +
    summary.standaloneTodos.filter((t) => isTaskActiveStatus(t.status)).length +
    summary.matrixTasks.filter((t) => isTaskActiveStatus(t.status)).length;
  const dueOpen = summary.dueTasks.filter((t) => isTaskActiveStatus(t.status)).length;
  const habitDue = summary.habits.length;
  const habitDone = summary.habits.filter((h) => isCalendarHabitGoalMet(h)).length;
  const frogDone = summary.frogs.filter((t) => t.status === 'done').length;
  const score = openTasks + dueOpen + habitDue + frogDone + habitDone + summary.projectsDue.length;
  if (score <= 0) return 0;
  if (score === 1) return 1;
  if (score <= 3) return 2;
  if (score <= 6) return 3;
  return 4;
}

export function daySummaryToGridDay(
  summary: TasksCalendarDaySummary,
  logicalTodayYmd?: string,
): TasksCalendarGridDay {
  return {
    ymd: summary.ymd,
    level: getTasksCalendarCellLevel(summary, logicalTodayYmd),
    frogs: summary.frogs.length,
    openTodos:
      summary.standaloneTodos.filter((t) => isTaskActiveStatus(t.status)).length +
      summary.matrixTasks.filter((t) => isTaskActiveStatus(t.status)).length,
    habits: summary.habits.length,
    projectsDue: summary.projectsDue.length,
    frogDone: summary.frogs.some((f) => f.status === 'done'),
    habitChecked: summary.habits.some((h) => h.todayCount > 0),
    dueCount: summary.dueTasks.length,
  };
}

export function projectCalendarDaysToGrid(
  days: Record<string, TasksCalendarDaySummary>,
  logicalTodayYmd?: string,
): Record<string, TasksCalendarGridDay> {
  const out: Record<string, TasksCalendarGridDay> = {};
  for (const [ymd, summary] of Object.entries(days)) {
    out[ymd] = daySummaryToGridDay(summary, logicalTodayYmd);
  }
  return out;
}

export function buildTasksCalendarSummaries(params: {
  startYmd: string;
  endYmd: string;
  tasks: CalendarTaskRow[];
  habits: CalendarHabitRow[];
  projects: CalendarProjectRow[];
  habitCheckInsByDay: Map<string, Map<string, number>>;
  dayBoundary: TasksDayBoundary;
  logicalTodayYmd: string;
  frogCompletedTaskIdsByDay: Map<string, Set<string>>;
  standaloneCompletedTaskIdsByDay: Map<string, Set<string>>;
}): Record<string, TasksCalendarDaySummary> {
  const {
    startYmd,
    endYmd,
    tasks,
    habits,
    projects,
    habitCheckInsByDay,
    dayBoundary,
    logicalTodayYmd,
    frogCompletedTaskIdsByDay,
    standaloneCompletedTaskIdsByDay,
  } = params;
  const days: Record<string, TasksCalendarDaySummary> = {};

  let cursor = startYmd;
  while (cursor <= endYmd) {
    days[cursor] = emptyDay(cursor);
    cursor = addDaysToYmd(cursor, 1);
  }

  for (const task of tasks) {
    const due = dueDateYmd(task.due_date);
    if (due && due >= startYmd && due <= endYmd) {
      const day = days[due]!;
      const item = toTaskItem(task, 'due');
      if (!day.dueTasks.some((x) => x.id === item.id)) day.dueTasks.push(item);
      if (isMatrixTask(task) && !day.matrixTasks.some((x) => x.id === item.id)) {
        day.matrixTasks.push({ ...item, kind: 'matrix' });
      }
    }

    for (const frogOn of getFrogAssignedDates(task)) {
      if (frogOn < startYmd || frogOn > endYmd) continue;
      const day = days[frogOn]!;
      const item: TasksCalendarTaskItem = {
        ...toTaskItem(task, 'frog'),
        frogDayStatus: resolveFrogCalendarDayStatus({
          taskStatus: task.status,
          viewYmd: frogOn,
          logicalTodayYmd,
          hasCompletionEvent: frogCompletedTaskIdsByDay.get(frogOn)?.has(task.id) === true,
          frogSessionCompletedOn: getFrogSessionCompletedOn(task.extra_data),
        }),
      };
      if (!day.frogs.some((x) => x.id === item.id)) day.frogs.push(item);
    }
  }

  const habitCheckInsByHabit = new Map<string, Record<string, number>>();
  for (const [dayYmd, dayMap] of habitCheckInsByDay) {
    for (const [habitId, count] of dayMap) {
      const prev = habitCheckInsByHabit.get(habitId) ?? {};
      prev[dayYmd] = count;
      habitCheckInsByHabit.set(habitId, prev);
    }
  }

  const standaloneTasks = tasks.filter(isStandaloneCalendarTask);

  for (let ymd = startYmd; ymd <= endYmd; ymd = addDaysToYmd(ymd, 1)) {
    const day = days[ymd]!;
    const checkMap = habitCheckInsByDay.get(ymd) ?? new Map<string, number>();
    const frogIds = new Set(day.frogs.map((f) => f.id));
    const completedIds = standaloneCompletedTaskIdsByDay.get(ymd) ?? new Set<string>();

    for (const habit of habits) {
      const kind = parseHabitKind(habit.extra_data);
      if (kind === 'break' && isBreakHabitSucceeded(habit.extra_data)) continue;
      if (kind === 'build' && isBuildHabitSucceeded(habit.extra_data)) continue;
      if (!isHabitVisibleOnCalendarDay(habit.created_at, ymd, dayBoundary)) continue;
      const checkIns = habitCheckInsByHabit.get(habit.id) ?? {};
      const taskViewState =
        kind === 'task'
          ? getTaskHabitTasksViewState({ extraData: habit.extra_data, checkIns, logicalYmd: ymd })
          : null;
      if (taskViewState?.hiddenOnViewDay) continue;
      if (!isHabitScheduledOnLogicalYmd(habit.extra_data, ymd)) continue;
      const hasDayRecord = checkMap.has(habit.id);
      const count = hasDayRecord ? (checkMap.get(habit.id) ?? 0) : 0;
      const dailyGoal = parseHabitDailyGoal(habit.extra_data, kind);
      const habitItem: TasksCalendarHabitItem = {
        id: habit.id,
        name: habit.name,
        icon: habit.icon,
        todayCount: count,
        dailyGoal,
        kind,
        periodProgress: taskViewState?.periodProgress ?? null,
        periodGoal: taskViewState?.periodGoal ?? null,
        taskShowPeriodCheck: taskViewState?.showPeriodCheckOnViewDay ?? false,
        ...(kind === 'break' ? { hasDayRecord } : {}),
      };
      day.habits.push(habitItem);
    }

    const standaloneItems: TasksCalendarTaskItem[] = [];
    for (const task of standaloneTasks) {
      if (frogIds.has(task.id)) continue;
      const dueOnDay = dueDateYmd(task.due_date) === ymd;
      const completedOnDay =
        completedIds.has(task.id) || taskCompletedOnLogicalDay(task, ymd, dayBoundary);
      if (!completedOnDay && !dueOnDay) continue;
      let todoDayReason: TodoCalendarDayReason;
      if (completedOnDay && dueOnDay) todoDayReason = 'completed-and-due';
      else if (completedOnDay) todoDayReason = 'completed';
      else todoDayReason = 'due';
      standaloneItems.push({ ...toTaskItem(task, 'standalone'), todoDayReason });
    }
    standaloneItems.sort((a, b) => {
      const rankDiff = todoCalendarSortRank(a.todoDayReason) - todoCalendarSortRank(b.todoDayReason);
      if (rankDiff !== 0) return rankDiff;
      return b.priority - a.priority;
    });
    day.standaloneTodos = standaloneItems;

    for (const task of tasks) {
      if (isMatrixTask(task) && task.status !== 'done' && task.status !== 'cancelled') {
        const due = dueDateYmd(task.due_date);
        if (due === ymd) continue;
        const schedule = parseScheduleMetaFromExtra(task.extra_data);
        let onDay = false;
        if (schedule?.mode === 'time' && schedule.range?.start && schedule.range?.end) {
          const start = formatScheduleDateToYMD(schedule.range.start);
          const end = formatScheduleDateToYMD(schedule.range.end);
          onDay = isLogicalDayInYmdRange(ymd, start, end);
        } else if (schedule?.date) {
          onDay = ymd === formatScheduleDateToYMD(schedule.date);
        }
        if (onDay) {
          const item = toTaskItem(task, 'matrix');
          if (!day.matrixTasks.some((x) => x.id === item.id)) day.matrixTasks.push(item);
        }
      }
    }

    for (const project of projects) {
      const due = dueDateYmd(project.due_date);
      if (
        due === ymd &&
        project.status !== 'archived' &&
        project.status !== 'done' &&
        project.status !== 'cancelled'
      ) {
        day.projectsDue.push({ id: project.id, name: project.name, status: project.status });
      }
    }
  }

  return days;
}

export type HabitsGridItem = {
  id: string;
  name: string;
  icon: string;
  note: string;
  kind: HabitKind;
  rewardPoints: number;
  todayCount: number;
  dailyGoal: number | null;
  displayCompleted: boolean;
  hiddenOnViewDay: boolean;
  periodProgress: number | null;
  periodGoal: number | null;
  extra_data: string | null;
  context: string | null;
};

export function buildHabitsGridItemsForDay(params: {
  logicalYmd: string;
  habits: (CalendarHabitRow & { context?: string | null })[];
  habitCheckInsByHabit: Map<string, Record<string, number>>;
  todayCheckIns: Map<string, number>;
  dayBoundary?: TasksDayBoundary;
}): HabitsGridItem[] {
  const { logicalYmd, habits, habitCheckInsByHabit, todayCheckIns } = params;
  const boundary = params.dayBoundary ?? DEFAULT_TASKS_DAY_BOUNDARY;
  const items: HabitsGridItem[] = [];

  for (const habit of habits) {
    const kind = parseHabitKind(habit.extra_data);
    const extraData = extraDataToString(habit.extra_data);
    if (kind === 'break' && isBreakHabitSucceeded(extraData)) continue;
    if (kind === 'build' && isBuildHabitSucceeded(extraData)) continue;
    const checkIns = habitCheckInsByHabit.get(habit.id) ?? {};
    const taskViewState =
      kind === 'task'
        ? getTaskHabitTasksViewState({ extraData, checkIns, logicalYmd })
        : null;
    const createdLater = !isHabitVisibleOnCalendarDay(habit.created_at, logicalYmd, boundary);
    // 周期已在查看日前达标：不进格子。创建日之后才显示的习惯仍返回，供 APP upsert extra_data
    if (taskViewState?.hiddenOnViewDay && !createdLater) continue;
    if (!createdLater && !isHabitScheduledOnLogicalYmd(extraData, logicalYmd)) continue;

    const count = todayCheckIns.get(habit.id) ?? 0;
    const dailyGoal = parseHabitDailyGoal(extraData, kind);
    const hasDayRecord =
      todayCheckIns.has(habit.id) || Object.prototype.hasOwnProperty.call(checkIns, logicalYmd);
    // 任务型：打勾只看周期目标；戒除：保持/破戒均为已确认状态；养成：看当日目标
    let displayCompleted =
      kind === 'task'
        ? Boolean(taskViewState?.showPeriodCheckOnViewDay)
        : kind === 'break'
          ? hasDayRecord
          : isHabitDayGoalMet({ kind, todayCount: count, dailyGoal });
    if (createdLater) displayCompleted = false;
    const subHabitsComplete = areSubHabitsCompleteForDay(extraData, logicalYmd);
    if (subHabitsComplete === false) displayCompleted = false;
    if (subHabitsComplete === true) displayCompleted = true;

    items.push({
      id: habit.id,
      name: habit.name,
      icon: habit.icon,
      note: habit.note == null ? '' : String(habit.note),
      kind,
      rewardPoints: parseHabitRewardPoints(extraData),
      todayCount: count,
      dailyGoal,
      displayCompleted,
      hiddenOnViewDay: createdLater,
      periodProgress: taskViewState?.periodProgress ?? null,
      periodGoal: taskViewState?.periodGoal ?? null,
      extra_data: extraData,
      context: habit.context == null || habit.context === '' ? null : String(habit.context),
    });
  }

  return items;
}
