import { getRequestContext } from '../../../utils/request-context.js';
import type { TasksBootstrapInclude } from './types.js';

const INCLUDE_ALIASES: Record<string, keyof TasksBootstrapInclude | 'heatmap'> = {
  projects: 'projects',
  projectcategories: 'projects',
  project_categories: 'projects',
  projectCategories: 'projects',
  tasks: 'tasks',
  taskcategories: 'taskCategories',
  task_categories: 'taskCategories',
  taskCategories: 'taskCategories',
  taskitems: 'taskItems',
  task_items: 'taskItems',
  taskItems: 'taskItems',
  habits: 'habits',
  habitcontexts: 'habitContexts',
  habit_contexts: 'habitContexts',
  habitContexts: 'habitContexts',
  habitcheckins: 'habitCheckIns',
  habit_check_ins: 'habitCheckIns',
  habitCheckIns: 'habitCheckIns',
  taskexecutionevents: 'taskExecutionEvents',
  task_execution_events: 'taskExecutionEvents',
  taskExecutionEvents: 'taskExecutionEvents',
  frogcompletionevents: 'frogCompletionEvents',
  frog_completion_events: 'frogCompletionEvents',
  frogCompletionEvents: 'frogCompletionEvents',
  pointswallet: 'pointsWallet',
  points_wallet: 'pointsWallet',
  pointsWallet: 'pointsWallet',
  heatmap: 'heatmap',
};

function defaultInclude(): TasksBootstrapInclude {
  return {
    projects: true,
    projectCategories: true,
    tasks: true,
    taskCategories: true,
    taskItems: true,
    habits: true,
    habitContexts: true,
    habitCheckIns: true,
    taskExecutionEvents: true,
    frogCompletionEvents: true,
    pointsWallet: true,
  };
}

export function parseTasksBootstrapInclude(raw?: string): TasksBootstrapInclude {
  const flags = defaultInclude();
  if (!raw?.trim()) return flags;

  const next = { ...flags };
  for (const key of Object.keys(next) as (keyof TasksBootstrapInclude)[]) {
    next[key] = false;
  }

  const tokens = raw.split(',').map((s) => s.trim()).filter(Boolean);
  for (const token of tokens) {
    const normalized = INCLUDE_ALIASES[token] ?? INCLUDE_ALIASES[token.toLowerCase()];
    if (normalized === 'heatmap') {
      next.taskExecutionEvents = true;
      next.frogCompletionEvents = true;
      continue;
    }
    if (normalized) {
      next[normalized] = true;
    }
  }

  return next;
}

/** 无 taskView 且含事件/打卡或多个大表 → 危险 bootstrap */
export function isDangerousTasksBootstrapInclude(include: TasksBootstrapInclude): boolean {
  if (include.taskExecutionEvents || include.frogCompletionEvents || include.habitCheckIns) {
    return true;
  }
  const largeTables = [
    include.projects,
    include.tasks,
    include.habits,
    include.taskItems,
    include.taskCategories,
    include.projectCategories,
    include.habitContexts,
  ].filter(Boolean).length;
  return largeTables >= 3;
}

export function countEnabledBootstrapIncludes(include: TasksBootstrapInclude): number {
  return (Object.keys(include) as (keyof TasksBootstrapInclude)[]).filter((k) => include[k]).length;
}

export function logDangerousBootstrapAttempt(opts: {
  include: TasksBootstrapInclude;
  rejected: boolean;
  userAgent?: string;
}): void {
  const ctx = getRequestContext();
  console.warn(
    JSON.stringify({
      type: 'dangerous_tasks_bootstrap',
      rejected: opts.rejected,
      request_id: ctx?.requestId ?? null,
      route: ctx?.route ?? '/pages/tasks',
      identity: ctx?.identityMasked ?? '-',
      ua: (opts.userAgent ?? '').slice(0, 160) || null,
      includes: (Object.keys(opts.include) as (keyof TasksBootstrapInclude)[])
        .filter((k) => opts.include[k]),
    }),
  );
}
