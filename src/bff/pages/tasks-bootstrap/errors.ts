/** 任务页 bootstrap 错误与版本常量 */

export const TASKS_PAGE_FILTERS_VERSION = 'tasks-page-v1';

/** 阶段 B1：危险大 bootstrap 拒绝 / 迁移提示 */
export class TasksBootstrapError extends Error {
  constructor(
    message: string,
    public status = 410,
  ) {
    super(message);
    this.name = 'TasksBootstrapError';
  }
}
