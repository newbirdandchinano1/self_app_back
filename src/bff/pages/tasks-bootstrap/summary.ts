import { COMPLETION_HEATMAP_WEEKS } from '../../calendar/heatmap-range.js';
import { loadTableVersions, resolveTasksBootstrapContext } from './context.js';
import {
  TASKS_BOOTSTRAP_TABLES,
  type TasksBootstrapParams,
  type TasksSummaryResult,
} from './types.js';

export async function getTasksPageSummary(params: TasksBootstrapParams): Promise<TasksSummaryResult> {
  const context = resolveTasksBootstrapContext(params);
  const versions = await loadTableVersions(TASKS_BOOTSTRAP_TABLES, context);

  const tables: Record<string, { count: number; version: string | null }> = {};
  for (const [table, info] of Object.entries(versions)) {
    tables[table] = { count: info.count, version: info.version };
  }

  return {
    tables,
    meta: {
      serverTime: new Date().toISOString(),
      logicalToday: context.logicalToday,
      heatmapStart: context.heatmapStart,
      heatmapEnd: context.heatmapEnd,
      habitCheckInStart: context.habitCheckInStart,
      habitCheckInEnd: context.habitCheckInEnd,
      completionHeatmapWeeks: COMPLETION_HEATMAP_WEEKS,
    },
  };
}
