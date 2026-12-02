/**
 * 聚合 B 子文件：穿着日志（阶段 2.A；outfits-wear ≥800 再下切）。
 * sync-helper-escape: wear cache 多表编排（stamp 单品/搭配 wear_count）。
 */
import { randomUUID } from 'crypto';
import type { RowDataPacket } from 'mysql2';
import type { PoolConnection } from 'mysql2/promise';
import { db } from '../../db/index.js';
import { isValidYmd } from '../../utils/ymd.js';
import {
  addDaysToYmd,
  formatDbDateTimeForApi,
  formatLocalYmdFromDate,
} from '../../utils/logical-day.js';
import {
  appendChangeLog,
  withSyncTransaction,
  type ChangeLogEvent,
  type SyncWriteOptions,
} from '../../platform/sync/sync-change-log.js';
import { deleteLiveWithRevision, stampLiveUpsert } from '../../platform/sync/sync-revision.js';
import { WardrobeError } from './errors.js';
import {
  asOptionalString,
  asTrimmedString,
  formatItem,
  formatOutfit,
  formatWearLog,
  mondayOf,
  normalizeWornOn,
  nowUtcMysql,
  pushEvent,
} from './format.js';
import { listOutfitItemRows } from './outfits-wear.js';
import {
  getActiveItem,
  getActiveOutfit,
  getActiveWearLog,
  resolveDefaultClosetId,
} from './shared-reads.js';
import {
  ACTIVE_SQL,
  WEAR_LOG_COLS,
  type WearLogRow,
} from './types.js';

// —— Wear ——

async function findActiveItemWearLog(
  conn: PoolConnection | typeof db,
  itemId: string,
  wornOn: string,
): Promise<WearLogRow | null> {
  const [rows] = await conn.query<RowDataPacket[]>(
    `SELECT ${WEAR_LOG_COLS} FROM wardrobe_wear_logs
     WHERE item_id = ? AND worn_on = ? AND source = 'item' AND ${ACTIVE_SQL}
     LIMIT 1`,
    [itemId, wornOn],
  );
  return (rows[0] as WearLogRow | undefined) ?? null;
}

async function findActiveOutfitWearLog(
  conn: PoolConnection | typeof db,
  outfitId: string,
  wornOn: string,
): Promise<WearLogRow | null> {
  const [rows] = await conn.query<RowDataPacket[]>(
    `SELECT ${WEAR_LOG_COLS} FROM wardrobe_wear_logs
     WHERE outfit_id = ? AND worn_on = ? AND source = 'outfit' AND ${ACTIVE_SQL}
     LIMIT 1`,
    [outfitId, wornOn],
  );
  return (rows[0] as WearLogRow | undefined) ?? null;
}

async function bumpItemWearCache(
  conn: PoolConnection,
  itemId: string,
  wornOn: string,
  now: string,
  options: SyncWriteOptions | undefined,
  events: ChangeLogEvent[],
) {
  await conn.query(
    `UPDATE wardrobe_items
     SET wear_count = wear_count + 1,
         last_worn_on = CASE
           WHEN last_worn_on IS NULL OR last_worn_on < ? THEN ?
           ELSE last_worn_on
         END,
         updated_at = ?,
         sync_status = 'synced'
     WHERE id = ? AND ${ACTIVE_SQL}`,
    [wornOn, wornOn, now, itemId],
  );
  const stamp = await stampLiveUpsert(conn, 'wardrobe_items', itemId, {
    mode: 'update',
    skipOcc: true,
  });
  pushEvent(events, 'wardrobe_items', itemId, 'upsert', now, options, stamp);
}

async function bumpOutfitWearCache(
  conn: PoolConnection,
  outfitId: string,
  wornOn: string,
  now: string,
  options: SyncWriteOptions | undefined,
  events: ChangeLogEvent[],
) {
  await conn.query(
    `UPDATE wardrobe_outfits
     SET wear_count = wear_count + 1,
         last_worn_on = CASE
           WHEN last_worn_on IS NULL OR last_worn_on < ? THEN ?
           ELSE last_worn_on
         END,
         updated_at = ?,
         sync_status = 'synced'
     WHERE id = ? AND ${ACTIVE_SQL}`,
    [wornOn, wornOn, now, outfitId],
  );
  const stamp = await stampLiveUpsert(conn, 'wardrobe_outfits', outfitId, {
    mode: 'update',
    skipOcc: true,
  });
  pushEvent(events, 'wardrobe_outfits', outfitId, 'upsert', now, options, stamp);
}

async function recalcItemWearCache(
  conn: PoolConnection,
  itemId: string,
  now: string,
  options: SyncWriteOptions | undefined,
  events: ChangeLogEvent[],
) {
  const [rows] = await conn.query<RowDataPacket[]>(
    `SELECT COUNT(*) AS c, MAX(worn_on) AS last_worn
     FROM wardrobe_wear_logs
     WHERE item_id = ? AND source = 'item' AND ${ACTIVE_SQL}`,
    [itemId],
  );
  const count = Number(rows[0]?.c ?? 0);
  const lastWorn = rows[0]?.last_worn == null ? null : String(rows[0].last_worn);
  await conn.query(
    `UPDATE wardrobe_items
     SET wear_count = ?, last_worn_on = ?, updated_at = ?, sync_status = 'synced'
     WHERE id = ? AND ${ACTIVE_SQL}`,
    [count, lastWorn, now, itemId],
  );
  const stamp = await stampLiveUpsert(conn, 'wardrobe_items', itemId, {
    mode: 'update',
    skipOcc: true,
  });
  pushEvent(events, 'wardrobe_items', itemId, 'upsert', now, options, stamp);
}

async function recalcOutfitWearCache(
  conn: PoolConnection,
  outfitId: string,
  now: string,
  options: SyncWriteOptions | undefined,
  events: ChangeLogEvent[],
) {
  const [rows] = await conn.query<RowDataPacket[]>(
    `SELECT COUNT(*) AS c, MAX(worn_on) AS last_worn
     FROM wardrobe_wear_logs
     WHERE outfit_id = ? AND source = 'outfit' AND ${ACTIVE_SQL}`,
    [outfitId],
  );
  const count = Number(rows[0]?.c ?? 0);
  const lastWorn = rows[0]?.last_worn == null ? null : String(rows[0].last_worn);
  await conn.query(
    `UPDATE wardrobe_outfits
     SET wear_count = ?, last_worn_on = ?, updated_at = ?, sync_status = 'synced'
     WHERE id = ? AND ${ACTIVE_SQL}`,
    [count, lastWorn, now, outfitId],
  );
  const stamp = await stampLiveUpsert(conn, 'wardrobe_outfits', outfitId, {
    mode: 'update',
    skipOcc: true,
  });
  pushEvent(events, 'wardrobe_outfits', outfitId, 'upsert', now, options, stamp);
}

export async function wearItem(
  input: { item_id: unknown; worn_on?: unknown; note?: unknown },
  options?: SyncWriteOptions,
) {
  const itemId = asTrimmedString(input.item_id);
  if (!itemId) throw new WardrobeError('item_id 不能为空');
  const item = await getActiveItem(itemId);
  if (!item) throw new WardrobeError('单品不存在', 404);
  const wornOn = normalizeWornOn(input.worn_on);
  const note = asOptionalString(input.note);

  const existing = await findActiveItemWearLog(db, itemId, wornOn);
  if (existing) {
    return { created: false, log: formatWearLog(existing), item: formatItem(item) };
  }

  const logId = randomUUID();
  const now = nowUtcMysql();

  await withSyncTransaction(async (conn) => {
    const again = await findActiveItemWearLog(conn, itemId, wornOn);
    if (again) return;

    const events: ChangeLogEvent[] = [];
    await conn.query(
      `INSERT INTO wardrobe_wear_logs
         (id, closet_id, worn_on, source, item_id, outfit_id, note, created_at, updated_at, sync_status)
       VALUES (?, ?, ?, 'item', ?, NULL, ?, ?, ?, 'synced')`,
      [logId, item.closet_id, wornOn, itemId, note, now, now],
    );
    const stamp = await stampLiveUpsert(conn, 'wardrobe_wear_logs', logId, {
      mode: 'insert',
      mutationId: options?.mutationId,
    });
    pushEvent(events, 'wardrobe_wear_logs', logId, 'upsert', now, options, stamp);
    await bumpItemWearCache(conn, itemId, wornOn, now, options, events);
    await appendChangeLog(conn, events);
  });

  const log = await getActiveWearLog(logId);
  const updatedItem = await getActiveItem(itemId);
  return {
    created: true,
    log: log ? formatWearLog(log) : null,
    item: updatedItem ? formatItem(updatedItem) : formatItem(item),
  };
}

export async function wearOutfit(
  input: { outfit_id: unknown; worn_on?: unknown; note?: unknown },
  options?: SyncWriteOptions,
) {
  const outfitId = asTrimmedString(input.outfit_id);
  if (!outfitId) throw new WardrobeError('outfit_id 不能为空');
  const outfit = await getActiveOutfit(outfitId);
  if (!outfit) throw new WardrobeError('搭配不存在', 404);
  const wornOn = normalizeWornOn(input.worn_on);
  const note = asOptionalString(input.note);

  const existing = await findActiveOutfitWearLog(db, outfitId, wornOn);
  if (existing) {
    return {
      created: false,
      log: formatWearLog(existing),
      outfit: formatOutfit(outfit),
      item_logs: [] as ReturnType<typeof formatWearLog>[],
    };
  }

  const links = await listOutfitItemRows(outfitId);
  const outfitLogId = randomUUID();
  const now = nowUtcMysql();
  const itemLogIds: string[] = [];

  await withSyncTransaction(async (conn) => {
    const again = await findActiveOutfitWearLog(conn, outfitId, wornOn);
    if (again) return;

    const events: ChangeLogEvent[] = [];
    await conn.query(
      `INSERT INTO wardrobe_wear_logs
         (id, closet_id, worn_on, source, item_id, outfit_id, note, created_at, updated_at, sync_status)
       VALUES (?, ?, ?, 'outfit', NULL, ?, ?, ?, ?, 'synced')`,
      [outfitLogId, outfit.closet_id, wornOn, outfitId, note, now, now],
    );
    const outfitStamp = await stampLiveUpsert(conn, 'wardrobe_wear_logs', outfitLogId, {
      mode: 'insert',
      mutationId: options?.mutationId,
    });
    pushEvent(events, 'wardrobe_wear_logs', outfitLogId, 'upsert', now, options, outfitStamp);
    await bumpOutfitWearCache(conn, outfitId, wornOn, now, options, events);

    for (const link of links) {
      const itemId = link.item_id;
      const itemExists = await findActiveItemWearLog(conn, itemId, wornOn);
      if (itemExists) continue;
      const itemLogId = randomUUID();
      itemLogIds.push(itemLogId);
      await conn.query(
        `INSERT INTO wardrobe_wear_logs
           (id, closet_id, worn_on, source, item_id, outfit_id, note, created_at, updated_at, sync_status)
         VALUES (?, ?, ?, 'item', ?, ?, ?, ?, ?, 'synced')`,
        [itemLogId, outfit.closet_id, wornOn, itemId, outfitId, note, now, now],
      );
      const stamp = await stampLiveUpsert(conn, 'wardrobe_wear_logs', itemLogId, {
        mode: 'insert',
        skipOcc: true,
      });
      pushEvent(events, 'wardrobe_wear_logs', itemLogId, 'upsert', now, options, stamp);
      await bumpItemWearCache(conn, itemId, wornOn, now, options, events);
    }

    await appendChangeLog(conn, events);
  });

  const log = await getActiveWearLog(outfitLogId);
  const itemLogs: ReturnType<typeof formatWearLog>[] = [];
  for (const lid of itemLogIds) {
    const row = await getActiveWearLog(lid);
    if (row) itemLogs.push(formatWearLog(row));
  }
  const updatedOutfit = await getActiveOutfit(outfitId);
  return {
    created: true,
    log: log ? formatWearLog(log) : null,
    outfit: updatedOutfit ? formatOutfit(updatedOutfit) : formatOutfit(outfit),
    item_logs: itemLogs,
  };
}

export async function deleteWearLog(logIdRaw: string, options?: SyncWriteOptions) {
  const id = logIdRaw.trim();
  if (!id) throw new WardrobeError('id 不能为空');
  const existing = await getActiveWearLog(id);
  if (!existing) {
    return { id, deleted_at: formatDbDateTimeForApi(nowUtcMysql(), 'utc') ?? nowUtcMysql() };
  }

  const now = nowUtcMysql();
  await withSyncTransaction(async (conn) => {
    const events: ChangeLogEvent[] = [];
    const del = await deleteLiveWithRevision(conn, 'wardrobe_wear_logs', id, {
      mutationId: options?.mutationId,
      expectedRev: options?.expectedRev,
    });
    if (del.kind === 'deleted') {
      pushEvent(events, 'wardrobe_wear_logs', id, 'delete', now, options, del);
    }
    if (existing.source === 'item' && existing.item_id) {
      await recalcItemWearCache(conn, existing.item_id, now, options, events);
    }
    if (existing.source === 'outfit' && existing.outfit_id) {
      await recalcOutfitWearCache(conn, existing.outfit_id, now, options, events);
    }
    if (events.length) await appendChangeLog(conn, events);
  });

  return { id, deleted_at: formatDbDateTimeForApi(now, 'utc') ?? now };
}

export async function getWearWeek(closetIdRaw?: unknown, anchorRaw?: unknown) {
  const closetId = await resolveDefaultClosetId(closetIdRaw);
  const anchor = asTrimmedString(anchorRaw) || formatLocalYmdFromDate(new Date());
  if (!isValidYmd(anchor)) throw new WardrobeError('anchor 须为 YYYY-MM-DD');
  const weekStart = mondayOf(anchor);
  const weekEnd = addDaysToYmd(weekStart, 6);

  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT worn_on FROM wardrobe_wear_logs
     WHERE closet_id = ? AND worn_on >= ? AND worn_on <= ? AND ${ACTIVE_SQL}`,
    [closetId, weekStart, weekEnd],
  );
  const wornSet = new Set(rows.map((r) => String(r.worn_on)));
  const days = Array.from({ length: 7 }, (_, i) => {
    const ymd = addDaysToYmd(weekStart, i);
    return { ymd, worn: wornSet.has(ymd) };
  });
  const wornDaysThisWeek = days.filter((d) => d.worn).length;

  // 连续天数：从今天（或 anchor）往前数有穿着的天
  const today = formatLocalYmdFromDate(new Date());
  let streak = 0;
  let cursor = today;
  for (let i = 0; i < 400; i += 1) {
    const [dayRows] = await db.query<RowDataPacket[]>(
      `SELECT 1 AS ok FROM wardrobe_wear_logs
       WHERE closet_id = ? AND worn_on = ? AND ${ACTIVE_SQL}
       LIMIT 1`,
      [closetId, cursor],
    );
    if (!dayRows[0]) break;
    streak += 1;
    cursor = addDaysToYmd(cursor, -1);
  }

  return {
    closet_id: closetId,
    anchor,
    week_start: weekStart,
    week_end: weekEnd,
    days,
    worn_days_this_week: wornDaysThisWeek,
    streak_days: streak,
  };
}

export async function getItemWearHistory(itemIdRaw: string, days = 28) {
  const itemId = itemIdRaw.trim();
  if (!itemId) throw new WardrobeError('id 不能为空');
  const item = await getActiveItem(itemId);
  if (!item) throw new WardrobeError('单品不存在', 404);

  const end = formatLocalYmdFromDate(new Date());
  const start = addDaysToYmd(end, -(Math.max(days, 1) - 1));
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT worn_on FROM wardrobe_wear_logs
     WHERE item_id = ? AND source = 'item' AND worn_on >= ? AND worn_on <= ? AND ${ACTIVE_SQL}`,
    [itemId, start, end],
  );
  const worn = new Set(rows.map((r) => String(r.worn_on)));
  const sequence: boolean[] = [];
  const dates: string[] = [];
  for (let i = 0; i < days; i += 1) {
    const ymd = addDaysToYmd(start, i);
    dates.push(ymd);
    sequence.push(worn.has(ymd));
  }
  return {
    item_id: itemId,
    start,
    end,
    days,
    dates,
    sequence,
    worn_dates: dates.filter((_, i) => sequence[i]),
  };
}

