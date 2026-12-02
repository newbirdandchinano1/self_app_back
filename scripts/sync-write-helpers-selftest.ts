/**
 * 阶段 1：recordLiveUpsert / recordLiveUpserts 自测（连库）
 * 运行：npx tsx scripts/sync-write-helpers-selftest.ts
 *
 * 覆盖：insert / update / OCC 冲突；业务 throw 时事务回滚且无脏 ChangeLog。
 */
import '../src/bootstrap/timezone.js';
import { randomUUID } from 'crypto';
import type { ResultSetHeader, RowDataPacket } from 'mysql2';
import type { PoolConnection } from 'mysql2/promise';
import { db } from '../src/db/index.js';
import { ensureSyncChangeLogTable } from '../src/db/ensure-sync-change-log.js';
import { ensureSyncRevisionSchema } from '../src/db/ensure-sync-revision.js';
import { withSyncTransaction } from '../src/platform/sync/sync-change-log.js';
import { SyncOccConflictError } from '../src/platform/sync/sync-revision.js';
import {
  recordLiveUpsert,
  recordLiveUpserts,
} from '../src/platform/sync/sync-write-helpers.js';

let passed = 0;
let failed = 0;

function check(name: string, cond: boolean, detail = ''): void {
  if (cond) {
    passed += 1;
    console.log(`✓ ${name}`);
  } else {
    failed += 1;
    console.log(`✗ ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

async function liveRev(pk: string): Promise<number | null> {
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT server_rev AS serverRev FROM tasks WHERE id = ? LIMIT 1`,
    [pk],
  );
  if (!rows[0]) return null;
  const n = Number(rows[0].serverRev);
  return Number.isFinite(n) ? n : 0;
}

async function latestLog(pk: string): Promise<RowDataPacket | null> {
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT op, server_rev, mutation_id, device_id FROM sync_change_log
     WHERE table_name = 'tasks' AND record_pk = ?
     ORDER BY id DESC LIMIT 1`,
    [pk],
  );
  return rows[0] ?? null;
}

async function countLogsFor(pk: string): Promise<number> {
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT COUNT(*) AS cnt FROM sync_change_log
     WHERE table_name = 'tasks' AND record_pk = ?`,
    [pk],
  );
  return Number(rows[0]?.cnt ?? 0);
}

async function cleanup(pk: string): Promise<void> {
  await db.query(`DELETE FROM tasks WHERE id = ?`, [pk]);
  await db.query(
    `DELETE FROM sync_tombstones WHERE user_id = 'default' AND table_name = 'tasks' AND record_pk = ?`,
    [pk],
  );
  await db.query(
    `DELETE FROM sync_change_log WHERE table_name = 'tasks' AND record_pk = ?`,
    [pk],
  );
}

async function insertTaskRow(conn: PoolConnection, pk: string, title: string) {
  const now = new Date().toISOString().slice(0, 19).replace('T', ' ');
  await conn.query<ResultSetHeader>(
    `INSERT INTO tasks (id, title, status, priority, created_at, updated_at, sync_status, server_rev, mutation_id)
     VALUES (?, ?, 'todo', 0, ?, ?, 'synced', 1, NULL)`,
    [pk, title, now, now],
  );
}

async function main() {
  console.log('=== Stage 1: sync-write-helpers (recordLiveUpsert) ===\n');

  await ensureSyncChangeLogTable();
  await ensureSyncRevisionSchema();

  const pk = `swh_${randomUUID().slice(0, 8)}`;
  const deviceId = `dev_${randomUUID().slice(0, 8)}`;
  const mutationId = randomUUID();
  await cleanup(pk);

  try {
    console.log('\n--- insert ---\n');
    const insertStamp = await withSyncTransaction(async (conn) => {
      await insertTaskRow(conn, pk, 'helper insert');
      return recordLiveUpsert(conn, {
        table: 'tasks',
        pk,
        mode: 'insert',
        deviceId,
        mutationId,
        updatedAt: new Date(),
      });
    });
    const rev1 = await liveRev(pk);
    const log1 = await latestLog(pk);
    check('insert stamp.serverRev >= 1', insertStamp.serverRev >= 1);
    check('insert 活行 server_rev 一致', rev1 === insertStamp.serverRev, `rev=${rev1}`);
    check('insert ChangeLog upsert', log1?.op === 'upsert');
    check('insert log.device_id', log1?.device_id === deviceId);
    check(
      'insert log.mutation_id',
      String(log1?.mutation_id ?? '') === mutationId.slice(0, 36),
    );

    console.log('\n--- update ---\n');
    const logsBeforeUpdate = await countLogsFor(pk);
    const updateStamp = await withSyncTransaction(async (conn) => {
      await conn.query(`UPDATE tasks SET title = ? WHERE id = ?`, ['helper update', pk]);
      return recordLiveUpsert(conn, {
        table: 'tasks',
        pk,
        mode: 'update',
        deviceId,
        mutationId: randomUUID(),
        expectedRev: rev1,
        updatedAt: new Date(),
      });
    });
    const rev2 = await liveRev(pk);
    const logsAfterUpdate = await countLogsFor(pk);
    check('update server_rev +1', rev2 === (rev1 ?? 0) + 1, `rev1=${rev1} rev2=${rev2}`);
    check('update stamp 与活行一致', updateStamp.serverRev === rev2);
    check('update 新增一条 ChangeLog', logsAfterUpdate === logsBeforeUpdate + 1);

    console.log('\n--- OCC 冲突 ---\n');
    let occThrown = false;
    try {
      await withSyncTransaction(async (conn) => {
        await conn.query(`UPDATE tasks SET title = ? WHERE id = ?`, ['should rollback', pk]);
        await recordLiveUpsert(conn, {
          table: 'tasks',
          pk,
          mode: 'update',
          expectedRev: rev1, // 过期
          deviceId,
        });
      });
    } catch (err) {
      occThrown = err instanceof SyncOccConflictError;
    }
    const titleAfterOcc = (
      await db.query<RowDataPacket[]>(`SELECT title FROM tasks WHERE id = ?`, [pk])
    )[0][0]?.title;
    const revAfterOcc = await liveRev(pk);
    check('OCC 抛 SyncOccConflictError', occThrown);
    check('OCC 后活行 title 未改', titleAfterOcc === 'helper update', `title=${titleAfterOcc}`);
    check('OCC 后 server_rev 未变', revAfterOcc === rev2, `rev=${revAfterOcc}`);

    console.log('\n--- 业务 throw → 回滚、无脏 log ---\n');
    const pkFail = `swh_fail_${randomUUID().slice(0, 8)}`;
    await cleanup(pkFail);
    const logsBeforeFail = await countLogsFor(pkFail);
    let businessThrown = false;
    try {
      await withSyncTransaction(async (conn) => {
        await insertTaskRow(conn, pkFail, 'will fail');
        await recordLiveUpsert(conn, {
          table: 'tasks',
          pk: pkFail,
          mode: 'insert',
          deviceId,
        });
        throw new Error('business validation failed');
      });
    } catch (err) {
      businessThrown = err instanceof Error && err.message === 'business validation failed';
    }
    const [failRows] = await db.query<RowDataPacket[]>(
      `SELECT id FROM tasks WHERE id = ? LIMIT 1`,
      [pkFail],
    );
    const logsAfterFail = await countLogsFor(pkFail);
    check('业务 throw 原样冒泡', businessThrown);
    check('业务 throw 后行回滚', failRows.length === 0);
    check(
      '业务 throw 后无脏 ChangeLog',
      logsAfterFail === logsBeforeFail,
      `before=${logsBeforeFail} after=${logsAfterFail}`,
    );
    await cleanup(pkFail);

    console.log('\n--- recordLiveUpserts 批量 ---\n');
    const pkB = `swh_b_${randomUUID().slice(0, 8)}`;
    await cleanup(pkB);
    await withSyncTransaction(async (conn) => {
      await insertTaskRow(conn, pkB, 'batch');
      await conn.query(`UPDATE tasks SET title = ? WHERE id = ?`, ['batch2', pkB]);
      // 先 insert stamp，再故意只登记一条（批量 API 本身）
      const stamps = await recordLiveUpserts(conn, [
        {
          table: 'tasks',
          pk: pkB,
          mode: 'insert',
          deviceId,
          updatedAt: new Date(),
        },
      ]);
      check('recordLiveUpserts 返回长度 1', stamps.length === 1);
    });
    check('批量后有 ChangeLog', (await countLogsFor(pkB)) >= 1);
    await cleanup(pkB);
  } finally {
    await cleanup(pk);
  }

  console.log(`\n=== 结果: ${passed} passed / ${failed} failed ===`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
