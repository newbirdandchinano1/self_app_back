/**
 * 编辑任务页专用部分更新：只 SET 请求里出现的白名单字段，禁止整行覆写。
 * App edit-task 走 PATCH /pages/tasks/item/:id，不经通用 /data/tasks。
 */
import type { ResultSetHeader } from 'mysql2';
import { db } from '../../db/index.js';
import { getRecord, getTableMeta } from '../../platform/crud/crud.js';
import {
  appendChangeLog,
  withSyncTransaction,
  type ChangeLogEvent,
  type SyncWriteOptions,
} from '../../platform/sync/sync-change-log.js';
import {
  stampLiveUpsert,
  throwTombstoneConflict,
} from '../../platform/sync/sync-revision.js';
import { formatMySQLWallClockDateTime } from '../../utils/logical-day.js';
import { clampEisenhowerPriority, inheritTaskPriorityFromProject } from './priority.js';
import { isTaskShelvedStatus } from './task-status.js';

export class TaskEditError extends Error {
  constructor(
    message: string,
    public status = 400,
    public code?: string,
  ) {
    super(message);
    this.name = 'TaskEditError';
  }
}

const PATCHABLE_KEYS = [
  'title',
  'description',
  'note',
  'status',
  'priority',
  'due_date',
  'completed_at',
  'extra_data',
] as const;

type PatchableKey = (typeof PATCHABLE_KEYS)[number];

const ALLOWED_STATUS = new Set([
  'todo',
  'doing',
  'done',
  'blocked',
  'cancelled',
  'shelved',
]);

function quoteIdent(name: string): string {
  return `\`${String(name).replace(/`/g, '``')}\``;
}

function hasOwn(obj: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function asNullableString(value: unknown): string | null {
  if (value == null) return null;
  const s = String(value).trim();
  return s ? s : null;
}

function normalizePatch(
  body: Record<string, unknown>,
  columns: Set<string>,
): Partial<Record<PatchableKey, unknown>> {
  const out: Partial<Record<PatchableKey, unknown>> = {};
  for (const key of PATCHABLE_KEYS) {
    if (!hasOwn(body, key) || !columns.has(key)) continue;
    out[key] = body[key];
  }
  return out;
}

/**
 * 部分更新单条任务。body 里未出现的列保持原值。
 * 空 patch（无任何可写字段）→ 直接返回当前行，不抬 rev。
 */
export async function patchEditTask(
  taskId: string,
  body: Record<string, unknown>,
  options: SyncWriteOptions = {},
): Promise<Record<string, unknown>> {
  const id = String(taskId ?? '').trim();
  if (!id) throw new TaskEditError('taskId 必填', 400, 'missing_task_id');

  const meta = await getTableMeta('tasks');
  const columns = new Set(meta.columns);
  const patch = normalizePatch(body ?? {}, columns);
  const keys = Object.keys(patch) as PatchableKey[];

  const existing = await getRecord('tasks', id);
  if (!existing) {
    throw await throwTombstoneConflict(db, 'tasks', id);
  }

  if (keys.length === 0) {
    return existing;
  }

  if (hasOwn(patch, 'title')) {
    const title = asNullableString(patch.title);
    if (!title) throw new TaskEditError('任务名称不能为空', 400, 'empty_title');
    if ([...title].length > 200) throw new TaskEditError('任务名称过长', 400, 'title_too_long');
    patch.title = title;
  }

  if (hasOwn(patch, 'status')) {
    const status = String(patch.status ?? '').trim();
    if (!ALLOWED_STATUS.has(status)) {
      throw new TaskEditError('非法任务状态', 400, 'invalid_status');
    }
    patch.status = status;
  }

  if (hasOwn(patch, 'priority')) {
    patch.priority = clampEisenhowerPriority(patch.priority);
  }

  if (hasOwn(patch, 'description')) {
    patch.description = asNullableString(patch.description);
  }
  if (hasOwn(patch, 'note')) {
    patch.note = asNullableString(patch.note);
  }
  if (hasOwn(patch, 'due_date')) {
    patch.due_date = asNullableString(patch.due_date);
  }
  if (hasOwn(patch, 'completed_at')) {
    patch.completed_at = asNullableString(patch.completed_at);
  }
  if (hasOwn(patch, 'extra_data')) {
    const raw = patch.extra_data;
    if (raw == null || raw === '') {
      patch.extra_data = null;
    } else if (typeof raw === 'string') {
      patch.extra_data = raw;
    } else if (typeof raw === 'object') {
      patch.extra_data = JSON.stringify(raw);
    } else {
      throw new TaskEditError('extra_data 格式无效', 400, 'invalid_extra');
    }
  }

  // 挂项目时仍继承项目优先级（与通用 CRUD 口径一致）
  const existingProjectId =
    existing.project_id == null || existing.project_id === ''
      ? null
      : String(existing.project_id);
  await inheritTaskPriorityFromProject(patch as Record<string, unknown>, existingProjectId);

  // 未显式传 completed_at 时：进入 done 补时间；离开 done / 搁置 / 取消则清空
  if (hasOwn(patch, 'status') && !hasOwn(patch, 'completed_at') && columns.has('completed_at')) {
    const nextStatus = String(patch.status);
    if (nextStatus === 'done') {
      patch.completed_at =
        asNullableString(existing.completed_at) || formatMySQLWallClockDateTime(new Date());
    } else if (
      nextStatus === 'cancelled' ||
      isTaskShelvedStatus(nextStatus) ||
      String(existing.status) === 'done'
    ) {
      patch.completed_at = null;
    }
  }

  const now = formatMySQLWallClockDateTime(new Date());
  const setKeys = Object.keys(patch) as PatchableKey[];
  const sets = [
    ...setKeys.map((k) => `${quoteIdent(k)} = ?`),
    `${quoteIdent('updated_at')} = ?`,
  ];
  if (columns.has('sync_status')) {
    sets.push(`${quoteIdent('sync_status')} = 'synced'`);
  }
  const values = [...setKeys.map((k) => patch[k]), now, id];

  await withSyncTransaction(async (conn) => {
    const [result] = await conn.query<ResultSetHeader>(
      `UPDATE tasks SET ${sets.join(', ')} WHERE ${quoteIdent(meta.primaryKey)} = ?`,
      values,
    );
    if (result.affectedRows === 0) {
      throw await throwTombstoneConflict(conn, 'tasks', id);
    }
    const stamp = await stampLiveUpsert(conn, 'tasks', id, {
      mode: 'update',
      mutationId: options.mutationId,
      expectedRev: options.expectedRev,
    });
    const events: ChangeLogEvent[] = [
      {
        tableName: 'tasks',
        recordPk: id,
        op: 'upsert',
        updatedAt: now,
        deviceId: options.deviceId,
        serverRev: stamp.serverRev,
        mutationId: stamp.mutationId,
      },
    ];
    await appendChangeLog(conn, events);
  });

  const row = await getRecord('tasks', id);
  if (!row) throw new TaskEditError('更新失败', 500, 'update_failed');
  return row;
}

/** 供路由解析：仅透传白名单字段（其余忽略） */
export function pickEditTaskPatchBody(body: unknown): Record<string, unknown> {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return {};
  const src = body as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key of PATCHABLE_KEYS) {
    if (hasOwn(src, key)) out[key] = src[key];
  }
  // OCC 字段留给 syncWriteOptionsFromReq；此处不剥，避免丢 body 引用
  return out;
}
