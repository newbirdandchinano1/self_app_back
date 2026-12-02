import type { ResultSetHeader, RowDataPacket } from 'mysql2';
import { formatLocalYmdFromDate } from '../../utils/logical-day.js';
import {
  appendChangeLog,
  withSyncTransaction,
  type SyncWriteOptions,
} from '../../platform/sync/sync-change-log.js';
import { stampLiveUpsert } from '../../platform/sync/sync-revision.js';
import {
  asTrimmedString,
  dayTargetId,
  DEFAULT_INTAKE_TARGETS,
  nowShanghaiMysql,
  parseNonNegNumber,
  readGlobalIntakeTargetsSetting,
  requireDayYmd,
  writeGlobalIntakeTargetsSetting,
} from './shared.js';

export type UpsertIntakeTargetsInput = {
  date?: unknown;
  hydration?: unknown;
  hydration_ml?: unknown;
  hydrationMl?: unknown;
  protein?: unknown;
  protein_g?: unknown;
  proteinG?: unknown;
  carbohydrate?: unknown;
  carbohydrate_g?: unknown;
  carbohydrateG?: unknown;
  calories?: unknown;
  calories_kcal?: unknown;
  caloriesKcal?: unknown;
  rationale_zh?: unknown;
  source?: unknown;
};

// sync-helper-escape: 日目标 upsert 含 stamp + change log，事务边界保留在本文件
/**
 * 写入全局四项目标（app_settings）并 upsert 指定日（默认今日）的 health_daily_targets。
 * 对齐 App `commit_intake_targets` / Agent snapshot。
 */
export async function upsertIntakeTargets(
  input: UpsertIntakeTargetsInput,
  options?: SyncWriteOptions,
) {
  const dayYmd = input.date != null && asTrimmedString(input.date)
    ? requireDayYmd(input.date)
    : formatLocalYmdFromDate(new Date());

  const current =
    (await readGlobalIntakeTargetsSetting()) ?? {
      hydrationMl: DEFAULT_INTAKE_TARGETS.hydrationMl,
      proteinG: DEFAULT_INTAKE_TARGETS.proteinG,
      carbohydrateG: DEFAULT_INTAKE_TARGETS.carbohydrateG,
      caloriesKcal: DEFAULT_INTAKE_TARGETS.caloriesKcal,
    };

  const pick = (...keys: unknown[]): number | null => {
    for (const k of keys) {
      if (k == null || k === '') continue;
      return parseNonNegNumber(k, 'target');
    }
    return null;
  };

  const hydration =
    pick(input.hydration_ml, input.hydrationMl, input.hydration) ?? current.hydrationMl;
  const protein = pick(input.protein_g, input.proteinG, input.protein) ?? current.proteinG;
  const carbohydrate =
    pick(input.carbohydrate_g, input.carbohydrateG, input.carbohydrate) ??
    current.carbohydrateG;
  const calories =
    pick(input.calories_kcal, input.caloriesKcal, input.calories) ?? current.caloriesKcal;

  const sourceRaw = asTrimmedString(input.source) || 'manual';
  const source = sourceRaw.slice(0, 32);
  const rationale =
    input.rationale_zh == null || input.rationale_zh === ''
      ? null
      : asTrimmedString(input.rationale_zh) || null;

  const globalPayload = {
    hydrationMl: hydration,
    proteinG: protein,
    carbohydrateG: carbohydrate,
    caloriesKcal: calories,
  };
  await writeGlobalIntakeTargetsSetting(globalPayload);

  const now = nowShanghaiMysql();
  const id = dayTargetId(dayYmd);

  await withSyncTransaction(async (conn) => {
    const [existing] = await conn.query<RowDataPacket[]>(
      `SELECT id FROM health_daily_targets WHERE day_ymd = ? LIMIT 1`,
      [dayYmd],
    );
    const prev = existing[0];
    const rowId = prev ? String(prev.id) : id;

    if (prev) {
      await conn.query<ResultSetHeader>(
        `UPDATE health_daily_targets
         SET target_hydration = ?, target_protein = ?, target_sodium = 0,
             target_carbohydrate = ?, target_calories = ?,
             rationale_zh = ?, source = ?, updated_at = ?, sync_status = 'synced'
         WHERE day_ymd = ?`,
        [hydration, protein, carbohydrate, calories, rationale, source, now, dayYmd],
      );
      const stamp = await stampLiveUpsert(conn, 'health_daily_targets', rowId, {
        mode: 'update',
        mutationId: options?.mutationId,
        skipOcc: true,
      });
      await appendChangeLog(conn, [
        {
          tableName: 'health_daily_targets',
          recordPk: rowId,
          op: 'upsert',
          updatedAt: now,
          deviceId: options?.deviceId,
          serverRev: stamp.serverRev,
          mutationId: stamp.mutationId,
        },
      ]);
    } else {
      await conn.query<ResultSetHeader>(
        `INSERT INTO health_daily_targets (
           id, day_ymd, target_hydration, target_protein, target_sodium,
           target_carbohydrate, target_calories, rationale_zh, source,
           created_at, updated_at, sync_status
         ) VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, 'synced')`,
        [
          rowId,
          dayYmd,
          hydration,
          protein,
          carbohydrate,
          calories,
          rationale,
          source,
          now,
          now,
        ],
      );
      const stamp = await stampLiveUpsert(conn, 'health_daily_targets', rowId, {
        mode: 'insert',
        mutationId: options?.mutationId,
      });
      await appendChangeLog(conn, [
        {
          tableName: 'health_daily_targets',
          recordPk: rowId,
          op: 'upsert',
          updatedAt: now,
          deviceId: options?.deviceId,
          serverRev: stamp.serverRev,
          mutationId: stamp.mutationId,
        },
      ]);
    }
  });

  return {
    day_ymd: dayYmd,
    global: globalPayload,
    targets: {
      target_hydration: hydration,
      target_protein: protein,
      target_sodium: 0,
      target_carbohydrate: carbohydrate,
      target_calories: calories,
      source,
      rationale_zh: rationale,
    },
  };
}
