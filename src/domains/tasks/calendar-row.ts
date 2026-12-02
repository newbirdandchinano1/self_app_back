/**
 * 日历/待办读模型行（阶段 6：从 bff/calendar/types 上移，供域与 BFF 共用）。
 */
export type CalendarTaskRow = {
  id: string;
  project_id: string | null;
  parent_task_id: string | null;
  title: string;
  status: string;
  priority: number;
  due_date: string | null;
  completed_at: string | null;
  created_at: string;
  updated_at: string;
  extra_data: string | null;
  frog_assigned_on?: string | null;
};
