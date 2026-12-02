/**
 * Tasks Overview / Completion Heatmap barrel（阶段 2.G）。
 * 符号名与原 pages/tasks-overview.ts 对齐。BFF 只读：无写副作用。
 */
export {
  OVERVIEW_SCOPE_TASK_WHERE,
  TASKS_OVERVIEW_FILTERS_VERSION,
  isOverviewScopeEvent,
  overviewScopeEventSql,
  overviewScopeTaskSql,
  type TasksOverviewStatKey,
} from './scope.js';

export {
  getTasksOverview,
  type PaginatedBlock,
  type TaskOverviewEvent,
  type TasksOverviewParams,
  type TasksOverviewResult,
} from './overview.js';

export { aggregateFrogEvents } from './frog-events.js';

export {
  getCompletionHeatmap,
  loadCompletionHeatmapUncachedLegacy,
  loadCompletionHeatmapUncachedSql,
  type CompletionHeatmapDayDetail,
  type CompletionHeatmapFrogSubject,
  type CompletionHeatmapParams,
  type CompletionHeatmapResult,
  type DayCount,
} from './completion-heatmap.js';
