/**
 * tasks 域对外 barrel（阶段 6.3）。
 * frog 写命令从此出口；BFF 不再 re-export 写路径。
 */
export {
  CatalogIntegrityError,
  getTasksCatalog,
  INBOX_PROJECT_CATEGORY_ID,
  INBOX_PROJECT_CATEGORY_NAME,
  normalizeCatalogCategoryId,
  type TasksCatalogParams,
  type TasksCatalogResult,
} from './catalog.js';

export {
  PromoteTodoError,
  promoteStandaloneTodoToProject,
  type PromoteTodoInput,
  type PromoteTodoResult,
} from './promote-todo.js';

export {
  TaskEditError,
  patchEditTask,
  pickEditTaskPatchBody,
} from './task-edit.js';

export {
  cascadeProjectPriorityToTasks,
  clampEisenhowerPriority,
  inheritTaskPriorityFromProject,
} from './priority.js';

export { deleteTaskCascade, type DeleteTaskCascadeOptions } from './task-delete.js';

export { FrogAssignError, FrogScheduleError } from './frog/errors.js';
export type {
  FrogAssignInput,
  FrogAssignResult,
  FrogCandidateItem,
  FrogCandidatesResult,
  FrogSubjectKind,
  ScheduleBreak,
} from './frog/types.js';
export { assignOrUnassignFrog } from './frog/assign.js';
export {
  deleteFrogSchedulePlacement,
  saveFrogScheduleAxis,
  upsertFrogSchedulePlacement,
} from './frog/schedule-commands.js';
export {
  assertPlacementMinutePair,
  mapPlacementMinutesFromDbRow,
  parsePlacementMinuteFields,
  type OptionalNullableInt,
} from './frog/placement-minutes.js';
export {
  collectFrogAssignedDates,
  isFrogAssignedOn,
} from './frog/assigned-dates.js';
export {
  AXIS_SETTING_KEY,
  normalizeBreaks,
  SCHEDULE_LOGICAL_END_MAX_MINUTES,
  snapHourMinutes,
  ymdForWeekday,
} from './frog/schedule-axis.js';

export type { CalendarTaskRow } from './calendar-row.js';
export {
  isTaskActiveStatus,
  isTaskShelvedStatus,
  isTaskTerminalStatus,
} from './task-status.js';
export {
  isStandaloneTodoInTasksPageList,
  isStandaloneTodoVisibleOnDay,
  isTaskRepeatDueOnLogicalDay,
  parseTaskRepeatSchedule,
  sortStandaloneTodos,
  taskHasRepeatingSchedule,
  type TaskRepeatSchedule,
} from './task-repeat.js';
