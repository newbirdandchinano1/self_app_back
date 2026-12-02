import { db } from './index.js';
import { columnExists, ensureColumn, tableExists } from './schema-helpers.js';

const REV_SQL = `BIGINT NOT NULL DEFAULT 1 COMMENT '同步版本，跨删建严格单调'`;
const MUTATION_SQL = `VARCHAR(36) NULL COMMENT '最近一次 Push 的 mutation_id'`;

/**
 * 幂等：周课程表轴快照 + 占用实例。
 * 对齐 数据库/fix-frog-schedule.sql 与 App 本地 SQLite，部署启动时自动建表。
 * 亦补齐时间线分钟列与 sync revision 列（011 已跑过的环境靠热路径 / 后续迁移再补）。
 */
export async function ensureFrogScheduleTables(): Promise<void> {
  if (!(await tableExists('schedule_week_axis_snapshot'))) {
    await db.query(`
      CREATE TABLE schedule_week_axis_snapshot (
        week_start_ymd VARCHAR(16) NOT NULL,
        start_minutes INT NOT NULL,
        end_minutes INT NOT NULL,
        slot_hours INT NOT NULL,
        breaks_json TEXT NULL,
        created_at VARCHAR(255) NOT NULL,
        sync_status VARCHAR(64) NOT NULL DEFAULT 'synced',
        server_rev BIGINT NOT NULL DEFAULT 1,
        mutation_id VARCHAR(36) NULL,
        PRIMARY KEY (week_start_ymd)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci ROW_FORMAT=DYNAMIC
    `);
    console.log('[DB] 已创建表 schedule_week_axis_snapshot');
  } else {
    await ensureColumn('schedule_week_axis_snapshot', 'breaks_json', 'TEXT NULL');
  }

  if (!(await tableExists('schedule_placements'))) {
    await db.query(`
      CREATE TABLE schedule_placements (
        id VARCHAR(36) NOT NULL,
        week_start_ymd VARCHAR(16) NOT NULL,
        weekday INT NOT NULL,
        start_slot_index INT NULL DEFAULT NULL,
        span_slots INT NOT NULL DEFAULT 1,
        start_minutes INT NULL DEFAULT NULL,
        end_minutes INT NULL DEFAULT NULL,
        all_day INT NULL DEFAULT NULL,
        subject_kind VARCHAR(16) NOT NULL,
        subject_id VARCHAR(36) NOT NULL,
        orphaned INT NOT NULL DEFAULT 0,
        created_at VARCHAR(255) NOT NULL,
        updated_at VARCHAR(255) NOT NULL,
        sync_status VARCHAR(64) NOT NULL DEFAULT 'synced',
        server_rev BIGINT NOT NULL DEFAULT 1,
        mutation_id VARCHAR(36) NULL,
        PRIMARY KEY (id),
        KEY idx_schedule_placements_week (week_start_ymd, weekday),
        KEY idx_schedule_placements_subject (subject_kind, subject_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci ROW_FORMAT=DYNAMIC
    `);
    console.log('[DB] 已创建表 schedule_placements');
  } else {
    // 时间线过渡列：可存真实起止分钟；旧客户端不写则保持 NULL
    await ensureColumn(
      'schedule_placements',
      'start_minutes',
      'INT NULL DEFAULT NULL COMMENT \'逻辑日轴开始分钟\'',
      { after: 'span_slots' },
    );
    await ensureColumn(
      'schedule_placements',
      'end_minutes',
      'INT NULL DEFAULT NULL COMMENT \'逻辑日轴结束分钟（半开）\'',
      { after: 'start_minutes' },
    );
    await ensureColumn(
      'schedule_placements',
      'all_day',
      'INT NULL DEFAULT NULL COMMENT \'1=全天；NULL=未声明\'',
      { after: 'end_minutes' },
    );
  }

  // stampLiveUpsert / deleteLiveWithRevision 依赖；013 已跑但表后建时需热补
  for (const table of ['schedule_week_axis_snapshot', 'schedule_placements'] as const) {
    if (!(await tableExists(table))) continue;
    await ensureColumn(table, 'server_rev', REV_SQL, {
      after: (await columnExists(table, 'updated_at'))
        ? 'updated_at'
        : (await columnExists(table, 'sync_status'))
          ? 'sync_status'
          : undefined,
    });
    await ensureColumn(table, 'mutation_id', MUTATION_SQL, {
      after: (await columnExists(table, 'server_rev')) ? 'server_rev' : undefined,
    });
  }

  // 加列后刷新 CRUD 列缓存（动态 import，避免与 crud → ensure 循环依赖）
  const { clearTableMetaCache } = await import('../platform/crud/crud.js');
  clearTableMetaCache('schedule_placements');
  clearTableMetaCache('schedule_week_axis_snapshot');
}
