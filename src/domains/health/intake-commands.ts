import { randomUUID } from 'crypto';
import type { ResultSetHeader } from 'mysql2';
import { db } from '../../db/index.js';
import {
  normalizeDbDateTimeForTableStorage,
  parseYmd,
} from '../../utils/logical-day.js';
import {
  appendChangeLog,
  withSyncTransaction,
  type SyncWriteOptions,
} from '../../platform/sync/sync-change-log.js';
import { deleteLiveWithRevision, stampLiveUpsert, throwTombstoneConflict } from '../../platform/sync/sync-revision.js';
import { HealthError } from './errors.js';
import { getIntake } from './queries.js';
import {
  asTrimmedString,
  nowShanghaiMysql,
  parseNonNegNumber,
} from './shared.js';

export type CreateIntakeInput = {
  id?: unknown;
  hydration?: unknown;
  protein?: unknown;
  sodium?: unknown;
  carbohydrate?: unknown;
  calories?: unknown;
  record_date?: unknown;
  quick_add_key?: unknown;
  source_image_uri?: unknown;
  intake_display_title?: unknown;
  intake_ai_comment?: unknown;
};

// sync-helper-escape: intake 写路径含 stamp + change log，事务边界保留在本文件
/** 新增一条摄入记录 */
export async function createIntake(input: CreateIntakeInput, options?: SyncWriteOptions) {
  const id = asTrimmedString(input.id) || randomUUID();

  const hydration = parseNonNegNumber(input.hydration, 'hydration');
  const protein = parseNonNegNumber(input.protein, 'protein');
  const sodium = parseNonNegNumber(input.sodium, 'sodium');
  const carbohydrate = parseNonNegNumber(input.carbohydrate, 'carbohydrate');
  const calories = parseNonNegNumber(input.calories, 'calories');

  let recordDate = asTrimmedString(input.record_date);
  if (!recordDate) {
    recordDate = nowShanghaiMysql();
  } else if (parseYmd(recordDate)) {
    // 纯日期：补当天墙钟 12:00:00，便于排序与展示
    recordDate = `${recordDate} 12:00:00`;
  } else {
    const normalized = normalizeDbDateTimeForTableStorage('health_records', recordDate);
    if (!normalized) throw new HealthError('record_date 格式无效');
    recordDate = normalized;
  }

  const quickAddKey = asTrimmedString(input.quick_add_key) || null;
  const sourceImageUri = asTrimmedString(input.source_image_uri) || null;
  const title = asTrimmedString(input.intake_display_title) || null;
  const aiComment = asTrimmedString(input.intake_ai_comment) || null;

  const now = nowShanghaiMysql();

  try {
    await withSyncTransaction(async (conn) => {
      await conn.query<ResultSetHeader>(
        `INSERT INTO health_records (
           id, hydration, protein, sodium, carbohydrate, calories,
           record_date, quick_add_key, source_image_uri, intake_display_title, intake_ai_comment,
           created_at, updated_at, sync_status
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'synced')`,
        [
          id,
          hydration,
          protein,
          sodium,
          carbohydrate,
          calories,
          recordDate,
          quickAddKey,
          sourceImageUri,
          title,
          aiComment,
          now,
          now,
        ],
      );
      const stamp = await stampLiveUpsert(conn, 'health_records', id, {
        mode: 'insert',
        mutationId: options?.mutationId,
      });
      await appendChangeLog(conn, [
        {
          tableName: 'health_records',
          recordPk: id,
          op: 'upsert',
          updatedAt: now,
          deviceId: options?.deviceId,
          serverRev: stamp.serverRev,
          mutationId: stamp.mutationId,
        },
      ]);
    });
  } catch (err) {
    if ((err as { code?: string }).code === 'ER_DUP_ENTRY') {
      throw new HealthError('记录已存在（id 冲突）', 409);
    }
    throw err;
  }

  return getIntake(id);
}

export type UpdateIntakeInput = CreateIntakeInput;

// sync-helper-escape: intake 写路径含 stamp + change log，事务边界保留在本文件
/** 更新一条摄入记录（仅更新传入字段） */
export async function updateIntake(
  id: string,
  input: UpdateIntakeInput,
  options?: SyncWriteOptions,
) {
  const trimmed = asTrimmedString(id);
  if (!trimmed) throw new HealthError('缺少记录 id');

  const existing = await getIntake(trimmed);
  if (!existing) {
    throw await throwTombstoneConflict(db, 'health_records', trimmed);
  }

  const has = (key: keyof UpdateIntakeInput) => Object.prototype.hasOwnProperty.call(input, key);

  const hydration = has('hydration')
    ? parseNonNegNumber(input.hydration, 'hydration')
    : Number(existing.hydration ?? 0);
  const protein = has('protein')
    ? parseNonNegNumber(input.protein, 'protein')
    : Number(existing.protein ?? 0);
  const sodium = has('sodium')
    ? parseNonNegNumber(input.sodium, 'sodium')
    : Number(existing.sodium ?? 0);
  const carbohydrate = has('carbohydrate')
    ? parseNonNegNumber(input.carbohydrate, 'carbohydrate')
    : Number(existing.carbohydrate ?? 0);
  const calories = has('calories')
    ? parseNonNegNumber(input.calories, 'calories')
    : Number(existing.calories ?? 0);

  let recordDate = String(existing.record_date ?? '');
  if (has('record_date')) {
    const raw = asTrimmedString(input.record_date);
    if (!raw) throw new HealthError('record_date 不能为空');
    if (parseYmd(raw)) {
      recordDate = `${raw} 12:00:00`;
    } else {
      const normalized = normalizeDbDateTimeForTableStorage('health_records', raw);
      if (!normalized) throw new HealthError('record_date 格式无效');
      recordDate = normalized;
    }
  }

  const quickAddKey = has('quick_add_key')
    ? asTrimmedString(input.quick_add_key) || null
    : (existing.quick_add_key as string | null);
  const sourceImageUri = has('source_image_uri')
    ? asTrimmedString(input.source_image_uri) || null
    : (existing.source_image_uri as string | null);
  const title = has('intake_display_title')
    ? asTrimmedString(input.intake_display_title) || null
    : (existing.intake_display_title as string | null);
  const aiComment = has('intake_ai_comment')
    ? asTrimmedString(input.intake_ai_comment) || null
    : (existing.intake_ai_comment as string | null);

  const now = nowShanghaiMysql();
  await withSyncTransaction(async (conn) => {
    await conn.query<ResultSetHeader>(
      `UPDATE health_records SET
         hydration = ?, protein = ?, sodium = ?, carbohydrate = ?, calories = ?,
         record_date = ?, quick_add_key = ?, source_image_uri = ?,
         intake_display_title = ?, intake_ai_comment = ?,
         updated_at = ?, sync_status = 'synced'
       WHERE id = ?`,
      [
        hydration,
        protein,
        sodium,
        carbohydrate,
        calories,
        recordDate,
        quickAddKey,
        sourceImageUri,
        title,
        aiComment,
        now,
        trimmed,
      ],
    );
    const stamp = await stampLiveUpsert(conn, 'health_records', trimmed, {
      mode: 'update',
      mutationId: options?.mutationId,
      expectedRev: options?.expectedRev,
    });
    await appendChangeLog(conn, [
      {
        tableName: 'health_records',
        recordPk: trimmed,
        op: 'upsert',
        updatedAt: now,
        deviceId: options?.deviceId,
        serverRev: stamp.serverRev,
        mutationId: stamp.mutationId,
      },
    ]);
  });

  const updated = await getIntake(trimmed);
  if (!updated) throw new HealthError('更新失败', 500);
  return updated;
}

// sync-helper-escape: intake 删除含 tombstone + change log
/** 删除一条摄入记录 */
export async function deleteIntake(id: string, options?: SyncWriteOptions) {
  const trimmed = asTrimmedString(id);
  if (!trimmed) throw new HealthError('缺少记录 id');

  await withSyncTransaction(async (conn) => {
    const del = await deleteLiveWithRevision(conn, 'health_records', trimmed, {
      mutationId: options?.mutationId,
      expectedRev: options?.expectedRev,
    });
    if (del.kind === 'already_gone') {
      return;
    }
    await appendChangeLog(conn, [
      {
        tableName: 'health_records',
        recordPk: trimmed,
        op: 'delete',
        deviceId: options?.deviceId,
        serverRev: del.serverRev,
        mutationId: del.mutationId,
      },
    ]);
  });
  return { deleted: true as const, id: trimmed };
}
