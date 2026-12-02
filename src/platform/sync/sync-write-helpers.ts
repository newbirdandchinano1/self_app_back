/**
 * 同步写样板 helper（改造方案阶段 1）。
 *
 * 收拢高频「stamp 活行 + appendChangeLog」；业务 SQL / 校验仍在域内。
 * 事务开闭仍由 `withSyncTransaction`（或已登记的自管事务）负责。
 *
 * 新域优先用本 helper；未覆盖场景（tombstone / 复杂级联）允许 escape，
 * 须标注 `// sync-helper-escape: <原因>`，禁止无理由复制 50 行样板。
 */
import type { PoolConnection } from 'mysql2/promise';
import { appendChangeLog } from './sync-change-log.js';
import {
  stampLiveUpsert,
  type StampLiveOpts,
  type StampResult,
} from './sync-revision.js';

/** 活行登记：声明「哪张表哪个 pk 发生了何种活行变更」 */
export type LiveUpsertRecord = {
  table: string;
  pk: string;
  /** 由调用方按本笔业务已执行的语句选择 */
  mode: StampLiveOpts['mode'];
  deviceId?: string | null;
  mutationId?: string | null;
  expectedRev?: number | null;
  skipOcc?: boolean;
  userId?: string | null;
  /** ChangeLog.updated_at；缺省则由 appendChangeLog 规范化为空 */
  updatedAt?: string | Date | null;
  hint?: Record<string, unknown> | null;
};

function toStampOpts(rec: LiveUpsertRecord): StampLiveOpts {
  return {
    mode: rec.mode,
    mutationId: rec.mutationId,
    expectedRev: rec.expectedRev,
    skipOcc: rec.skipOcc,
    userId: rec.userId,
  };
}

/**
 * 对已经发生的活行变更做 stamp + 追加一条 upsert ChangeLog。
 * 不负责 INSERT/UPDATE/DELETE 业务语句；异常原样冒泡。
 */
export async function recordLiveUpsert(
  conn: PoolConnection,
  rec: LiveUpsertRecord,
): Promise<StampResult> {
  const stamp = await stampLiveUpsert(conn, rec.table, rec.pk, toStampOpts(rec));
  await appendChangeLog(conn, [
    {
      tableName: rec.table,
      recordPk: rec.pk,
      op: 'upsert',
      updatedAt: rec.updatedAt,
      deviceId: rec.deviceId,
      userId: rec.userId,
      hint: rec.hint,
      serverRev: stamp.serverRev,
      mutationId: stamp.mutationId,
    },
  ]);
  return stamp;
}

/**
 * 同事务多行：逐条 stamp，再一次性 appendChangeLog（与既有多行样板一致）。
 */
export async function recordLiveUpserts(
  conn: PoolConnection,
  records: LiveUpsertRecord[],
): Promise<StampResult[]> {
  if (records.length === 0) return [];

  const stamps: StampResult[] = [];
  for (const rec of records) {
    stamps.push(await stampLiveUpsert(conn, rec.table, rec.pk, toStampOpts(rec)));
  }

  await appendChangeLog(
    conn,
    records.map((rec, i) => ({
      tableName: rec.table,
      recordPk: rec.pk,
      op: 'upsert' as const,
      updatedAt: rec.updatedAt,
      deviceId: rec.deviceId,
      userId: rec.userId,
      hint: rec.hint,
      serverRev: stamps[i]!.serverRev,
      mutationId: stamps[i]!.mutationId,
    })),
  );

  return stamps;
}
