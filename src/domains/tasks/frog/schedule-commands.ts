import type { ResultSetHeader } from 'mysql2';
import { db } from '../../../db/index.js';
import {
  appendChangeLog,
  withSyncTransaction,
} from '../../../platform/sync/sync-change-log.js';
import { deleteLiveWithRevision, stampLiveUpsert } from '../../../platform/sync/sync-revision.js';
import { assignOrUnassignFrog } from './assign.js';
import { FrogScheduleError } from './errors.js';
import {
  assertPlacementMinutePair,
  type OptionalNullableInt,
} from './placement-minutes.js';
import {
  AXIS_SETTING_KEY,
  normalizeBreaks,
  SCHEDULE_LOGICAL_END_MAX_MINUTES,
  snapHourMinutes,
  ymdForWeekday,
} from './schedule-axis.js';
import type { FrogAssignResult, ScheduleBreak } from './types.js';

const YMD_RE = /^\d{4}-\d{2}-\d{2}$/;

// sync-helper-escape: axis / placement 写路径含 stamp + change log
export async function saveFrogScheduleAxis(body: {
  startMinutes: number;
  endMinutes: number;
  slotHours: number;
  breaks?: ScheduleBreak[];
  updatedAt?: string;
}) {
  const startMinutes = snapHourMinutes(Number(body.startMinutes), false);
  const endRaw = Number(body.endMinutes);
  const endMinutes = snapHourMinutes(endRaw, true, endRaw > 24 * 60);
  const slotHours = Number(body.slotHours);
  if (![1, 2, 3, 4].includes(slotHours)) {
    throw new FrogScheduleError('格宽仅允许 1–4 小时');
  }
  if (!(endMinutes > startMinutes)) {
    throw new FrogScheduleError('日结束时间必须晚于日开始时间');
  }
  if (endMinutes > SCHEDULE_LOGICAL_END_MAX_MINUTES) {
    throw new FrogScheduleError('日结束时间超出逻辑日范围');
  }
  if (endMinutes - startMinutes < slotHours * 60) {
    throw new FrogScheduleError(`日时间范围至少需要容纳 1 个 ${slotHours} 小时格子`);
  }
  const breaks = normalizeBreaks(body.breaks, startMinutes, endMinutes);
  const payload = JSON.stringify({
    startMinutes,
    endMinutes,
    slotHours,
    breaks,
    updatedAt: body.updatedAt || new Date().toISOString(),
  });
  const now = new Date().toISOString();
  await db.query<ResultSetHeader>(
    `INSERT INTO app_settings (\`key\`, value_json, updated_at, sync_status)
     VALUES (?, ?, ?, 'synced')
     ON DUPLICATE KEY UPDATE value_json = VALUES(value_json), updated_at = VALUES(updated_at), sync_status = 'synced'`,
    [AXIS_SETTING_KEY, payload, now],
  );
  return { startMinutes, endMinutes, slotHours, breaks, updatedAt: now };
}

export async function upsertFrogSchedulePlacement(body: {
  id: string;
  weekStartYmd: string;
  weekday: number;
  startSlotIndex: number | null;
  spanSlots: number;
  subjectKind: 'task' | 'project';
  subjectId: string;
  orphaned?: number;
  /** 未传（present=false）→ UPDATE 不覆盖库内分钟；INSERT 写 NULL */
  startMinutes?: OptionalNullableInt;
  endMinutes?: OptionalNullableInt;
  allDay?: OptionalNullableInt;
  createdAt?: string;
  updatedAt?: string;
  deviceId?: string | null;
  mutationId?: string | null;
  expectedRev?: number | null;
  /**
   * Agent / 一键入格：写入占用后同步指派青蛙（对齐 App placeFrogOnSchedule）。
   * 缺省 false，保持纯 placement CRUD 语义。
   */
  alsoAssignFrog?: boolean;
  /** 指派逻辑日；缺省由 weekStartYmd + weekday 推导 */
  assignYmd?: string | null;
}) {
  if (!body.id || !YMD_RE.test(body.weekStartYmd)) {
    throw new FrogScheduleError('placement 参数无效');
  }
  const startTouch = body.startMinutes?.present === true;
  const endTouch = body.endMinutes?.present === true;
  const allDayTouch = body.allDay?.present === true;
  const startMinutes = startTouch ? (body.startMinutes?.value ?? null) : null;
  const endMinutes = endTouch ? (body.endMinutes?.value ?? null) : null;
  const allDay = allDayTouch ? (body.allDay?.value ?? null) : null;
  try {
    if (startTouch && endTouch) {
      assertPlacementMinutePair(startMinutes, endMinutes);
    }
  } catch (err) {
    throw new FrogScheduleError(err instanceof Error ? err.message : '分钟区间无效');
  }

  const now = new Date().toISOString();
  const updatedAt = body.updatedAt || now;
  await withSyncTransaction(async (conn) => {
    await conn.query<ResultSetHeader>(
      `INSERT INTO schedule_placements (
        id, week_start_ymd, weekday, start_slot_index, span_slots,
        start_minutes, end_minutes, all_day,
        subject_kind, subject_id, orphaned, created_at, updated_at, sync_status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'synced')
      ON DUPLICATE KEY UPDATE
        week_start_ymd = VALUES(week_start_ymd),
        weekday = VALUES(weekday),
        start_slot_index = VALUES(start_slot_index),
        span_slots = VALUES(span_slots),
        start_minutes = IF(? = 1, VALUES(start_minutes), start_minutes),
        end_minutes = IF(? = 1, VALUES(end_minutes), end_minutes),
        all_day = IF(? = 1, VALUES(all_day), all_day),
        subject_kind = VALUES(subject_kind),
        subject_id = VALUES(subject_id),
        orphaned = VALUES(orphaned),
        updated_at = VALUES(updated_at),
        sync_status = 'synced'`,
      [
        body.id,
        body.weekStartYmd,
        body.weekday,
        body.startSlotIndex,
        Math.max(1, body.spanSlots || 1),
        startMinutes,
        endMinutes,
        allDay,
        body.subjectKind,
        body.subjectId,
        body.orphaned ? 1 : 0,
        body.createdAt || now,
        updatedAt,
        startTouch ? 1 : 0,
        endTouch ? 1 : 0,
        allDayTouch ? 1 : 0,
      ],
    );
    const stamp = await stampLiveUpsert(conn, 'schedule_placements', body.id, {
      mode: 'upsert',
      mutationId: body.mutationId,
      expectedRev: body.expectedRev,
    });
    await appendChangeLog(conn, [
      {
        tableName: 'schedule_placements',
        recordPk: body.id,
        op: 'upsert',
        updatedAt,
        deviceId: body.deviceId,
        serverRev: stamp.serverRev,
        mutationId: stamp.mutationId,
      },
    ]);
  });

  let frogAssign: FrogAssignResult | null = null;
  if (body.alsoAssignFrog && body.subjectId && !(body.orphaned ? 1 : 0)) {
    const assignYmd =
      String(body.assignYmd ?? '').trim() || ymdForWeekday(body.weekStartYmd, body.weekday);
    frogAssign = await assignOrUnassignFrog({
      kind: body.subjectKind,
      id: body.subjectId,
      assignYmd,
      action: 'assign',
      deviceId: body.deviceId,
      mutationId: body.mutationId,
    });
  }

  return { id: body.id, frogAssign };
}

export async function deleteFrogSchedulePlacement(
  id: string,
  options: {
    deviceId?: string | null;
    mutationId?: string | null;
    expectedRev?: number | null;
  } = {},
) {
  if (!id) throw new FrogScheduleError('id 无效');
  await withSyncTransaction(async (conn) => {
    const del = await deleteLiveWithRevision(conn, 'schedule_placements', id, {
      mutationId: options.mutationId,
      expectedRev: options.expectedRev,
    });
    if (del.kind === 'already_gone') return;
    await appendChangeLog(conn, [
      {
        tableName: 'schedule_placements',
        recordPk: id,
        op: 'delete',
        deviceId: options.deviceId,
        serverRev: del.serverRev,
        mutationId: del.mutationId,
      },
    ]);
  });
  return { id };
}
