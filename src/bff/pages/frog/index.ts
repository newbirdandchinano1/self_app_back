/**
 * 青蛙页 BFF barrel：只读候选 / 周日程。
 * 写命令请直连 `domains/tasks/frog`（禁止本 barrel re-export 写路径）。
 */
export { FrogAssignError, FrogScheduleError } from '../../../domains/tasks/frog/errors.js';
export type {
  FrogAssignInput,
  FrogAssignResult,
  FrogCandidateItem,
  FrogCandidatesResult,
  FrogSubjectKind,
  ScheduleBreak,
} from '../../../domains/tasks/frog/types.js';
export { getFrogCandidates } from './candidates.js';
export { getFrogScheduleWeek, ymdForWeekday } from './schedule-queries.js';
