/**
 * 跨聚合只读查询（getActive* / resolveDefaultClosetId / findBodyProfile）。
 * 其它聚合只应调本文件的只读导出，禁止跨聚合调 commands。
 */
import type { RowDataPacket } from 'mysql2';
import { db } from '../../db/index.js';
import { WARDROBE_DEFAULT_CLOSET_ID } from '../../db/ensure-wardrobe.js';
import { WardrobeError } from './errors.js';
import { asTrimmedString } from './format.js';
import {
  ACTIVE_SQL,
  BODY_COLS,
  CATEGORY_COLS,
  CLOSET_COLS,
  ITEM_COLS,
  OCCASION_COLS,
  OPTION_COLS,
  OUTFIT_COLS,
  WEAR_LOG_COLS,
  type BodyProfileRow,
  type CategoryRow,
  type ClosetRow,
  type ItemRow,
  type OccasionRow,
  type OptionRow,
  type OutfitRow,
  type WearLogRow,
} from './types.js';

export async function getActiveCloset(id: string): Promise<ClosetRow | null> {
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT ${CLOSET_COLS} FROM wardrobe_closets WHERE id = ? AND ${ACTIVE_SQL} LIMIT 1`,
    [id],
  );
  return (rows[0] as ClosetRow | undefined) ?? null;
}

export async function getActiveCategory(id: string): Promise<CategoryRow | null> {
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT ${CATEGORY_COLS} FROM wardrobe_categories WHERE id = ? AND ${ACTIVE_SQL} LIMIT 1`,
    [id],
  );
  return (rows[0] as CategoryRow | undefined) ?? null;
}

export async function getActiveOccasion(id: string): Promise<OccasionRow | null> {
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT ${OCCASION_COLS} FROM wardrobe_occasions WHERE id = ? AND ${ACTIVE_SQL} LIMIT 1`,
    [id],
  );
  return (rows[0] as OccasionRow | undefined) ?? null;
}

export async function getActiveItem(id: string): Promise<ItemRow | null> {
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT ${ITEM_COLS} FROM wardrobe_items WHERE id = ? AND ${ACTIVE_SQL} LIMIT 1`,
    [id],
  );
  return (rows[0] as ItemRow | undefined) ?? null;
}

export async function getActiveOutfit(id: string): Promise<OutfitRow | null> {
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT ${OUTFIT_COLS} FROM wardrobe_outfits WHERE id = ? AND ${ACTIVE_SQL} LIMIT 1`,
    [id],
  );
  return (rows[0] as OutfitRow | undefined) ?? null;
}

export async function getActiveWearLog(id: string): Promise<WearLogRow | null> {
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT ${WEAR_LOG_COLS} FROM wardrobe_wear_logs WHERE id = ? AND ${ACTIVE_SQL} LIMIT 1`,
    [id],
  );
  return (rows[0] as WearLogRow | undefined) ?? null;
}

export async function getActiveOption(id: string): Promise<OptionRow | null> {
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT ${OPTION_COLS} FROM wardrobe_option_values WHERE id = ? AND ${ACTIVE_SQL} LIMIT 1`,
    [id],
  );
  return (rows[0] as OptionRow | undefined) ?? null;
}

export async function resolveDefaultClosetId(closetIdRaw?: unknown): Promise<string> {
  const id = asTrimmedString(closetIdRaw);
  if (id) {
    const closet = await getActiveCloset(id);
    if (!closet) throw new WardrobeError('衣橱不存在', 404);
    return closet.id;
  }
  const preferred = await getActiveCloset(WARDROBE_DEFAULT_CLOSET_ID);
  if (preferred) return preferred.id;
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT id FROM wardrobe_closets
     WHERE ${ACTIVE_SQL}
     ORDER BY is_default DESC, sort_order ASC, created_at ASC
     LIMIT 1`,
  );
  const fallback = rows[0]?.id ? String(rows[0].id) : '';
  if (!fallback) throw new WardrobeError('尚无可用衣橱，请先创建', 404);
  return fallback;
}

export async function findBodyProfile(closetId: string | null): Promise<BodyProfileRow | null> {
  if (closetId) {
    const [rows] = await db.query<RowDataPacket[]>(
      `SELECT ${BODY_COLS} FROM wardrobe_body_profile
       WHERE closet_id = ? AND ${ACTIVE_SQL}
       ORDER BY updated_at DESC LIMIT 1`,
      [closetId],
    );
    if (rows[0]) return rows[0] as BodyProfileRow;
  }
  const [globalRows] = await db.query<RowDataPacket[]>(
    `SELECT ${BODY_COLS} FROM wardrobe_body_profile
     WHERE closet_id IS NULL AND ${ACTIVE_SQL}
     ORDER BY updated_at DESC LIMIT 1`,
  );
  return (globalRows[0] as BodyProfileRow | undefined) ?? null;
}
