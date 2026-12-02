/**
 * @deprecated 实现已迁至 domains/tasks/task-repeat；保留 re-export 兼容日历聚合。
 */
export {
  isStandaloneTodoInTasksPageList,
  isStandaloneTodoVisibleOnDay,
  isTaskRepeatDueOnLogicalDay,
  parseTaskRepeatSchedule,
  sortStandaloneTodos,
  taskHasRepeatingSchedule,
  type TaskRepeatSchedule,
} from '../../../domains/tasks/task-repeat.js';
