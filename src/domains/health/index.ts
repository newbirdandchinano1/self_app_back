/**
 * 健康摄入域对外 barrel（阶段 2.G）。
 * 符号名与原 services/health.ts 对齐；routes 可继续 import `../health.js` 兼容层。
 */
export { HealthError } from './errors.js';
export type { HealthDailyTargetRow, HealthIntakeRow } from './errors.js';

export {
  createIntake,
  deleteIntake,
  updateIntake,
  type CreateIntakeInput,
  type UpdateIntakeInput,
} from './intake-commands.js';

export {
  getDayHealthMetrics,
  getDayTargets,
  getIntake,
  listIntakesByDay,
  listRecentIntakes,
} from './queries.js';

export {
  DEFAULT_INTAKE_TARGETS,
  readGlobalIntakeTargetsSetting,
} from './shared.js';

export {
  upsertIntakeTargets,
  type UpsertIntakeTargetsInput,
} from './targets-commands.js';

export { runHealthAiSupplementNudge } from './ai-supplement-nudge.js';
export { startHealthAiSupplementNudgeScheduler } from './ai-supplement-nudge-scheduler.js';
