/**
 * 聚合 A：单品与分类（阶段 2.A）。
 */
import { randomUUID } from 'crypto';
import type { ResultSetHeader, RowDataPacket } from 'mysql2';
import { db } from '../../db/index.js';
import { formatDbDateTimeForApi } from '../../utils/logical-day.js';
import {
  appendChangeLog,
  discardPendingSyncPublish,
  flushPendingSyncPublish,
  withSyncTransaction,
  type ChangeLogEvent,
  type SyncWriteOptions,
} from '../../platform/sync/sync-change-log.js';
import { deleteLiveWithRevision, stampLiveUpsert, throwTombstoneConflict } from '../../platform/sync/sync-revision.js';
import { WardrobeError } from './errors.js';
import {
  asInt,
  asOptionalInt,
  asOptionalString,
  asTrimmedString,
  formatCategory,
  formatItem,
  nowUtcMysql,
  pushEvent,
  tagsToJsonText,
} from './format.js';
import { getItemWearHistory } from './wear.js';
import {
  getActiveCategory,
  getActiveCloset,
  getActiveItem,
  resolveDefaultClosetId,
} from './shared-reads.js';
import {
  ACTIVE_SQL,
  CATEGORY_COLS,
  ITEM_COLS,
  ITEM_STATUSES,
  UNCATEGORIZED_CATEGORY_ID,
  type CategoryRow,
  type CreateItemInput,
  type ItemRow,
  type ListItemsQuery,
  type UpdateItemInput,
} from './types.js';

export type { CreateItemInput, ListItemsQuery, UpdateItemInput };

// —— Categories ——

export async function listCategories(closetIdRaw?: unknown) {
  const closetId = await resolveDefaultClosetId(closetIdRaw);
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT ${CATEGORY_COLS} FROM wardrobe_categories
     WHERE closet_id = ? AND ${ACTIVE_SQL}
     ORDER BY sort_order ASC, created_at ASC, id ASC`,
    [closetId],
  );
  return (rows as CategoryRow[]).map(formatCategory);
}

export async function listCategoriesWithItems(closetIdRaw?: unknown) {
  const closetId = await resolveDefaultClosetId(closetIdRaw);
  const categories = await listCategories(closetId);
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT ${ITEM_COLS} FROM wardrobe_items
     WHERE closet_id = ? AND ${ACTIVE_SQL} AND status = 'active'
     ORDER BY updated_at DESC, created_at DESC, id ASC`,
    [closetId],
  );
  const items = (rows as ItemRow[]).map((r) => formatItem(r));
  const byCat = new Map<string, ReturnType<typeof formatItem>[]>();
  for (const item of items) {
    const cid = String((item as { category_id: string }).category_id);
    const list = byCat.get(cid) ?? [];
    list.push(item);
    byCat.set(cid, list);
  }
  return categories.map((category) => ({
    category,
    items: byCat.get(String((category as { id: string }).id)) ?? [],
  }));
}

export async function createCategory(
  input: {
    id?: unknown;
    closet_id?: unknown;
    name: unknown;
    sort_order?: unknown;
    tint?: unknown;
    tint2?: unknown;
    tone?: unknown;
  },
  options?: SyncWriteOptions,
) {
  const name = asTrimmedString(input.name);
  if (!name) throw new WardrobeError('name 不能为空');
  const closetId = await resolveDefaultClosetId(input.closet_id);
  const id = asTrimmedString(input.id) || randomUUID();
  const now = nowUtcMysql();

  try {
    await withSyncTransaction(async (conn) => {
      await conn.query(
        `INSERT INTO wardrobe_categories
           (id, closet_id, name, sort_order, tint, tint2, tone, is_builtin,
            created_at, updated_at, sync_status)
         VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, 'synced')`,
        [
          id,
          closetId,
          name,
          asInt(input.sort_order, 1000),
          asOptionalString(input.tint),
          asOptionalString(input.tint2),
          asOptionalString(input.tone),
          now,
          now,
        ],
      );
      const stamp = await stampLiveUpsert(conn, 'wardrobe_categories', id, {
        mode: 'insert',
        mutationId: options?.mutationId,
      });
      await appendChangeLog(conn, [
        {
          tableName: 'wardrobe_categories',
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
      throw new WardrobeError('分类已存在', 409);
    }
    throw err;
  }

  const created = await getActiveCategory(id);
  if (!created) throw new WardrobeError('创建分类失败', 500);
  return formatCategory(created);
}

export async function updateCategory(
  categoryId: string,
  input: {
    name?: unknown;
    sort_order?: unknown;
    tint?: unknown;
    tint2?: unknown;
    tone?: unknown;
  },
  options?: SyncWriteOptions,
) {
  const id = categoryId.trim();
  if (!id) throw new WardrobeError('id 不能为空');
  const existing = await getActiveCategory(id);
  if (!existing) throw await throwTombstoneConflict(db, 'wardrobe_categories', id);
  if (id === UNCATEGORIZED_CATEGORY_ID && input.name !== undefined) {
    throw new WardrobeError('不能重命名「未分类」');
  }

  const updates: string[] = [];
  const values: unknown[] = [];
  if (input.name !== undefined) {
    const name = asTrimmedString(input.name);
    if (!name) throw new WardrobeError('name 不能为空');
    updates.push('name = ?');
    values.push(name);
  }
  if (input.sort_order !== undefined) {
    updates.push('sort_order = ?');
    values.push(asInt(input.sort_order, existing.sort_order));
  }
  if (input.tint !== undefined) {
    updates.push('tint = ?');
    values.push(asOptionalString(input.tint));
  }
  if (input.tint2 !== undefined) {
    updates.push('tint2 = ?');
    values.push(asOptionalString(input.tint2));
  }
  if (input.tone !== undefined) {
    updates.push('tone = ?');
    values.push(asOptionalString(input.tone));
  }
  if (updates.length === 0) throw new WardrobeError('没有可更新的字段');

  const now = nowUtcMysql();
  updates.push(`updated_at = ?`, `sync_status = 'synced'`);
  values.push(now, id);

  await withSyncTransaction(async (conn) => {
    const [result] = await conn.query<ResultSetHeader>(
      `UPDATE wardrobe_categories SET ${updates.join(', ')} WHERE id = ? AND ${ACTIVE_SQL}`,
      values,
    );
    if (result.affectedRows === 0) throw new WardrobeError('分类不存在', 404);
    const stamp = await stampLiveUpsert(conn, 'wardrobe_categories', id, {
      mode: 'update',
      mutationId: options?.mutationId,
      expectedRev: options?.expectedRev,
    });
    await appendChangeLog(conn, [
      {
        tableName: 'wardrobe_categories',
        recordPk: id,
        op: 'upsert',
        updatedAt: now,
        deviceId: options?.deviceId,
        serverRev: stamp.serverRev,
        mutationId: stamp.mutationId,
      },
    ]);
  });

  const updated = await getActiveCategory(id);
  if (!updated) throw new WardrobeError('分类不存在', 404);
  return formatCategory(updated);
}

/** 删除分类：单品迁入「未分类」；禁止删内置未分类 */
export async function deleteCategory(categoryId: string, options?: SyncWriteOptions) {
  const id = categoryId.trim();
  if (!id) throw new WardrobeError('id 不能为空');
  if (id === UNCATEGORIZED_CATEGORY_ID) {
    throw new WardrobeError('不能删除「未分类」');
  }
  const existing = await getActiveCategory(id);
  if (!existing) {
    return { id, deleted_at: formatDbDateTimeForApi(nowUtcMysql(), 'utc') ?? nowUtcMysql() };
  }

  const uncategorized = await getActiveCategory(UNCATEGORIZED_CATEGORY_ID);
  if (!uncategorized) throw new WardrobeError('未分类不存在，无法迁移单品', 500);

  const now = nowUtcMysql();
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const events: ChangeLogEvent[] = [];

    const [itemRows] = await conn.query<RowDataPacket[]>(
      `SELECT id FROM wardrobe_items WHERE category_id = ? AND ${ACTIVE_SQL}`,
      [id],
    );
    for (const row of itemRows) {
      const itemId = String(row.id);
      await conn.query(
        `UPDATE wardrobe_items
         SET category_id = ?, updated_at = ?, sync_status = 'synced'
         WHERE id = ? AND ${ACTIVE_SQL}`,
        [UNCATEGORIZED_CATEGORY_ID, now, itemId],
      );
      const stamp = await stampLiveUpsert(conn, 'wardrobe_items', itemId, {
        mode: 'update',
        skipOcc: true,
      });
      pushEvent(events, 'wardrobe_items', itemId, 'upsert', now, options, stamp);
    }

    const del = await deleteLiveWithRevision(conn, 'wardrobe_categories', id, {
      mutationId: options?.mutationId,
      expectedRev: options?.expectedRev,
    });
    if (del.kind === 'deleted') {
      events.unshift({
        tableName: 'wardrobe_categories',
        recordPk: id,
        op: 'delete',
        updatedAt: now,
        deviceId: options?.deviceId,
        serverRev: del.serverRev,
        mutationId: del.mutationId,
      });
    }
    if (events.length) await appendChangeLog(conn, events);
    await conn.commit();
    await flushPendingSyncPublish(conn);
    return { id, deleted_at: formatDbDateTimeForApi(now, 'utc') ?? now };
  } catch (err) {
    discardPendingSyncPublish(conn);
    try {
      await conn.rollback();
    } catch {
      // ignore
    }
    throw err;
  } finally {
    conn.release();
  }
}

// —— Items ——

export async function listItems(query: ListItemsQuery = {}) {
  const closetId = await resolveDefaultClosetId(query.closet_id);
  const where = [`closet_id = ?`, ACTIVE_SQL];
  const values: unknown[] = [closetId];

  const categoryId = asTrimmedString(query.category_id);
  if (categoryId) {
    where.push('category_id = ?');
    values.push(categoryId);
  }
  const season = asTrimmedString(query.season);
  if (season) {
    where.push('season = ?');
    values.push(season);
  }
  const status = asTrimmedString(query.status);
  if (status) {
    if (!ITEM_STATUSES.has(status)) throw new WardrobeError('status 无效');
    where.push('status = ?');
    values.push(status);
  }
  const updatedSince = asTrimmedString(query.updatedSince);
  if (updatedSince) {
    where.push('updated_at >= ?');
    values.push(updatedSince);
  }

  const limit = Math.min(Math.max(asInt(query.limit, 200), 1), 500);
  const offset = Math.max(asInt(query.offset, 0), 0);

  const [countRows] = await db.query<RowDataPacket[]>(
    `SELECT COUNT(*) AS c FROM wardrobe_items WHERE ${where.join(' AND ')}`,
    values,
  );
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT ${ITEM_COLS} FROM wardrobe_items
     WHERE ${where.join(' AND ')}
     ORDER BY updated_at DESC, created_at DESC, id ASC
     LIMIT ? OFFSET ?`,
    [...values, limit, offset],
  );

  return {
    total: Number(countRows[0]?.c ?? 0),
    limit,
    offset,
    items: (rows as ItemRow[]).map((r) => formatItem(r)),
  };
}

export async function countItems(closetIdRaw?: unknown, statusRaw?: unknown) {
  const closetId = await resolveDefaultClosetId(closetIdRaw);
  const status = asTrimmedString(statusRaw);
  const where = [`closet_id = ?`, ACTIVE_SQL];
  const values: unknown[] = [closetId];
  if (status) {
    if (!ITEM_STATUSES.has(status)) throw new WardrobeError('status 无效');
    where.push('status = ?');
    values.push(status);
  }
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT COUNT(*) AS c FROM wardrobe_items WHERE ${where.join(' AND ')}`,
    values,
  );
  return { count: Number(rows[0]?.c ?? 0) };
}

export async function getItemDetail(itemId: string, includeHistory = true) {
  const id = itemId.trim();
  if (!id) throw new WardrobeError('id 不能为空');
  const item = await getActiveItem(id);
  if (!item) throw new WardrobeError('单品不存在', 404);

  const category = await getActiveCategory(item.category_id);
  const result: Record<string, unknown> = {
    ...formatItem(item),
    category: category ? formatCategory(category) : null,
  };
  if (includeHistory) {
    result.wear_history_28d = await getItemWearHistory(id, 28);
  }
  return result;
}

export async function createItem(input: CreateItemInput, options?: SyncWriteOptions) {
  const name = asTrimmedString(input.name);
  if (!name) throw new WardrobeError('name 不能为空');
  const categoryId = asTrimmedString(input.category_id) || UNCATEGORIZED_CATEGORY_ID;
  const category = await getActiveCategory(categoryId);
  if (!category) throw new WardrobeError('分类不存在', 404);

  const closetId = await resolveDefaultClosetId(input.closet_id ?? category.closet_id);
  if (category.closet_id !== closetId) {
    throw new WardrobeError('分类不属于该衣橱');
  }

  const status = asTrimmedString(input.status) || 'active';
  if (!ITEM_STATUSES.has(status)) throw new WardrobeError('status 无效');

  const id = asTrimmedString(input.id) || randomUUID();
  const now = nowUtcMysql();
  const tagsJson = tagsToJsonText(input.tags_json);
  const extraData =
    input.extra_data == null
      ? null
      : typeof input.extra_data === 'string'
        ? asOptionalString(input.extra_data)
        : JSON.stringify(input.extra_data);

  try {
    await withSyncTransaction(async (conn) => {
      await conn.query(
        `INSERT INTO wardrobe_items
           (id, closet_id, category_id, name, brand, color, season, price_cents, currency,
            fit, warmth, sku_code, art_key, tint, tint2, line, tags_json, image_uri, cutout_uri,
            purchased_on, status, wear_count, last_worn_on, note, extra_data,
            created_at, updated_at, sync_status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, ?, ?, ?, ?, 'synced')`,
        [
          id,
          closetId,
          categoryId,
          name,
          asOptionalString(input.brand),
          asOptionalString(input.color),
          asOptionalString(input.season),
          asOptionalInt(input.price_cents),
          asTrimmedString(input.currency) || 'CNY',
          asOptionalString(input.fit),
          asOptionalString(input.warmth),
          asOptionalString(input.sku_code),
          asOptionalString(input.art_key),
          asOptionalString(input.tint),
          asOptionalString(input.tint2),
          asOptionalString(input.line),
          tagsJson,
          asOptionalString(input.image_uri),
          asOptionalString(input.cutout_uri),
          asOptionalString(input.purchased_on),
          status,
          asOptionalString(input.note),
          extraData,
          now,
          now,
        ],
      );
      const stamp = await stampLiveUpsert(conn, 'wardrobe_items', id, {
        mode: 'insert',
        mutationId: options?.mutationId,
      });
      await appendChangeLog(conn, [
        {
          tableName: 'wardrobe_items',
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
      throw new WardrobeError('单品已存在', 409);
    }
    throw err;
  }

  const created = await getActiveItem(id);
  if (!created) throw new WardrobeError('创建单品失败', 500);
  return formatItem(created);
}

export async function updateItem(
  itemId: string,
  input: UpdateItemInput,
  options?: SyncWriteOptions,
) {
  const id = itemId.trim();
  if (!id) throw new WardrobeError('id 不能为空');
  const existing = await getActiveItem(id);
  if (!existing) throw await throwTombstoneConflict(db, 'wardrobe_items', id);

  const updates: string[] = [];
  const values: unknown[] = [];

  if (input.category_id !== undefined) {
    const categoryId = asTrimmedString(input.category_id);
    if (!categoryId) throw new WardrobeError('category_id 不能为空');
    const category = await getActiveCategory(categoryId);
    if (!category) throw new WardrobeError('分类不存在', 404);
    if (category.closet_id !== existing.closet_id) {
      throw new WardrobeError('分类不属于该衣橱');
    }
    updates.push('category_id = ?');
    values.push(categoryId);
  }
  if (input.closet_id !== undefined) {
    const closetId = asTrimmedString(input.closet_id);
    if (!closetId) throw new WardrobeError('closet_id 不能为空');
    const closet = await getActiveCloset(closetId);
    if (!closet) throw new WardrobeError('衣橱不存在', 404);
    updates.push('closet_id = ?');
    values.push(closetId);
  }
  if (input.name !== undefined) {
    const name = asTrimmedString(input.name);
    if (!name) throw new WardrobeError('name 不能为空');
    updates.push('name = ?');
    values.push(name);
  }
  const stringFields = [
    'brand',
    'color',
    'season',
    'fit',
    'warmth',
    'sku_code',
    'art_key',
    'tint',
    'tint2',
    'line',
    'image_uri',
    'cutout_uri',
    'purchased_on',
    'note',
  ] as const;
  for (const key of stringFields) {
    if (input[key] !== undefined) {
      updates.push(`${key} = ?`);
      values.push(asOptionalString(input[key]));
    }
  }
  if (input.price_cents !== undefined) {
    updates.push('price_cents = ?');
    values.push(asOptionalInt(input.price_cents));
  }
  if (input.currency !== undefined) {
    updates.push('currency = ?');
    values.push(asTrimmedString(input.currency) || 'CNY');
  }
  if (input.tags_json !== undefined) {
    updates.push('tags_json = ?');
    values.push(tagsToJsonText(input.tags_json));
  }
  if (input.extra_data !== undefined) {
    updates.push('extra_data = ?');
    values.push(
      input.extra_data == null
        ? null
        : typeof input.extra_data === 'string'
          ? asOptionalString(input.extra_data)
          : JSON.stringify(input.extra_data),
    );
  }
  if (input.status !== undefined) {
    const status = asTrimmedString(input.status);
    if (!ITEM_STATUSES.has(status)) throw new WardrobeError('status 无效');
    updates.push('status = ?');
    values.push(status);
  }

  if (updates.length === 0) throw new WardrobeError('没有可更新的字段');

  const now = nowUtcMysql();
  updates.push(`updated_at = ?`, `sync_status = 'synced'`);
  values.push(now, id);

  await withSyncTransaction(async (conn) => {
    const [result] = await conn.query<ResultSetHeader>(
      `UPDATE wardrobe_items SET ${updates.join(', ')} WHERE id = ? AND ${ACTIVE_SQL}`,
      values,
    );
    if (result.affectedRows === 0) throw new WardrobeError('单品不存在', 404);
    const stamp = await stampLiveUpsert(conn, 'wardrobe_items', id, {
      mode: 'update',
      mutationId: options?.mutationId,
      expectedRev: options?.expectedRev,
    });
    await appendChangeLog(conn, [
      {
        tableName: 'wardrobe_items',
        recordPk: id,
        op: 'upsert',
        updatedAt: now,
        deviceId: options?.deviceId,
        serverRev: stamp.serverRev,
        mutationId: stamp.mutationId,
      },
    ]);
  });

  const updated = await getActiveItem(id);
  if (!updated) throw new WardrobeError('单品不存在', 404);
  return formatItem(updated);
}

export async function deleteItem(itemId: string, options?: SyncWriteOptions) {
  const id = itemId.trim();
  if (!id) throw new WardrobeError('id 不能为空');
  const existing = await getActiveItem(id);
  if (!existing) {
    return { id, deleted_at: formatDbDateTimeForApi(nowUtcMysql(), 'utc') ?? nowUtcMysql() };
  }

  const now = nowUtcMysql();
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const events: ChangeLogEvent[] = [];

    const [linkRows] = await conn.query<RowDataPacket[]>(
      `SELECT id FROM wardrobe_outfit_items WHERE item_id = ? AND ${ACTIVE_SQL}`,
      [id],
    );
    for (const row of linkRows) {
      const linkId = String(row.id);
      const del = await deleteLiveWithRevision(conn, 'wardrobe_outfit_items', linkId, {
        skipOcc: true,
      });
      if (del.kind === 'deleted') {
        pushEvent(events, 'wardrobe_outfit_items', linkId, 'delete', now, options, del);
      }
    }

    const itemDel = await deleteLiveWithRevision(conn, 'wardrobe_items', id, {
      mutationId: options?.mutationId,
      expectedRev: options?.expectedRev,
    });
    if (itemDel.kind === 'deleted') {
      events.unshift({
        tableName: 'wardrobe_items',
        recordPk: id,
        op: 'delete',
        updatedAt: now,
        deviceId: options?.deviceId,
        serverRev: itemDel.serverRev,
        mutationId: itemDel.mutationId,
      });
    }
    if (events.length) await appendChangeLog(conn, events);
    await conn.commit();
    await flushPendingSyncPublish(conn);
    return { id, deleted_at: formatDbDateTimeForApi(now, 'utc') ?? now };
  } catch (err) {
    discardPendingSyncPublish(conn);
    try {
      await conn.rollback();
    } catch {
      // ignore
    }
    throw err;
  } finally {
    conn.release();
  }
}
