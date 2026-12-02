/**
 * 衣橱统计读模型（阶段 2.A）：只读，零 commands。
 */
import type { RowDataPacket } from 'mysql2';
import { db } from '../../db/index.js';
import { formatItem } from './format.js';
import { resolveDefaultClosetId } from './shared-reads.js';
import { ACTIVE_SQL, ITEM_COLS, type ItemRow } from './types.js';

// —— Stats ——

export async function getStatsSummary(closetIdRaw?: unknown) {
  const closetId = await resolveDefaultClosetId(closetIdRaw);

  const [catRows] = await db.query<RowDataPacket[]>(
    `SELECT c.id AS category_id, c.name AS category_name, COUNT(i.id) AS item_count
     FROM wardrobe_categories c
     LEFT JOIN wardrobe_items i
       ON i.category_id = c.id AND i.closet_id = ?
      AND (i.sync_status IS NULL OR i.sync_status != 'pending_delete')
      AND i.status = 'active'
     WHERE c.closet_id = ?
       AND (c.sync_status IS NULL OR c.sync_status != 'pending_delete')
     GROUP BY c.id, c.name, c.sort_order
     ORDER BY item_count DESC, c.sort_order ASC`,
    [closetId, closetId],
  );

  const [seasonRows] = await db.query<RowDataPacket[]>(
    `SELECT COALESCE(NULLIF(TRIM(season), ''), '未填') AS season, COUNT(*) AS item_count
     FROM wardrobe_items
     WHERE closet_id = ? AND ${ACTIVE_SQL} AND status = 'active'
     GROUP BY COALESCE(NULLIF(TRIM(season), ''), '未填')
     ORDER BY item_count DESC`,
    [closetId],
  );

  const [colorRows] = await db.query<RowDataPacket[]>(
    `SELECT COALESCE(NULLIF(TRIM(color), ''), '未填') AS color, COUNT(*) AS item_count
     FROM wardrobe_items
     WHERE closet_id = ? AND ${ACTIVE_SQL} AND status = 'active'
     GROUP BY COALESCE(NULLIF(TRIM(color), ''), '未填')
     ORDER BY item_count DESC
     LIMIT 20`,
    [closetId],
  );

  const [topWornRows] = await db.query<RowDataPacket[]>(
    `SELECT ${ITEM_COLS}
     FROM wardrobe_items
     WHERE closet_id = ? AND ${ACTIVE_SQL} AND status = 'active'
     ORDER BY wear_count DESC, last_worn_on DESC, updated_at DESC
     LIMIT 10`,
    [closetId],
  );

  const [totalRows] = await db.query<RowDataPacket[]>(
    `SELECT COUNT(*) AS c FROM wardrobe_items
     WHERE closet_id = ? AND ${ACTIVE_SQL} AND status = 'active'`,
    [closetId],
  );

  return {
    closet_id: closetId,
    item_total: Number(totalRows[0]?.c ?? 0),
    by_category: catRows.map((r) => ({
      category_id: String(r.category_id),
      category_name: String(r.category_name),
      item_count: Number(r.item_count) || 0,
    })),
    by_season: seasonRows.map((r) => ({
      season: String(r.season),
      item_count: Number(r.item_count) || 0,
    })),
    by_color: colorRows.map((r) => ({
      color: String(r.color),
      item_count: Number(r.item_count) || 0,
    })),
    top_worn_items: (topWornRows as ItemRow[]).map((r) => formatItem(r)),
  };
}
