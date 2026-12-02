import type { TasksDayBoundary } from '../../calendar/types.js';

const FULL_TABLES = [
  'projects',
  'project_categories',
  'tasks',
  'task_categories',
  'task_items',
  'habits',
  'habit_contexts',
] as const;

export const TASKS_BOOTSTRAP_TABLES = [
  ...FULL_TABLES,
  'habit_check_ins',
  'task_execution_events',
  'frog_completion_events',
] as const;

export type TasksBootstrapTable = (typeof TASKS_BOOTSTRAP_TABLES)[number];

export type TasksBootstrapInclude = {
  projects: boolean;
  projectCategories: boolean;
  tasks: boolean;
  taskCategories: boolean;
  taskItems: boolean;
  habits: boolean;
  habitContexts: boolean;
  habitCheckIns: boolean;
  taskExecutionEvents: boolean;
  frogCompletionEvents: boolean;
  pointsWallet: boolean;
};

export interface TasksBootstrapParams {
  dayBoundaryHour?: number;
  dayBoundaryMinute?: number;
  heatmapStart?: string;
  heatmapEnd?: string;
  habitCheckInStart?: string;
  habitCheckInEnd?: string;
  habitCheckInMonths?: number;
  include?: string;
  taskView?: string;
  taskViews?: string;
  logicalToday?: string;
  weekStart?: string;
  weekEnd?: string;
  projectIds?: string;
  includeCompleted?: boolean;
  includeCancelled?: boolean;
  includeShelved?: boolean;
  page?: number;
  limit?: number;
}

export interface TasksBootstrapContext {
  dayBoundary: TasksDayBoundary;
  logicalToday: string;
  heatmapStart: string;
  heatmapEnd: string;
  habitCheckInStart: string;
  habitCheckInEnd: string;
  habitCheckInMonths: number;
}

export interface TableVersionInfo {
  count: number;
  version: string | null;
  maxUpdatedAt: string | null;
}

export type TaskPageView = 'standaloneTodos' | 'matrixWeek' | 'projectTrees';

export const TASK_PAGE_VIEWS = new Set<TaskPageView>([
  'standaloneTodos',
  'matrixWeek',
  'projectTrees',
]);

export const TASK_VIEW_DEFAULT_LIMIT = 200;
export const TASK_VIEW_MAX_LIMIT = 500;

/** 任务视图只选页面字段（与 CalendarTaskRow / 客户端同步列对齐） */
export const TASK_VIEW_SELECT_COLUMNS = [
  'id',
  'title',
  'description',
  'status',
  'priority',
  'due_date',
  'frog_assigned_on',
  'completed_at',
  'created_at',
  'updated_at',
  'sync_status',
  'project_id',
  'category_id',
  'parent_task_id',
  'note',
  'extra_data',
  'sort_order',
] as const;

export interface TasksBootstrapResult {
  projects?: Record<string, unknown>[];
  projectCategories?: Record<string, unknown>[];
  tasks?: Record<string, unknown>[] | {
    standaloneTodos: Record<string, unknown>[];
    matrixWeek: Record<string, unknown>[];
    projectTreeTasks: Record<string, unknown>[];
  };
  taskCategories?: Record<string, unknown>[];
  taskItems?: Record<string, unknown>[];
  habits?: Record<string, unknown>[];
  habitContexts?: Record<string, unknown>[];
  habitCheckIns?: Record<string, unknown>[];
  taskExecutionEvents?: Record<string, unknown>[];
  frogCompletionEvents?: Record<string, unknown>[];
  /** 缺省积分钱包；未 include 时不返回 */
  pointsWallet?: Record<string, unknown> | null;
  meta: {
    serverTime: string;
    logicalToday: string;
    heatmapStart: string;
    heatmapEnd: string;
    habitCheckInStart: string;
    habitCheckInEnd: string;
    completionHeatmapWeeks: number;
    tablesVersion: Record<string, TableVersionInfo>;
    tasksScope?: string;
    serverFiltered?: boolean;
    filtersVersion?: string;
    taskViews?: TaskPageView[];
    weekStart?: string;
    weekEnd?: string;
    page?: number;
    limit?: number;
    total?: number;
    totalPages?: number;
    snapshotAt?: string;
  };
}

export interface TasksSummaryResult {
  tables: Record<string, { count: number; version: string | null }>;
  meta: {
    serverTime: string;
    logicalToday: string;
    heatmapStart: string;
    heatmapEnd: string;
    habitCheckInStart: string;
    habitCheckInEnd: string;
    completionHeatmapWeeks: number;
  };
}
