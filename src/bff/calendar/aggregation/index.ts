/**
 * 日历聚合 barrel（阶段 2.D）。符号名与原 calendar/aggregation.ts 对齐。
 */
export {
  extraDataToString,
  emptyDay,
  formatScheduleDateToYMD,
  isLogicalDayInYmdRange,
} from './shared.js';

export {
  collectFrogAssignedDates,
  isFrogAssignedOn,
} from './frog-dates.js';

export {
  isHabitVisibleOnCalendarDay,
  areSubHabitsCompleteForDay,
} from './habit-parse.js';

export {
  parseTaskRepeatSchedule,
  taskHasRepeatingSchedule,
  isStandaloneTodoInTasksPageList,
  isStandaloneTodoVisibleOnDay,
  sortStandaloneTodos,
} from './task-repeat.js';

export {
  emptyGridDay,
  getTasksCalendarCellLevel,
  daySummaryToGridDay,
  projectCalendarDaysToGrid,
  buildTasksCalendarSummaries,
  buildHabitsGridItemsForDay,
  type HabitsGridItem,
} from './day-summaries.js';
