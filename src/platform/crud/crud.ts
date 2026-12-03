import { createHash } from 'crypto';
import type { ResultSetHeader, RowDataPacket } from 'mysql2';
import { db } from '../../db/index.js';
import { syncMemoStoredImages, readMemoBody } from '../../domains/memos/stored-images.js';
import {
  type AllowedTable,
  ADMIN_AUTO_MANAGED_COLUMNS,
  ADMIN_READONLY_COLUMNS,
  formatGenericWriteForbiddenMessage,
  getGenericWriteForbiddenHint,
  getPrimaryKey,
  HIDDEN_COLUMNS,
  isAllowedTable,
  isGenericWriteForbidden,
  requiresClientId,
  TABLE_ENUM_COLUMNS,
  TABLE_FOREIGN_KEYS,
  TABLE_SYNC_DEPENDS_ON,
} from '../../config/tables.js';
import { buildColumnMeta, getColumnLabel, getTableLabel } from '../../config/table-labels.js';
import { buildListQuery, type ListQueryParams } from './list-query.js';
import {
  formatDbDateTimeForApi,
  formatRecordDateTimesForApi,
  getDbNaiveDateTimeModeForTable,
} from '../../utils/logical-day.js';
import {
  appendChangeLog,
  isChangeLogTable,
  isDayBoundaryAppSettingKey,
  withSyncTransaction,
  type ChangeLogEvent,
} from '../sync/sync-change-log.js';
import {
  deleteLiveWithRevision,
  extractSyncWriteMeta,
  stampLiveUpsert,
  SyncOccConflictError,
  throwTombstoneConflict,
} from '../sync/sync-revision.js';
import { CrudError } from './crud-error.js';
import {
  cascadeProjectPriorityToTasks,
  inheritTaskPriorityFromProject,
} from '../../domains/tasks/priority.js';
import { assertLifeRoadWriteRules } from './hooks/life-road-write.js';
import { normalizeWriteData } from './hooks/normalize-payload.js';

/**
 * 表级副作用账（阶段 4）：
 * | 触发表 | 副作用 | 迁入域 | 通用写策略 |
 * | tasks create/update | inheritTaskPriorityFromProject | domains/tasks/priority | B 过渡薄写+显式域调 |
 * | projects update priority | cascadeProjectPriorityToTasks + ChangeLog | domains/tasks/priority | 同上 |
 * | tasks delete | deleteTaskCascade | domains/tasks/task-delete | 同上 |
 * | life_bets / life_road_nodes | 校验（非级联写） | domains/life-road | B 过渡；仅 assert |
 * | points_wallet GET default | getOrCreateDefaultWallet | domains/points | 禁写；GET 可开空钱包 |
 * | memos body | syncMemoStoredImages | domains/memos | 已 GENERIC_WRITE_FORBIDDEN |
 */

/** 白名单表，或日界相关 app_settings 键 */
function shouldAppendChangeLog(table: string, pk: string): boolean {
  if (isChangeLogTable(table)) return true;
  return table === 'app_settings' && isDayBoundaryAppSettingKey(pk);
}

export interface TableMeta {
  primaryKey: string;
  columns: string[];
}

const tableMetaCache = new Map<AllowedTable, TableMeta>();

/** ensureColumn / 迁移加列后清缓存，避免仍用旧列清单过滤写入 */
export function clearTableMetaCache(table?: AllowedTable): void {
  if (table) tableMetaCache.delete(table);
  else tableMetaCache.clear();
}

function quoteIdent(name: string): string {
  return `\`${name.replace(/`/g, '``')}\``;
}

function assertTable(table: string): AllowedTable {
  if (!isAllowedTable(table)) {
    throw new CrudError(`表 ${table} 不存在或不允许访问`, 404);
  }
  return table;
}

/** 高危表禁止经通用 CRUD 写入（路由层已拦；此处兜底，含内部误调） */
function assertGenericWriteAllowed(table: AllowedTable): void {
  if (!isGenericWriteForbidden(table)) return;
  throw new CrudError(formatGenericWriteForbiddenMessage(table), 403);
}

export { CrudError };

async function loadTableColumns(table: AllowedTable): Promise<RowDataPacket[]> {
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT COLUMN_NAME, COLUMN_KEY
     FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?
     ORDER BY ORDINAL_POSITION`,
    [table],
  );
  return rows;
}

export async function getTableMeta(table: AllowedTable): Promise<TableMeta> {
  const cached = tableMetaCache.get(table);
  if (cached) return cached;

  const rows = await loadTableColumns(table);

  // 阶段 4：请求热路径禁止 ENSURE_ON_MISSING / 静默建表；结构只走 migrations + 启动期。
  if (rows.length === 0) {
    throw new CrudError(
      `表 ${table} 不存在或尚未迁移。请确认已执行 runPendingMigrations（勿在请求路径建表）`,
      503,
    );
  }

  const primaryKey = getPrimaryKey(table);
  const columns = rows.map((r) => r.COLUMN_NAME as string);
  if (!columns.includes(primaryKey)) {
    throw new CrudError(`表 ${table} 主键配置错误`, 500);
  }

  const meta: TableMeta = {
    primaryKey,
    columns,
  };
  tableMetaCache.set(table, meta);
  return meta;
}


function getHiddenColumns(table: AllowedTable, meta: TableMeta): string[] {
  const hidden = new Set(HIDDEN_COLUMNS[table] ?? []);
  return meta.columns.filter((c) => hidden.has(c));
}

function stripHidden<T extends Record<string, unknown>>(
  table: AllowedTable,
  meta: TableMeta,
  row: T,
): T {
  const result = { ...row };
  for (const col of getHiddenColumns(table, meta)) {
    delete result[col];
  }
  return formatRecordDateTimesForApi(result, table) as T;
}

async function validateForeignKeys(
  table: AllowedTable,
  data: Record<string, unknown>,
): Promise<void> {
  // frog_completion_events.task_id 可为 project id，故意不在 TABLE_FOREIGN_KEYS 中校验
  const fkMap = TABLE_FOREIGN_KEYS[table];
  if (!fkMap) return;

  for (const [column, refTable] of Object.entries(fkMap)) {
    if (!refTable) continue;

    const value = data[column];
    if (value == null || value === '') continue;

    const [rows] = await db.query<RowDataPacket[]>(
      `SELECT 1 FROM ${quoteIdent(refTable)} WHERE ${quoteIdent(getPrimaryKey(refTable))} = ? LIMIT 1`,
      [value],
    );
    if (rows.length === 0) {
      const refLabel = getTableLabel(refTable);
      if (table === 'tasks' && column === 'category_id') {
        throw new CrudError(
          `任务分类不存在（category_id=${value}），请先通过 POST /api/data/task_categories 同步任务分类（非 project_categories）`,
          400,
        );
      }
      if (table === 'tasks' && column === 'project_id') {
        throw new CrudError(
          `项目不存在（project_id=${value}），请按顺序先同步 project_categories → projects，再上传 tasks`,
          400,
        );
      }
      if (table === 'projects' && column === 'category_id') {
        throw new CrudError(
          `项目分类不存在（category_id=${value}），请先通过 POST /api/data/project_categories 同步项目分类`,
          400,
        );
      }
      throw new CrudError(
        `${getColumnLabel(table, column)} 引用的 ${refLabel}（${refTable}）不存在，请先同步 ${refTable}`,
        400,
      );
    }
  }
}

export interface ListOptions extends ListQueryParams {}

function listOrderBySql(table: AllowedTable, primaryKey: string): string {
  // 流水按时间倒序，便于客户端拼「已兑换」；UUID 主键无时间语义
  if (table === 'points_ledger') {
    return `${quoteIdent('created_at')} DESC, ${quoteIdent(primaryKey)} DESC`;
  }
  return `${quoteIdent(primaryKey)} DESC`;
}

export async function listRecords(tableName: string, options: ListOptions = {}) {
  const table = assertTable(tableName);
  const meta = await getTableMeta(table);
  const page = Math.max(1, options.page ?? 1);

  const hidden = new Set(getHiddenColumns(table, meta));
  const visibleColumns = meta.columns.filter((c) => !hidden.has(c));
  const built = buildListQuery(table, visibleColumns, options, {
    hasFrogAssignedOnColumn: meta.columns.includes('frog_assigned_on'),
  });
  const limit = Math.min(built.maxLimit, Math.max(1, options.limit ?? 50));
  const offset = (page - 1) * limit;

  const selectCols =
    built.selectFields && built.selectFields.length > 0
      ? built.selectFields.map(quoteIdent).join(', ')
      : visibleColumns.map(quoteIdent).join(', ');

  const whereSql =
    built.whereClauses.length > 0 ? `WHERE ${built.whereClauses.join(' AND ')}` : '';

  const [countRows] = await db.query<RowDataPacket[]>(
    `SELECT COUNT(*) AS total FROM ${quoteIdent(table)} ${whereSql}`,
    built.whereValues,
  );
  const total = Number(countRows[0]?.total ?? 0);

  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT ${selectCols} FROM ${quoteIdent(table)}
     ${whereSql}
     ORDER BY ${listOrderBySql(table, meta.primaryKey)}
     LIMIT ? OFFSET ?`,
    [...built.whereValues, limit, offset],
  );

  return {
    list: rows.map((row) => stripHidden(table, meta, row as Record<string, unknown>)),
    pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
  };
}

export async function listAllRecords(
  tableName: string,
  options: ListOptions = {},
  maxRows = 100_000,
) {
  const table = assertTable(tableName);
  const meta = await getTableMeta(table);

  const hidden = new Set(getHiddenColumns(table, meta));
  const visibleColumns = meta.columns.filter((c) => !hidden.has(c));
  const built = buildListQuery(table, visibleColumns, options, {
    hasFrogAssignedOnColumn: meta.columns.includes('frog_assigned_on'),
  });

  const selectCols =
    built.selectFields && built.selectFields.length > 0
      ? built.selectFields.map(quoteIdent).join(', ')
      : visibleColumns.map(quoteIdent).join(', ');

  const whereSql =
    built.whereClauses.length > 0 ? `WHERE ${built.whereClauses.join(' AND ')}` : '';

  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT ${selectCols} FROM ${quoteIdent(table)}
     ${whereSql}
     ORDER BY ${listOrderBySql(table, meta.primaryKey)}
     LIMIT ?`,
    [...built.whereValues, maxRows],
  );

  return rows.map((row) => stripHidden(table, meta, row as Record<string, unknown>));
}

export interface TableSnapshotMeta {
  count: number;
  maxUpdatedAt: string | null;
  version: string | null;
}

function buildSnapshotVersion(
  count: number,
  maxUpdatedAt: string | null,
  minUpdatedAt: string | null,
): string | null {
  if (count === 0) return null;
  const input = `${maxUpdatedAt ?? ''}|${minUpdatedAt ?? ''}|${count}`;
  return createHash('md5').update(input).digest('hex').slice(0, 8);
}

export async function getTableFilteredSnapshotMeta(
  tableName: string,
  options: ListOptions = {},
): Promise<TableSnapshotMeta> {
  const table = assertTable(tableName);
  const meta = await getTableMeta(table);
  const hidden = new Set(getHiddenColumns(table, meta));
  const visibleColumns = meta.columns.filter((c) => !hidden.has(c));
  const built = buildListQuery(table, visibleColumns, options, {
    hasFrogAssignedOnColumn: meta.columns.includes('frog_assigned_on'),
  });
  const whereSql =
    built.whereClauses.length > 0 ? `WHERE ${built.whereClauses.join(' AND ')}` : '';
  const hasUpdatedAt = meta.columns.includes('updated_at');

  const [rows] = await db.query<RowDataPacket[]>(
    hasUpdatedAt
      ? `SELECT COUNT(*) AS cnt, MAX(updated_at) AS max_updated_at, MIN(updated_at) AS min_updated_at
         FROM ${quoteIdent(table)} ${whereSql}`
      : `SELECT COUNT(*) AS cnt, NULL AS max_updated_at, NULL AS min_updated_at
         FROM ${quoteIdent(table)} ${whereSql}`,
    built.whereValues,
  );

  const row = rows[0];
  const count = Number(row?.cnt ?? 0);
  const maxUpdatedAtRaw = row?.max_updated_at != null ? String(row.max_updated_at) : null;
  const minUpdatedAtRaw = row?.min_updated_at != null ? String(row.min_updated_at) : null;
  const mode = getDbNaiveDateTimeModeForTable(table);

  return {
    count,
    maxUpdatedAt: maxUpdatedAtRaw ? formatDbDateTimeForApi(maxUpdatedAtRaw, mode) : null,
    version: buildSnapshotVersion(count, maxUpdatedAtRaw, minUpdatedAtRaw),
  };
}

export async function getTableSnapshotMeta(tableName: string): Promise<TableSnapshotMeta> {
  return getTableFilteredSnapshotMeta(tableName);
}

export async function getRecord(
  tableName: string,
  pkValue: string,
): Promise<Record<string, unknown> | null> {
  const table = assertTable(tableName);

  // GET 可委托 points domain 开空钱包；通用写路径已禁写 points_wallet，禁止在此改余额语义
  if (table === 'points_wallet' && pkValue === 'default') {
    const { getOrCreateDefaultWallet } = await import('../../domains/points/points.js');
    // PointsWalletRecord 无 index signature；展开为普通对象，避免污染所有 getRecord 调用方
    return { ...(await getOrCreateDefaultWallet()) };
  }

  const meta = await getTableMeta(table);
  const hidden = new Set(getHiddenColumns(table, meta));
  const selectCols = meta.columns
    .filter((c) => !hidden.has(c))
    .map(quoteIdent)
    .join(', ');

  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT ${selectCols} FROM ${quoteIdent(table)}
     WHERE ${quoteIdent(meta.primaryKey)} = ? LIMIT 1`,
    [pkValue],
  );

  const row = rows[0];
  if (!row) return null;
  return stripHidden(table, meta, row as Record<string, unknown>);
}

export interface CrudWriteOptions {
  adminPanel?: boolean;
  /** 写入端设备 ID（X-Device-Id），写入 Change Log 便于跳过回声 */
  deviceId?: string | null;
  mutationId?: string | null;
  expectedRev?: number | null;
}

function changeLogUpdatedAt(payload: Record<string, unknown>): string | null {
  const raw = payload.updated_at;
  if (raw == null || raw === '') return null;
  return String(raw);
}

export async function createRecord(
  tableName: string,
  data: Record<string, unknown>,
  options: CrudWriteOptions = {},
) {
  const table = assertTable(tableName);
  assertGenericWriteAllowed(table);
  const meta = await getTableMeta(table);
  const extracted = extractSyncWriteMeta(data);
  const mutationId = options.mutationId ?? extracted.meta.mutationId;
  const payload = await normalizeWriteData(
    table,
    meta,
    extracted.rest,
    true,
    options.adminPanel,
  );

  if (!payload[meta.primaryKey]) {
    throw new CrudError(`创建 ${table} 时必须提供 ${meta.primaryKey}`);
  }

  if (table === 'tasks') {
    await inheritTaskPriorityFromProject(payload);
  }

  await assertLifeRoadWriteRules(table, payload, { isCreate: true });

  await validateForeignKeys(table, payload);

  const keys = Object.keys(payload);
  if (keys.length === 0) {
    throw new CrudError('请求体不能为空');
  }

  const cols = keys.map(quoteIdent).join(', ');
  const placeholders = keys.map(() => '?').join(', ');
  const values = keys.map((k) => payload[k]);
  const pk = String(payload[meta.primaryKey] ?? data[meta.primaryKey]);
  const insertSql = `INSERT INTO ${quoteIdent(table)} (${cols}) VALUES (${placeholders})`;

  if (shouldAppendChangeLog(table, pk)) {
    await withSyncTransaction(async (conn) => {
      await conn.query(insertSql, values);
      const stamp = await stampLiveUpsert(conn, table, pk, {
        mode: 'insert',
        mutationId,
      });
      await appendChangeLog(conn, [
        {
          tableName: table,
          recordPk: pk,
          op: 'upsert',
          updatedAt: changeLogUpdatedAt(payload),
          deviceId: options.deviceId,
          serverRev: stamp.serverRev,
          mutationId: stamp.mutationId,
        },
      ]);
    });
  } else {
    await db.query(insertSql, values);
  }

  if (table === 'memos') {
    const body = typeof payload.body === 'string' ? payload.body : '';
    await syncMemoStoredImages(pk, '', body);
  }

  return getRecord(table, pk);
}

export async function updateRecord(
  tableName: string,
  pkValue: string,
  data: Record<string, unknown>,
  options: CrudWriteOptions = {},
) {
  const table = assertTable(tableName);
  assertGenericWriteAllowed(table);
  const meta = await getTableMeta(table);
  const extracted = extractSyncWriteMeta(data);
  const mutationId = options.mutationId ?? extracted.meta.mutationId;
  const expectedRev = options.expectedRev ?? extracted.meta.expectedRev;

  const payload = await normalizeWriteData(
    table,
    meta,
    extracted.rest,
    false,
    options.adminPanel,
  );

  // 旧客户端曾用 PATCH sync_status=pending_delete「软删」；协议上删除必须硬删 + changelog delete，
  // 否则活行残留、快照/增量以 upsert 下发，客户端会因缺父行刷屏 skip。
  if (payload.sync_status === 'pending_delete') {
    await deleteRecord(table, pkValue, {
      ...options,
      mutationId,
      expectedRev,
    });
    return null;
  }

  if (table === 'tasks') {
    let existingProjectId: string | null = null;
    if (!('project_id' in payload)) {
      const [rows] = await db.query<RowDataPacket[]>(
        `SELECT project_id FROM tasks WHERE id = ? LIMIT 1`,
        [pkValue],
      );
      existingProjectId =
        rows[0]?.project_id == null || rows[0]?.project_id === ''
          ? null
          : String(rows[0].project_id);
    }
    await inheritTaskPriorityFromProject(payload, existingProjectId);
  }

  const keys = Object.keys(payload);
  if (keys.length === 0) {
    throw new CrudError('没有可更新的字段');
  }

  await assertLifeRoadWriteRules(table, payload, { isCreate: false, excludeId: pkValue });

  await validateForeignKeys(table, payload);

  let memoImageSync: { previous: string; next: string } | null = null;
  if (table === 'memos') {
    const deleting = payload.sync_status === 'pending_delete';
    const bodyChanging = typeof payload.body === 'string';
    if (deleting || bodyChanging) {
      const previous = await readMemoBody(pkValue);
      memoImageSync = {
        previous,
        next: deleting ? '' : String(payload.body),
      };
    }
  }

  const sets = keys.map((k) => `${quoteIdent(k)} = ?`).join(', ');
  const values = [...keys.map((k) => payload[k]), pkValue];
  const updateSql = `UPDATE ${quoteIdent(table)} SET ${sets}
     WHERE ${quoteIdent(meta.primaryKey)} = ?`;

  if (shouldAppendChangeLog(table, pkValue)) {
    const updated = await withSyncTransaction(async (conn) => {
      const [result] = await conn.query<ResultSetHeader>(updateSql, values);
      if (result.affectedRows === 0) {
        throw await throwTombstoneConflict(conn, table, pkValue);
      }

      const stamp = await stampLiveUpsert(conn, table, pkValue, {
        mode: 'update',
        mutationId,
        expectedRev,
      });

      const events: ChangeLogEvent[] = [
        {
          tableName: table,
          recordPk: pkValue,
          op: 'upsert',
          updatedAt: changeLogUpdatedAt(payload),
          deviceId: options.deviceId,
          serverRev: stamp.serverRev,
          mutationId: stamp.mutationId,
        },
      ];

      if (table === 'projects' && 'priority' in payload) {
        const taskIds = await cascadeProjectPriorityToTasks(
          pkValue,
          Number(payload.priority ?? 0),
          conn,
        );
        const now = changeLogUpdatedAt(payload);
        for (const taskId of taskIds) {
          const childStamp = await stampLiveUpsert(conn, 'tasks', taskId, {
            mode: 'update',
            skipOcc: true,
            mutationId: null,
          });
          events.push({
            tableName: 'tasks',
            recordPk: taskId,
            op: 'upsert',
            updatedAt: now,
            deviceId: options.deviceId,
            hint: { reason: 'cascade_project_priority' },
            serverRev: childStamp.serverRev,
            mutationId: childStamp.mutationId,
          });
        }
      }

      await appendChangeLog(conn, events);
      return true;
    });
    if (!updated) return null;
  } else {
    const [result] = await db.query<ResultSetHeader>(updateSql, values);
    if (result.affectedRows === 0) {
      return null;
    }
    if (table === 'projects' && 'priority' in payload) {
      await cascadeProjectPriorityToTasks(pkValue, Number(payload.priority ?? 0));
    }
  }

  if (memoImageSync) {
    await syncMemoStoredImages(pkValue, memoImageSync.previous, memoImageSync.next);
  }

  return getRecord(table, pkValue);
}

export async function deleteRecord(
  tableName: string,
  pkValue: string,
  options: CrudWriteOptions = {},
) {
  const table = assertTable(tableName);
  assertGenericWriteAllowed(table);

  const mutationId = options.mutationId ?? null;
  const expectedRev = options.expectedRev ?? null;

  if (table === 'tasks') {
    const { deleteTaskCascade } = await import('../../domains/tasks/task-delete.js');
    return deleteTaskCascade(pkValue, {
      deviceId: options.deviceId,
      mutationId,
      expectedRev,
    });
  }

  const pk = getPrimaryKey(table);
  const previousMemoBody = table === 'memos' ? await readMemoBody(pkValue) : '';
  const deleteSql = `DELETE FROM ${quoteIdent(table)} WHERE ${quoteIdent(pk)} = ?`;

  let deleted = false;
  if (shouldAppendChangeLog(table, pkValue)) {
    deleted = await withSyncTransaction(async (conn) => {
      const events: ChangeLogEvent[] = [];

      // 删标签时级联硬删关联，避免 tag_links 孤儿 upsert 在客户端缺父行
      if (table === 'tags') {
        const [linkRows] = await conn.query<RowDataPacket[]>(
          `SELECT id FROM tag_links WHERE tag_id = ?`,
          [pkValue],
        );
        for (const link of linkRows ?? []) {
          const linkId = String((link as { id?: unknown }).id ?? '').trim();
          if (!linkId) continue;
          const linkDel = await deleteLiveWithRevision(conn, 'tag_links', linkId, {
            mutationId,
            skipOcc: true,
          });
          if (linkDel.kind === 'deleted') {
            events.push({
              tableName: 'tag_links',
              recordPk: linkId,
              op: 'delete',
              deviceId: options.deviceId,
              serverRev: linkDel.serverRev,
              mutationId: linkDel.mutationId,
            });
          }
        }
      }

      const del = await deleteLiveWithRevision(conn, table, pkValue, {
        mutationId,
        expectedRev,
      });
      if (del.kind === 'already_gone') {
        if (events.length > 0) await appendChangeLog(conn, events);
        return true;
      }
      events.push({
        tableName: table,
        recordPk: pkValue,
        op: 'delete',
        deviceId: options.deviceId,
        serverRev: del.serverRev,
        mutationId: del.mutationId,
      });
      await appendChangeLog(conn, events);
      return true;
    });
  } else {
    if (table === 'tags') {
      await db.query(`DELETE FROM tag_links WHERE tag_id = ?`, [pkValue]);
    }
    const [result] = await db.query<ResultSetHeader>(deleteSql, [pkValue]);
    deleted = result.affectedRows > 0;
  }

  if (deleted && table === 'memos') {
    await syncMemoStoredImages(pkValue, previousMemoBody, '');
  }
  return deleted;
}

export async function listTableNames() {
  const { ALLOWED_TABLES } = await import('../../config/tables.js');
  const {
    ADMIN_MODULES,
    getAdminModuleIdForTable,
    getAdminModuleTitle,
  } = await import('../../config/admin-modules.js');
  const tables = [];

  for (const name of ALLOWED_TABLES) {
    try {
      const meta = await getTableMeta(name);
      const hidden = new Set(getHiddenColumns(name, meta));
      const visibleColumns = meta.columns.filter((c) => !hidden.has(c));
      const fkMap = TABLE_FOREIGN_KEYS[name] ?? {};
      const moduleId = getAdminModuleIdForTable(name);
      const writeForbidden = isGenericWriteForbidden(name);
      tables.push({
        name,
        label: getTableLabel(name),
        moduleId,
        moduleTitle: moduleId ? getAdminModuleTitle(moduleId) : null,
        primaryKey: meta.primaryKey,
        primaryKeyLabel: getColumnLabel(name, meta.primaryKey),
        clientIdRequired: requiresClientId(name),
        syncDependsOn: TABLE_SYNC_DEPENDS_ON[name] ?? [],
        autoManagedColumns: [...ADMIN_AUTO_MANAGED_COLUMNS],
        readonlyColumns: [...ADMIN_READONLY_COLUMNS],
        /** 禁止经 /api/data 通用写；管理端应隐藏增删改或引导专用接口 */
        writeForbidden,
        dedicatedWriteHint: writeForbidden ? getGenericWriteForbiddenHint(name) : null,
        columns: buildColumnMeta(name, visibleColumns).map((col) => ({
          ...col,
          ...(fkMap[col.name] ? { refTable: fkMap[col.name] } : {}),
          ...(TABLE_ENUM_COLUMNS[name]?.[col.name]
            ? { enumOptions: TABLE_ENUM_COLUMNS[name]![col.name] }
            : {}),
        })),
      });
    } catch {
      // 数据库中尚未建表时跳过，避免 /api/tables 整体失败
    }
  }

  const available = new Set(tables.map((t) => t.name));
  const modules = ADMIN_MODULES.map((mod) => ({
    id: mod.id,
    title: mod.title,
    tables: mod.tables.filter((t) => available.has(t)),
    emptyHint: mod.emptyHint ?? null,
  }));

  return { tables, modules };
}
