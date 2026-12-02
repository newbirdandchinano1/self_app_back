/**
 * 青蛙完成事件内存聚合（阶段 2.G）。
 * BFF 只读：无写副作用。
 */
import {
  compareTaskAuditDatetime,
} from '../../../utils/logical-day.js';
import { isValidYmd } from '../../../utils/ymd.js';

function normalizeAction(raw: unknown): string {
  return String(raw ?? '').trim();
}

/** 与日历聚合一致：取 YYYY-MM-DD，兼容误写入的 datetime / ISO 前缀 */
function normalizeAssignedYmd(raw: unknown): string {
  const ymd = String(raw ?? '')
    .trim()
    .slice(0, 10);
  return isValidYmd(ymd) ? ymd : '';
}

type FrogLatest = {
  id: string;
  task_id: string;
  action: string;
  created_at: string;
  task_title: string;
};

/**
 * 青蛙净完成：按 (task_id, assigned_ymd) 取最新事件；
 * 此处 task_id 可能是 tasks.id，也可能是 projects.id（项目青蛙）。
 * task_id 为空时退化为 (id, assigned_ymd)。仅最新为 completed 计入。
 * 禁止要求主体必须存在于 tasks。
 */
export function aggregateFrogEvents(
  events: Record<string, unknown>[],
  startYmd: string,
  endYmd: string,
): {
  countsByDay: Record<string, number>;
  latestByKey: Map<string, FrogLatest>;
  taskIdsByDay: Map<string, Set<string>>;
} {
  const latestByKey = new Map<string, FrogLatest>();
  for (const event of events) {
    const assignedYmd = normalizeAssignedYmd(event.assigned_ymd);
    if (!assignedYmd) continue;

    const eventId = String(event.id ?? '').trim();
    const taskIdRaw = String(event.task_id ?? '').trim();
    // 无 task_id 时用事件 id 分组，避免整行被丢弃
    const groupId = taskIdRaw || eventId;
    if (!groupId) continue;

    const createdAt = String(event.created_at ?? '');
    const key = `${groupId}\0${assignedYmd}`;
    const candidate: FrogLatest = {
      id: eventId,
      task_id: groupId,
      action: normalizeAction(event.action),
      created_at: createdAt,
      task_title: String(event.task_title ?? '').trim(),
    };
    const existing = latestByKey.get(key);
    if (!existing) {
      latestByKey.set(key, candidate);
      continue;
    }
    const cmp = compareTaskAuditDatetime(candidate.created_at, existing.created_at);
    if (cmp > 0 || (cmp === 0 && candidate.id > existing.id)) {
      latestByKey.set(key, candidate);
    }
  }

  const countsByDay: Record<string, number> = {};
  const taskIdsByDay = new Map<string, Set<string>>();
  for (const [key, latest] of latestByKey) {
    if (latest.action !== 'completed') continue;
    const [taskId, assignedYmd] = key.split('\0');
    if (!taskId || !assignedYmd) continue;
    if (assignedYmd < startYmd || assignedYmd > endYmd) continue;
    countsByDay[assignedYmd] = (countsByDay[assignedYmd] ?? 0) + 1;
    const bucket = taskIdsByDay.get(assignedYmd) ?? new Set<string>();
    bucket.add(taskId);
    taskIdsByDay.set(assignedYmd, bucket);
  }

  return { countsByDay, latestByKey, taskIdsByDay };
}

export type { FrogLatest };
