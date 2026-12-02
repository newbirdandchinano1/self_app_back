/**
 * 任务页 bootstrap barrel（阶段 2.E）。
 * 符号名与原 pages/tasks-bootstrap.ts 对齐。BFF 只读：无写副作用。
 */
export { TASKS_PAGE_FILTERS_VERSION, TasksBootstrapError } from './errors.js';

export {
  TASKS_BOOTSTRAP_TABLES,
  TASK_VIEW_DEFAULT_LIMIT,
  TASK_VIEW_MAX_LIMIT,
  type TasksBootstrapTable,
  type TasksBootstrapInclude,
  type TasksBootstrapParams,
  type TasksBootstrapContext,
  type TableVersionInfo,
  type TaskPageView,
  type TasksBootstrapResult,
  type TasksSummaryResult,
} from './types.js';

export {
  parseTasksBootstrapInclude,
  isDangerousTasksBootstrapInclude,
  countEnabledBootstrapIncludes,
} from './parse-include.js';

export {
  resolveTaskViewPagination,
  parseTaskPageViews,
  buildMatrixWeekScheduleFilter,
  matchesMatrixWeekScheduleWindow,
  resolveTasksBootstrapContext,
  getBootstrapListOptions,
} from './context.js';

export { getTasksPageSummary } from './summary.js';
export { getTasksPageBootstrap } from './bootstrap.js';

export {
  resolveHabitsGridCheckInStartYmd,
  getHabitsGridLegacy,
  getHabitsGridSqlV2,
  getHabitsGrid,
  type HabitsGridSection,
  type HabitsGridResult,
} from './habits-grid.js';
