/**
 * 聚合 B：场合 + 搭配（阶段 2.A）。
 * 穿着日志见 ./wear.ts（同聚合下切）。
 */
import { randomUUID } from 'crypto';
import type { ResultSetHeader, RowDataPacket } from 'mysql2';
import type { PoolConnection } from 'mysql2/promise';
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
  asOptionalString,
  asTrimmedString,
  formatItem,
  formatOccasion,
  formatOutfit,
  formatOutfitItem,
  nowUtcMysql,
  pushEvent,
} from './format.js';
import {
  getActiveCloset,
  getActiveItem,
  getActiveOccasion,
  getActiveOutfit,
  resolveDefaultClosetId,
} from './shared-reads.js';
import {
  ACTIVE_SQL,
  OCCASION_COLS,
  OUTFIT_COLS,
  OUTFIT_ITEM_COLS,
  OUTFIT_STATUSES,
  type CreateOutfitInput,
  type OccasionRow,
  type OutfitItemRow,
  type OutfitRow,
  type UpdateOutfitInput,
} from './types.js';

export type { CreateOutfitInput, UpdateOutfitInput };

// —— Occasions ——

export async function listOccasions() {
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT ${OCCASION_COLS} FROM wardrobe_occasions
     WHERE ${ACTIVE_SQL}
     ORDER BY sort_order ASC, created_at ASC, id ASC`,
  );
  return (rows as OccasionRow[]).map(formatOccasion);
}

export async function createOccasion(
  input: { id?: unknown; name: unknown; sort_order?: unknown },
  options?: SyncWriteOptions,
) {
  const name = asTrimmedString(input.name);
  if (!name) throw new WardrobeError('name 不能为空');
  const id = asTrimmedString(input.id) || randomUUID();
  const now = nowUtcMysql();

  try {
    await withSyncTransaction(async (conn) => {
      await conn.query(
        `INSERT INTO wardrobe_occasions
           (id, name, sort_order, is_builtin, created_at, updated_at, sync_status)
         VALUES (?, ?, ?, 0, ?, ?, 'synced')`,
        [id, name, asInt(input.sort_order, 1000), now, now],
      );
      const stamp = await stampLiveUpsert(conn, 'wardrobe_occasions', id, {
        mode: 'insert',
        mutationId: options?.mutationId,
      });
      await appendChangeLog(conn, [
        {
          tableName: 'wardrobe_occasions',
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
      throw new WardrobeError('场合已存在', 409);
    }
    throw err;
  }

  const created = await getActiveOccasion(id);
  if (!created) throw new WardrobeError('创建场合失败', 500);
  return formatOccasion(created);
}

export async function updateOccasion(
  occasionId: string,
  input: { name?: unknown; sort_order?: unknown },
  options?: SyncWriteOptions,
) {
  const id = occasionId.trim();
  if (!id) throw new WardrobeError('id 不能为空');
  const existing = await getActiveOccasion(id);
  if (!existing) throw await throwTombstoneConflict(db, 'wardrobe_occasions', id);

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
  if (updates.length === 0) throw new WardrobeError('没有可更新的字段');

  const now = nowUtcMysql();
  updates.push(`updated_at = ?`, `sync_status = 'synced'`);
  values.push(now, id);

  await withSyncTransaction(async (conn) => {
    const [result] = await conn.query<ResultSetHeader>(
      `UPDATE wardrobe_occasions SET ${updates.join(', ')} WHERE id = ? AND ${ACTIVE_SQL}`,
      values,
    );
    if (result.affectedRows === 0) throw new WardrobeError('场合不存在', 404);
    const stamp = await stampLiveUpsert(conn, 'wardrobe_occasions', id, {
      mode: 'update',
      mutationId: options?.mutationId,
      expectedRev: options?.expectedRev,
    });
    await appendChangeLog(conn, [
      {
        tableName: 'wardrobe_occasions',
        recordPk: id,
        op: 'upsert',
        updatedAt: now,
        deviceId: options?.deviceId,
        serverRev: stamp.serverRev,
        mutationId: stamp.mutationId,
      },
    ]);
  });

  const updated = await getActiveOccasion(id);
  if (!updated) throw new WardrobeError('场合不存在', 404);
  return formatOccasion(updated);
}

/** 删除场合：引用该场合的搭配清空 occasion_id */
export async function deleteOccasion(occasionId: string, options?: SyncWriteOptions) {
  const id = occasionId.trim();
  if (!id) throw new WardrobeError('id 不能为空');
  const existing = await getActiveOccasion(id);
  if (!existing) {
    return { id, deleted_at: formatDbDateTimeForApi(nowUtcMysql(), 'utc') ?? nowUtcMysql() };
  }
  if (Number(existing.is_builtin)) {
    throw new WardrobeError('不能删除内置场合');
  }

  const now = nowUtcMysql();
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const events: ChangeLogEvent[] = [];

    const [outfitRows] = await conn.query<RowDataPacket[]>(
      `SELECT id FROM wardrobe_outfits WHERE occasion_id = ? AND ${ACTIVE_SQL}`,
      [id],
    );
    for (const row of outfitRows) {
      const outfitId = String(row.id);
      await conn.query(
        `UPDATE wardrobe_outfits
         SET occasion_id = NULL, updated_at = ?, sync_status = 'synced'
         WHERE id = ? AND ${ACTIVE_SQL}`,
        [now, outfitId],
      );
      const stamp = await stampLiveUpsert(conn, 'wardrobe_outfits', outfitId, {
        mode: 'update',
        skipOcc: true,
      });
      pushEvent(events, 'wardrobe_outfits', outfitId, 'upsert', now, options, stamp);
    }

    const del = await deleteLiveWithRevision(conn, 'wardrobe_occasions', id, {
      mutationId: options?.mutationId,
      expectedRev: options?.expectedRev,
    });
    if (del.kind === 'deleted') {
      events.unshift({
        tableName: 'wardrobe_occasions',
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

// —— Outfits ——

export async function listOutfitItemRows(outfitId: string): Promise<OutfitItemRow[]> {
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT ${OUTFIT_ITEM_COLS} FROM wardrobe_outfit_items
     WHERE outfit_id = ? AND ${ACTIVE_SQL}
     ORDER BY sort_order ASC, created_at ASC, id ASC`,
    [outfitId],
  );
  return rows as OutfitItemRow[];
}

async function resolveOutfitItemIds(raw: unknown): Promise<string[]> {
  if (!Array.isArray(raw)) throw new WardrobeError('item_ids 须为数组');
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const v of raw) {
    const id = asTrimmedString(v);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const item = await getActiveItem(id);
    if (!item) throw new WardrobeError(`单品不存在: ${id}`, 404);
    ids.push(id);
  }
  return ids;
}

async function replaceOutfitItems(
  conn: PoolConnection,
  outfitId: string,
  itemIds: string[],
  now: string,
  options: SyncWriteOptions | undefined,
  events: ChangeLogEvent[],
) {
  const [existing] = await conn.query<RowDataPacket[]>(
    `SELECT id, item_id FROM wardrobe_outfit_items WHERE outfit_id = ? AND ${ACTIVE_SQL}`,
    [outfitId],
  );
  for (const row of existing) {
    const linkId = String(row.id);
    const del = await deleteLiveWithRevision(conn, 'wardrobe_outfit_items', linkId, {
      skipOcc: true,
    });
    if (del.kind === 'deleted') {
      pushEvent(events, 'wardrobe_outfit_items', linkId, 'delete', now, options, del);
    }
  }

  let order = 10;
  for (const itemId of itemIds) {
    const linkId = randomUUID();
    await conn.query(
      `INSERT INTO wardrobe_outfit_items
         (id, outfit_id, item_id, sort_order, created_at, updated_at, sync_status)
       VALUES (?, ?, ?, ?, ?, ?, 'synced')`,
      [linkId, outfitId, itemId, order, now, now],
    );
    const stamp = await stampLiveUpsert(conn, 'wardrobe_outfit_items', linkId, {
      mode: 'insert',
      skipOcc: true,
    });
    pushEvent(events, 'wardrobe_outfit_items', linkId, 'upsert', now, options, stamp);
    order += 10;
  }
}

export async function listOutfits(query: {
  closet_id?: unknown;
  occasion_id?: unknown;
  status?: unknown;
} = {}) {
  const closetId = await resolveDefaultClosetId(query.closet_id);
  const where = [`closet_id = ?`, ACTIVE_SQL];
  const values: unknown[] = [closetId];
  const occasionId = asTrimmedString(query.occasion_id);
  if (occasionId) {
    where.push('occasion_id = ?');
    values.push(occasionId);
  }
  const status = asTrimmedString(query.status);
  if (status) {
    if (!OUTFIT_STATUSES.has(status)) throw new WardrobeError('status 无效');
    where.push('status = ?');
    values.push(status);
  }

  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT ${OUTFIT_COLS} FROM wardrobe_outfits
     WHERE ${where.join(' AND ')}
     ORDER BY updated_at DESC, created_at DESC, id ASC`,
    values,
  );
  return (rows as OutfitRow[]).map((row) => formatOutfit(row));
}

export async function getOutfitDetail(outfitId: string) {
  const id = outfitId.trim();
  if (!id) throw new WardrobeError('id 不能为空');
  const outfit = await getActiveOutfit(id);
  if (!outfit) throw new WardrobeError('搭配不存在', 404);

  const links = await listOutfitItemRows(id);
  const items: ReturnType<typeof formatItem>[] = [];
  for (const link of links) {
    const item = await getActiveItem(link.item_id);
    if (item) items.push(formatItem(item));
  }
  const occasion = outfit.occasion_id ? await getActiveOccasion(outfit.occasion_id) : null;

  return {
    ...formatOutfit(outfit),
    occasion: occasion ? formatOccasion(occasion) : null,
    outfit_items: links.map(formatOutfitItem),
    items,
  };
}

function normalizeOutfitExtraData(raw: unknown): string | null {
  if (raw == null) return null;
  if (typeof raw === 'string') return asOptionalString(raw);
  return JSON.stringify(raw);
}

export async function createOutfit(input: CreateOutfitInput, options?: SyncWriteOptions) {
  const name = asTrimmedString(input.name);
  if (!name) throw new WardrobeError('name 不能为空');
  const closetId = await resolveDefaultClosetId(input.closet_id);
  const occasionId = asOptionalString(input.occasion_id);
  if (occasionId) {
    const occ = await getActiveOccasion(occasionId);
    if (!occ) throw new WardrobeError('场合不存在', 404);
  }
  const status = asTrimmedString(input.status) || 'active';
  if (!OUTFIT_STATUSES.has(status)) throw new WardrobeError('status 无效');

  const itemIds = input.item_ids === undefined ? [] : await resolveOutfitItemIds(input.item_ids);
  for (const itemId of itemIds) {
    const item = await getActiveItem(itemId);
    if (item && item.closet_id !== closetId) {
      throw new WardrobeError('搭配单品须属于同一衣橱');
    }
  }
  const coverItemId = asOptionalString(input.cover_item_id) ?? itemIds[0] ?? null;
  if (coverItemId && !itemIds.includes(coverItemId)) {
    const cover = await getActiveItem(coverItemId);
    if (!cover) throw new WardrobeError('封面单品不存在', 404);
  }

  const id = asTrimmedString(input.id) || randomUUID();
  const now = nowUtcMysql();
  const extraData = normalizeOutfitExtraData(input.extra_data);

  try {
    await withSyncTransaction(async (conn) => {
      const events: ChangeLogEvent[] = [];
      await conn.query(
        `INSERT INTO wardrobe_outfits
           (id, closet_id, name, occasion_id, note, cover_item_id, wear_count, last_worn_on,
            status, created_at, updated_at, sync_status, extra_data)
         VALUES (?, ?, ?, ?, ?, ?, 0, NULL, ?, ?, ?, 'synced', ?)`,
        [
          id,
          closetId,
          name,
          occasionId,
          asOptionalString(input.note),
          coverItemId,
          status,
          now,
          now,
          extraData,
        ],
      );
      const stamp = await stampLiveUpsert(conn, 'wardrobe_outfits', id, {
        mode: 'insert',
        mutationId: options?.mutationId,
      });
      pushEvent(events, 'wardrobe_outfits', id, 'upsert', now, options, stamp);
      await replaceOutfitItems(conn, id, itemIds, now, options, events);
      await appendChangeLog(conn, events);
    });
  } catch (err) {
    if ((err as { code?: string }).code === 'ER_DUP_ENTRY') {
      throw new WardrobeError('搭配已存在', 409);
    }
    throw err;
  }

  return getOutfitDetail(id);
}

export async function updateOutfit(
  outfitId: string,
  input: UpdateOutfitInput,
  options?: SyncWriteOptions,
) {
  const id = outfitId.trim();
  if (!id) throw new WardrobeError('id 不能为空');
  const existing = await getActiveOutfit(id);
  if (!existing) throw await throwTombstoneConflict(db, 'wardrobe_outfits', id);

  const updates: string[] = [];
  const values: unknown[] = [];

  if (input.name !== undefined) {
    const name = asTrimmedString(input.name);
    if (!name) throw new WardrobeError('name 不能为空');
    updates.push('name = ?');
    values.push(name);
  }
  if (input.closet_id !== undefined) {
    const closetId = asTrimmedString(input.closet_id);
    if (!closetId) throw new WardrobeError('closet_id 不能为空');
    const closet = await getActiveCloset(closetId);
    if (!closet) throw new WardrobeError('衣橱不存在', 404);
    updates.push('closet_id = ?');
    values.push(closetId);
  }
  if (input.occasion_id !== undefined) {
    const occasionId = asOptionalString(input.occasion_id);
    if (occasionId) {
      const occ = await getActiveOccasion(occasionId);
      if (!occ) throw new WardrobeError('场合不存在', 404);
    }
    updates.push('occasion_id = ?');
    values.push(occasionId);
  }
  if (input.note !== undefined) {
    updates.push('note = ?');
    values.push(asOptionalString(input.note));
  }
  if (input.cover_item_id !== undefined) {
    updates.push('cover_item_id = ?');
    values.push(asOptionalString(input.cover_item_id));
  }
  if (input.status !== undefined) {
    const status = asTrimmedString(input.status);
    if (!OUTFIT_STATUSES.has(status)) throw new WardrobeError('status 无效');
    updates.push('status = ?');
    values.push(status);
  }
  if (input.extra_data !== undefined) {
    updates.push('extra_data = ?');
    values.push(normalizeOutfitExtraData(input.extra_data));
  }

  const replaceItems = input.item_ids !== undefined;
  const itemIds = replaceItems ? await resolveOutfitItemIds(input.item_ids) : null;
  if (!replaceItems && updates.length === 0) {
    throw new WardrobeError('没有可更新的字段');
  }

  const now = nowUtcMysql();
  await withSyncTransaction(async (conn) => {
    const events: ChangeLogEvent[] = [];
    if (updates.length) {
      const setParts = [...updates, `updated_at = ?`, `sync_status = 'synced'`];
      const [result] = await conn.query<ResultSetHeader>(
        `UPDATE wardrobe_outfits SET ${setParts.join(', ')} WHERE id = ? AND ${ACTIVE_SQL}`,
        [...values, now, id],
      );
      if (result.affectedRows === 0) throw new WardrobeError('搭配不存在', 404);
    } else {
      await conn.query(
        `UPDATE wardrobe_outfits SET updated_at = ?, sync_status = 'synced' WHERE id = ? AND ${ACTIVE_SQL}`,
        [now, id],
      );
    }
    const stamp = await stampLiveUpsert(conn, 'wardrobe_outfits', id, {
      mode: 'update',
      mutationId: options?.mutationId,
      expectedRev: options?.expectedRev,
    });
    pushEvent(events, 'wardrobe_outfits', id, 'upsert', now, options, stamp);
    if (itemIds) {
      await replaceOutfitItems(conn, id, itemIds, now, options, events);
    }
    await appendChangeLog(conn, events);
  });

  return getOutfitDetail(id);
}

export async function deleteOutfit(outfitId: string, options?: SyncWriteOptions) {
  const id = outfitId.trim();
  if (!id) throw new WardrobeError('id 不能为空');
  const existing = await getActiveOutfit(id);
  if (!existing) {
    return { id, deleted_at: formatDbDateTimeForApi(nowUtcMysql(), 'utc') ?? nowUtcMysql() };
  }

  const now = nowUtcMysql();
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const events: ChangeLogEvent[] = [];

    const [linkRows] = await conn.query<RowDataPacket[]>(
      `SELECT id FROM wardrobe_outfit_items WHERE outfit_id = ? AND ${ACTIVE_SQL}`,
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

    const outfitDel = await deleteLiveWithRevision(conn, 'wardrobe_outfits', id, {
      mutationId: options?.mutationId,
      expectedRev: options?.expectedRev,
    });
    if (outfitDel.kind === 'deleted') {
      events.unshift({
        tableName: 'wardrobe_outfits',
        recordPk: id,
        op: 'delete',
        updatedAt: now,
        deviceId: options?.deviceId,
        serverRev: outfitDel.serverRev,
        mutationId: outfitDel.mutationId,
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

