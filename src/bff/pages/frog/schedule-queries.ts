import type { ResultSetHeader, RowDataPacket } from 'mysql2';
import { db } from '../../../db/index.js';
import {
  appendChangeLog,
  withSyncTransaction,
} from '../../../platform/sync/sync-change-log.js';
import { stampLiveUpsert } from '../../../platform/sync/sync-revision.js';
import {
  AXIS_SETTING_KEY,
  normalizeBreaks,
  SCHEDULE_LOGICAL_END_MAX_MINUTES,
  snapHourMinutes,
  ymdForWeekday,
} from '../../../domains/tasks/frog/schedule-axis.js';
import { mapPlacementMinutesFromDbRow } from '../../../domains/tasks/frog/placement-minutes.js';
import { FrogScheduleError } from '../../../domains/tasks/frog/errors.js';
import type { ScheduleBreak } from '../../../domains/tasks/frog/types.js';

export {
  AXIS_SETTING_KEY,
  normalizeBreaks,
  SCHEDULE_LOGICAL_END_MAX_MINUTES,
  snapHourMinutes,
  ymdForWeekday,
};

const YMD_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * @deprecated 阶段 4：热路径禁止 ensure 建表；结构由 migrations 011/030 覆盖。
 * 保留空实现以免旧 import 崩；请勿再调用。
 */
export async function ensureFrogScheduleSchema(): Promise<void> {
  /* no-op：runPendingMigrations 已负责 */
}

export type AxisRow = {
  startMinutes: number;
  endMinutes: number;
  slotHours: number;
  breaks: ScheduleBreak[];
  updatedAt?: string;
};


export function parseAxisJson(raw: unknown): AxisRow {
  const defaults = { startMinutes: 8 * 60, endMinutes: 22 * 60, slotHours: 2, breaks: [] as ScheduleBreak[] };
  if (raw == null) return defaults;
  try {
    const o = typeof raw === 'string' ? (JSON.parse(raw) as Record<string, unknown>) : (raw as Record<string, unknown>);
    const startMinutes = Number(o.startMinutes ?? defaults.startMinutes);
    const endMinutes = Number(o.endMinutes ?? defaults.endMinutes);
    const slotHours = Number(o.slotHours ?? defaults.slotHours);
    const start = Number.isFinite(startMinutes)
      ? snapHourMinutes(startMinutes, false)
      : defaults.startMinutes;
    const end = Number.isFinite(endMinutes)
      ? snapHourMinutes(endMinutes, true, endMinutes > 24 * 60)
      : defaults.endMinutes;
    return {
      startMinutes: start,
      endMinutes: end,
      slotHours: slotHours === 1 || slotHours === 2 || slotHours === 3 || slotHours === 4 ? slotHours : 2,
      breaks: normalizeBreaks(o.breaks, start, end),
      updatedAt: typeof o.updatedAt === 'string' ? o.updatedAt : undefined,
    };
  } catch {
    return defaults;
  }
}

export async function getGlobalAxis(): Promise<AxisRow> {
  const [rows] = await db.query<RowDataPacket[]>(
    'SELECT value_json FROM app_settings WHERE `key` = ? LIMIT 1',
    [AXIS_SETTING_KEY],
  );
  return parseAxisJson(rows[0]?.value_json);
}

async function getWeekSnapshot(weekStartYmd: string): Promise<AxisRow | null> {
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT start_minutes, end_minutes, slot_hours, breaks_json FROM schedule_week_axis_snapshot
     WHERE week_start_ymd = ? LIMIT 1`,
    [weekStartYmd],
  );
  const r = rows[0];
  if (!r) return null;
  const startMinutes = Number(r.start_minutes);
  const endMinutes = Number(r.end_minutes);
  let breaks: ScheduleBreak[] = [];
  try {
    breaks = normalizeBreaks(
      r.breaks_json ? JSON.parse(String(r.breaks_json)) : [],
      startMinutes,
      endMinutes,
    );
  } catch {
    breaks = [];
  }
  return {
    startMinutes,
    endMinutes,
    slotHours: Number(r.slot_hours),
    breaks,
  };
}

function mondayOf(ymd: string): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(y!, m! - 1, d!, 12, 0, 0);
  const day = dt.getDay();
  const diff = day === 0 ? -6 : 1 - day;
  dt.setDate(dt.getDate() + diff);
  const yy = dt.getFullYear();
  const mm = String(dt.getMonth() + 1).padStart(2, '0');
  const dd = String(dt.getDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

/**
 * 周一起算 + weekday(1=周一…7=周日) → YYYY-MM-DD
 */
export async function getFrogScheduleWeek(params: {
  weekStartYmd: string;
  logicalTodayYmd?: string;
}) {
  const weekStartYmd = params.weekStartYmd?.trim();
  if (!YMD_RE.test(weekStartYmd)) {
    throw new FrogScheduleError('weekStartYmd 无效');
  }

  const logicalToday = params.logicalTodayYmd && YMD_RE.test(params.logicalTodayYmd)
    ? params.logicalTodayYmd
    : new Date().toISOString().slice(0, 10);
  const thisMonday = mondayOf(logicalToday);
  const isHistorical = weekStartYmd < thisMonday;

  let axis = await getGlobalAxis();
  let fromSnapshot = false;
  if (isHistorical) {
    const snap = await getWeekSnapshot(weekStartYmd);
    if (snap) {
      axis = snap;
      fromSnapshot = true;
    } else {
      // sync-helper-escape: 历史周首次读取时惰性落快照（读路径附带写）
      const now = new Date().toISOString();
      await withSyncTransaction(async (conn) => {
        const [result] = await conn.query<ResultSetHeader>(
          `INSERT IGNORE INTO schedule_week_axis_snapshot
            (week_start_ymd, start_minutes, end_minutes, slot_hours, breaks_json, created_at, sync_status)
           VALUES (?, ?, ?, ?, ?, ?, 'synced')`,
          [
            weekStartYmd,
            axis.startMinutes,
            axis.endMinutes,
            axis.slotHours,
            JSON.stringify(axis.breaks ?? []),
            now,
          ],
        );
        if (result.affectedRows > 0) {
          const stamp = await stampLiveUpsert(conn, 'schedule_week_axis_snapshot', weekStartYmd, {
            mode: 'insert',
          });
          await appendChangeLog(conn, [
            {
              tableName: 'schedule_week_axis_snapshot',
              recordPk: weekStartYmd,
              op: 'upsert',
              updatedAt: now,
              hint: { reason: 'historical_axis_snapshot' },
              serverRev: stamp.serverRev,
              mutationId: stamp.mutationId,
            },
          ]);
        }
      });
      fromSnapshot = true;
    }
  }

  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT id, week_start_ymd, weekday, start_slot_index, span_slots,
            start_minutes, end_minutes, all_day,
            subject_kind, subject_id, orphaned, created_at, updated_at, sync_status
     FROM schedule_placements
     WHERE week_start_ymd = ? AND sync_status != 'pending_delete'
     ORDER BY weekday ASC, orphaned ASC, start_slot_index ASC`,
    [weekStartYmd],
  );

  return {
    weekStartYmd,
    axis: {
      startMinutes: axis.startMinutes,
      endMinutes: axis.endMinutes,
      slotHours: axis.slotHours,
      breaks: axis.breaks ?? [],
      fromSnapshot,
    },
    placements: rows.map((r) => {
      const mins = mapPlacementMinutesFromDbRow(r);
      return {
        id: String(r.id),
        weekStartYmd: String(r.week_start_ymd),
        weekday: Number(r.weekday),
        startSlotIndex: r.start_slot_index == null ? null : Number(r.start_slot_index),
        spanSlots: Number(r.span_slots) || 1,
        startMinutes: mins.startMinutes,
        endMinutes: mins.endMinutes,
        allDay: mins.allDay,
        subjectKind: r.subject_kind === 'project' ? 'project' : 'task',
        subjectId: String(r.subject_id),
        orphaned: Number(r.orphaned) ? 1 : 0,
      };
    }),
  };
}
