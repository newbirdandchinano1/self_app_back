/** 任务状态口径（与日历聚合 / 待办可见性对齐） */
export function isTaskTerminalStatus(status: string): boolean {
  return status === 'done' || status === 'cancelled';
}

export function isTaskShelvedStatus(status: string): boolean {
  return status === 'shelved';
}

export function isTaskActiveStatus(status: string): boolean {
  return !isTaskTerminalStatus(status) && !isTaskShelvedStatus(status);
}
