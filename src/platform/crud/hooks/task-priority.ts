/**
 * @deprecated 实现已迁至 domains/tasks/priority。
 * 通用 CRUD / normalize 请改 import 域路径；本文件仅兼容 re-export。
 */
export {
  clampEisenhowerPriority,
  inheritTaskPriorityFromProject,
  cascadeProjectPriorityToTasks,
} from '../../../domains/tasks/priority.js';
