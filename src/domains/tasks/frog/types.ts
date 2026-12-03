export type FrogSubjectKind = 'task' | 'project';

export type FrogAssignInput = {
  kind: FrogSubjectKind;
  id: string;
  assignYmd: string;
  action?: 'assign' | 'unassign';
  deviceId?: string | null;
  mutationId?: string | null;
  expectedRev?: number | null;
};

export type FrogAssignResult = {
  kind: FrogSubjectKind;
  id: string;
  assignYmd: string;
  action: 'assign' | 'unassign';
  extra_data: string | null;
  assignedDates: string[];
  updated_at: string;
  /** 事务内 stamp 后的版本；客户端以此确认后端已落库 */
  server_rev: number;
  /** 恒 true：HTTP code=0 且本字段存在才算指派成功 */
  persisted: true;
};

export type FrogCandidateItem = {
  kind: 'task' | 'project';
  id: string;
  title: string;
  priority: number;
  dueDate: string | null;
  acceptanceCriteria: string;
  rewardPoints: number;
  projectId: string | null;
  projectName: string | null;
  /** @deprecated 任务侧标签已下线；恒为空，兼容旧客户端 */
  tagNames: string[];
  /** @deprecated 任务侧标签已下线；恒为空，兼容旧客户端 */
  tags: { name: string; color: string }[];
  /** 相对逻辑今日是否已过期（截止/日程结束日） */
  isOverdue: boolean;
  alreadyAssigned: boolean;
  /** 有未完成子任务时不可指派 */
  blockedReason: string | null;
};

export type FrogCandidatesResult = {
  assignYmd: string;
  logicalToday: string;
  items: FrogCandidateItem[];
  meta: {
    filtersVersion: string;
    count: number;
  };
};

export type ScheduleBreak = {
  startMinutes: number;
  endMinutes: number;
  label: string;
};
