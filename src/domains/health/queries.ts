import type { RowDataPacket } from 'mysql2';
import { db } from '../../db/index.js';
import {
  addDaysToYmd,
  formatLocalYmdFromDate,
} from '../../utils/logical-day.js';
import { HealthError, type HealthIntakeRow } from './errors.js';
import {
  asTrimmedString,
  DEFAULT_INTAKE_TARGETS,
  formatIntake,
  formatTarget,
  getDailyTarget,
  readGlobalIntakeTargetsSetting,
  requireDayYmd,
  resolveTargetsForDay,
} from './shared.js';

/**
 * 某日健康指标：当日摄入合计 + 日目标（日表 → 全局设置 → 默认）。
 * 指标含水分、蛋白质、热量、碳水（并附带钠）。
 */
export async function getDayHealthMetrics(params: { date: unknown }) {
  const dayYmd = requireDayYmd(params.date);

  const [sumRows] = await db.query<RowDataPacket[]>(
    `SELECT
        COALESCE(SUM(hydration), 0) AS hydration,
        COALESCE(SUM(protein), 0) AS protein,
        COALESCE(SUM(sodium), 0) AS sodium,
        COALESCE(SUM(carbohydrate), 0) AS carbohydrate,
        COALESCE(SUM(calories), 0) AS calories,
        COUNT(*) AS intake_count
     FROM health_records
     WHERE LEFT(record_date, 10) = ?`,
    [dayYmd],
  );
  const sum = sumRows[0] ?? {};
  const target = await resolveTargetsForDay(dayYmd);

  const intake = {
    hydration: Number(sum.hydration ?? 0),
    protein: Number(sum.protein ?? 0),
    sodium: Number(sum.sodium ?? 0),
    carbohydrate: Number(sum.carbohydrate ?? 0),
    calories: Number(sum.calories ?? 0),
  };

  return {
    day_ymd: dayYmd,
    intake_count: Number(sum.intake_count ?? 0),
    intake,
    targets: {
      target_hydration: target.target_hydration,
      target_protein: target.target_protein,
      target_sodium: target.target_sodium,
      target_carbohydrate: target.target_carbohydrate,
      target_calories: target.target_calories,
      source: target.source,
      rationale_zh: target.rationale_zh,
    },
    /** 便于 APP 直接渲染进度条 */
    progress: {
      hydration: {
        current: intake.hydration,
        target: target.target_hydration,
      },
      protein: {
        current: intake.protein,
        target: target.target_protein,
      },
      carbohydrate: {
        current: intake.carbohydrate,
        target: target.target_carbohydrate,
      },
      calories: {
        current: intake.calories,
        target: target.target_calories,
      },
    },
  };
}

/** 某日摄入明细列表（按 record_date 升序） */
export async function listIntakesByDay(params: { date: unknown }) {
  const dayYmd = requireDayYmd(params.date);

  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT id, hydration, protein, sodium, carbohydrate, calories,
            record_date, quick_add_key, source_image_uri, intake_display_title, intake_ai_comment,
            created_at, updated_at, sync_status
     FROM health_records
     WHERE LEFT(record_date, 10) = ?
     ORDER BY record_date ASC, created_at ASC`,
    [dayYmd],
  );

  const items = (rows as HealthIntakeRow[]).map(formatIntake);
  return {
    day_ymd: dayYmd,
    items,
    total: items.length,
  };
}

/** 近 N 天摄入记录（含今天，按上海日历日） */
export async function listRecentIntakes(params: { days: number }) {
  const days = Math.trunc(params.days);
  if (![7, 30].includes(days)) {
    throw new HealthError('days 仅支持 7 或 30');
  }

  const endYmd = formatLocalYmdFromDate(new Date());
  const startYmd = addDaysToYmd(endYmd, -(days - 1));

  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT id, hydration, protein, sodium, carbohydrate, calories,
            record_date, quick_add_key, source_image_uri, intake_display_title, intake_ai_comment,
            created_at, updated_at, sync_status
     FROM health_records
     WHERE LEFT(record_date, 10) >= ?
       AND LEFT(record_date, 10) <= ?
     ORDER BY record_date DESC, created_at DESC`,
    [startYmd, endYmd],
  );

  const items = (rows as HealthIntakeRow[]).map(formatIntake);
  return {
    days,
    start_ymd: startYmd,
    end_ymd: endYmd,
    items,
    total: items.length,
  };
}

const INTAKE_SELECT = `SELECT id, hydration, protein, sodium, carbohydrate, calories,
            record_date, quick_add_key, source_image_uri, intake_display_title, intake_ai_comment,
            created_at, updated_at, sync_status
     FROM health_records`;

export async function getIntake(id: string) {
  const trimmed = asTrimmedString(id);
  if (!trimmed) throw new HealthError('缺少记录 id');
  const [rows] = await db.query<RowDataPacket[]>(`${INTAKE_SELECT} WHERE id = ? LIMIT 1`, [
    trimmed,
  ]);
  const row = rows[0] as HealthIntakeRow | undefined;
  if (!row) return null;
  return formatIntake(row);
}

/** 读取某日目标（日表 → 全局设置 → 默认）；缺省 date 为今日 */
export async function getDayTargets(params: { date?: unknown } = {}) {
  const dayYmd =
    params.date != null && asTrimmedString(params.date)
      ? requireDayYmd(params.date)
      : formatLocalYmdFromDate(new Date());
  const resolved = await resolveTargetsForDay(dayYmd);
  const dayRow = await getDailyTarget(dayYmd);
  const global = await readGlobalIntakeTargetsSetting();
  return {
    day_ymd: dayYmd,
    targets: {
      target_hydration: resolved.target_hydration,
      target_protein: resolved.target_protein,
      target_sodium: resolved.target_sodium,
      target_carbohydrate: resolved.target_carbohydrate,
      target_calories: resolved.target_calories,
      source: resolved.source,
      rationale_zh: resolved.rationale_zh,
    },
    day_row: dayRow ? formatTarget(dayRow) : null,
    global: global ?? {
      hydrationMl: DEFAULT_INTAKE_TARGETS.hydrationMl,
      proteinG: DEFAULT_INTAKE_TARGETS.proteinG,
      carbohydrateG: DEFAULT_INTAKE_TARGETS.carbohydrateG,
      caloriesKcal: DEFAULT_INTAKE_TARGETS.caloriesKcal,
    },
  };
}
