import type { ResultSetHeader, RowDataPacket } from 'mysql2';
import { db } from '../../db/index.js';
import {
  formatMySQLWallClockDateTime,
  formatRecordDateTimesForApi,
  parseYmd,
} from '../../utils/logical-day.js';
import { HealthError, type HealthDailyTargetRow, type HealthIntakeRow } from './errors.js';

export function asTrimmedString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

export function parseNonNegNumber(value: unknown, field: string, fallback = 0): number {
  if (value == null || value === '') return fallback;
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n) || n < 0) {
    throw new HealthError(`${field} 必须是非负数字`);
  }
  return n;
}

export function requireDayYmd(raw: unknown, fieldName = 'date'): string {
  const text = asTrimmedString(raw);
  if (!text) throw new HealthError(`请传 ${fieldName}（YYYY-MM-DD）`);
  if (!parseYmd(text)) throw new HealthError(`${fieldName} 格式须为 YYYY-MM-DD`);
  return text;
}

export function nowShanghaiMysql(): string {
  return formatMySQLWallClockDateTime(new Date());
}

export function formatIntake(row: HealthIntakeRow) {
  return formatRecordDateTimesForApi(
    {
      id: row.id,
      hydration: Number(row.hydration ?? 0),
      protein: Number(row.protein ?? 0),
      sodium: Number(row.sodium ?? 0),
      carbohydrate: Number(row.carbohydrate ?? 0),
      calories: Number(row.calories ?? 0),
      record_date: row.record_date,
      quick_add_key: row.quick_add_key,
      source_image_uri: row.source_image_uri,
      intake_display_title: row.intake_display_title,
      intake_ai_comment: row.intake_ai_comment,
      created_at: row.created_at,
      updated_at: row.updated_at,
      sync_status: row.sync_status,
    },
    'health_records',
  );
}

export function formatTarget(row: HealthDailyTargetRow) {
  return {
    id: row.id,
    day_ymd: row.day_ymd,
    target_hydration: Number(row.target_hydration ?? 0),
    target_protein: Number(row.target_protein ?? 0),
    target_sodium: Number(row.target_sodium ?? 0),
    target_carbohydrate: Number(row.target_carbohydrate ?? 0),
    target_calories: Number(row.target_calories ?? 0),
    rationale_zh: row.rationale_zh,
    source: row.source,
    created_at: row.created_at,
    updated_at: row.updated_at,
    sync_status: row.sync_status,
  };
}

export async function getDailyTarget(dayYmd: string): Promise<HealthDailyTargetRow | null> {
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT id, day_ymd,
            target_hydration, target_protein, target_sodium, target_carbohydrate, target_calories,
            rationale_zh, source, created_at, updated_at, sync_status
     FROM health_daily_targets
     WHERE day_ymd = ?
     LIMIT 1`,
    [dayYmd],
  );
  return (rows[0] as HealthDailyTargetRow | undefined) ?? null;
}

/** 与 App `AppSettingKey.globalIntakeTargets` / `global-intake-targets.ts` 对齐 */
export const GLOBAL_INTAKE_TARGETS_KEY = '@global_intake_targets_v1';

export const DEFAULT_INTAKE_TARGETS = {
  hydrationMl: 2500,
  proteinG: 80,
  carbohydrateG: 260,
  caloriesKcal: 2000,
} as const;

export type ResolvedIntakeTargets = {
  target_hydration: number;
  target_protein: number;
  target_sodium: number;
  target_carbohydrate: number;
  target_calories: number;
  source: string;
  rationale_zh: string | null;
};

function parseJsonValue(raw: unknown): unknown {
  if (raw == null) return null;
  if (typeof raw !== 'string') return raw;
  const text = raw.trim();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function coerceTargetNum(value: unknown, fallback: number): number {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return Math.round(value);
  }
  if (typeof value === 'string' && value.trim()) {
    const n = Number(value);
    if (Number.isFinite(n) && n >= 0) return Math.round(n);
  }
  return fallback;
}

export async function readGlobalIntakeTargetsSetting(): Promise<{
  hydrationMl: number;
  proteinG: number;
  carbohydrateG: number;
  caloriesKcal: number;
} | null> {
  const [rows] = await db.query<RowDataPacket[]>(
    'SELECT value_json FROM app_settings WHERE `key` = ? LIMIT 1',
    [GLOBAL_INTAKE_TARGETS_KEY],
  );
  const parsed = parseJsonValue(rows[0]?.value_json);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const o = parsed as Record<string, unknown>;
  return {
    hydrationMl: coerceTargetNum(o.hydrationMl, DEFAULT_INTAKE_TARGETS.hydrationMl),
    proteinG: coerceTargetNum(o.proteinG, DEFAULT_INTAKE_TARGETS.proteinG),
    carbohydrateG: coerceTargetNum(o.carbohydrateG, DEFAULT_INTAKE_TARGETS.carbohydrateG),
    caloriesKcal: coerceTargetNum(
      o.caloriesKcal !== undefined ? o.caloriesKcal : o.sodiumMg,
      DEFAULT_INTAKE_TARGETS.caloriesKcal,
    ),
  };
}

export async function writeGlobalIntakeTargetsSetting(value: {
  hydrationMl: number;
  proteinG: number;
  carbohydrateG: number;
  caloriesKcal: number;
}): Promise<void> {
  const payload = JSON.stringify(value);
  const now = nowShanghaiMysql();
  await db.query<ResultSetHeader>(
    `INSERT INTO app_settings (\`key\`, value_json, updated_at, sync_status)
     VALUES (?, ?, ?, 'synced')
     ON DUPLICATE KEY UPDATE
       value_json = VALUES(value_json),
       updated_at = VALUES(updated_at),
       sync_status = 'synced'`,
    [GLOBAL_INTAKE_TARGETS_KEY, payload, now],
  );
}

/**
 * 日目标优先；否则回退 App 全局键 `@global_intake_targets_v1`；再否则默认值。
 * 保证 Agent snapshot / metrics 的 gaps 始终可算。
 */
export async function resolveTargetsForDay(dayYmd: string): Promise<ResolvedIntakeTargets> {
  const day = await getDailyTarget(dayYmd);
  if (day) {
    return {
      target_hydration: Number(day.target_hydration ?? 0),
      target_protein: Number(day.target_protein ?? 0),
      target_sodium: Number(day.target_sodium ?? 0),
      target_carbohydrate: Number(day.target_carbohydrate ?? 0),
      target_calories: Number(day.target_calories ?? 0),
      source: day.source || 'manual',
      rationale_zh: day.rationale_zh,
    };
  }

  const global = await readGlobalIntakeTargetsSetting();
  if (global) {
    return {
      target_hydration: global.hydrationMl,
      target_protein: global.proteinG,
      target_sodium: 0,
      target_carbohydrate: global.carbohydrateG,
      target_calories: global.caloriesKcal,
      source: 'global_settings',
      rationale_zh: null,
    };
  }

  return {
    target_hydration: DEFAULT_INTAKE_TARGETS.hydrationMl,
    target_protein: DEFAULT_INTAKE_TARGETS.proteinG,
    target_sodium: 0,
    target_carbohydrate: DEFAULT_INTAKE_TARGETS.carbohydrateG,
    target_calories: DEFAULT_INTAKE_TARGETS.caloriesKcal,
    source: 'default',
    rationale_zh: null,
  };
}

export function dayTargetId(dayYmd: string): string {
  return `hdt_${dayYmd.replace(/-/g, '')}`;
}
