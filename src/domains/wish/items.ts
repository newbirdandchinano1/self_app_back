import { randomUUID } from 'crypto';
import type { RowDataPacket } from 'mysql2';
import { db } from '../../db/index.js';
import { formatDbDateTimeForApi } from '../../utils/logical-day.js';
import { asPoints } from '../points/points.js';
import { nowUtcMysql } from '../points/wallet.js';
import {
  appendChangeLog,
  withSyncTransaction,
  type ChangeLogEvent,
  type SyncWriteOptions,
} from '../../platform/sync/sync-change-log.js';
import { deleteLiveWithRevision, stampLiveUpsert, throwTombstoneConflict } from '../../platform/sync/sync-revision.js';
import { WishBoardError } from './errors.js';
import {
  mergeWishBoardRedeemConditions,
  serializeWishBoardExtraData,
  type WishBoardRedeemConditionsInput,
} from './redeem-conditions.js';

export interface WishBoardItemRecord {
  id: string;
  title: string;
  description: string | null;
  cost_points: number;
  note: string | null;
  icon_key: string | null;
  wish_type: 'once' | 'repeat';
  status: 'active' | 'redeemed';
  redeemed_at: string | null;
  sort_order: number;
  created_at: string;
  updated_at: string;
  sync_status: string;
  extra_data: unknown;
}

export interface CreateWishBoardItemInput {
  id?: string | null;
  title: string;
  description?: string | null;
  cost_points?: number | null;
  note?: string | null;
  icon_key?: string | null;
  wish_type?: string | null;
  sort_order?: number | null;
  /** 含 redeem_conditions 等扩展字段 */
  extra_data?: unknown;
  /** 写入 extra_data.redeem_conditions（优先于 extra_data 内同名字段） */
  redeem_conditions?: WishBoardRedeemConditionsInput | null;
}

export interface UpdateWishBoardItemInput {
  title?: string | null;
  description?: string | null;
  cost_points?: number | null;
  note?: string | null;
  icon_key?: string | null;
  wish_type?: string | null;
  sort_order?: number | null;
  extra_data?: unknown;
  /** 写入 extra_data.redeem_conditions；传 null 清除全部附加条件 */
  redeem_conditions?: WishBoardRedeemConditionsInput | null;
}

export interface RedeemedWishRecord {
  ledger_id: string;
  wish_id: string;
  delta: number;
  balance_after: number;
  redeemed_at: string;
  title: string | null;
  description: string | null;
  cost_points: number | null;
  note: string | null;
  icon_key: string | null;
  wish_type: 'once' | 'repeat' | null;
  status: 'active' | 'redeemed' | null;
}

function newWishId(): string {
  return randomUUID();
}

function normalizeTitle(raw: unknown): string {
  const title = String(raw ?? '').trim();
  if (!title || [...title].length > 80) {
    throw new WishBoardError('心愿名称无效', 400, { ok: false, error: '心愿名称无效' });
  }
  return title;
}

function normalizeCostPoints(raw: unknown, fallback = 0): number {
  const value = raw == null || raw === '' ? fallback : raw;
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n) || n < 0) {
    throw new WishBoardError('所需积分无效', 400, { ok: false, error: '所需积分无效' });
  }
  return asPoints(n);
}

function normalizeOptionalText(raw: unknown, field: string, maxChars: number): string | null {
  if (raw == null || raw === '') return null;
  const text = String(raw);
  if ([...text].length > maxChars) {
    throw new WishBoardError(`${field} 最多 ${maxChars} 字`, 400, {
      ok: false,
      error: `${field} 最多 ${maxChars} 字`,
    });
  }
  return text;
}

function mapWishRow(row: RowDataPacket): WishBoardItemRecord {
  const wishType: 'once' | 'repeat' = row.wish_type === 'repeat' ? 'repeat' : 'once';
  const status: 'active' | 'redeemed' = row.status === 'redeemed' ? 'redeemed' : 'active';
  return {
    id: String(row.id),
    title: String(row.title ?? ''),
    description: row.description == null ? null : String(row.description),
    cost_points: Number(row.cost_points ?? 0),
    note: row.note == null ? null : String(row.note),
    icon_key: row.icon_key == null ? null : String(row.icon_key),
    wish_type: wishType,
    status,
    redeemed_at: formatDbDateTimeForApi(row.redeemed_at, 'utc'),
    sort_order: Number(row.sort_order ?? 1000),
    created_at: formatDbDateTimeForApi(row.created_at, 'utc') ?? String(row.created_at),
    updated_at: formatDbDateTimeForApi(row.updated_at, 'utc') ?? String(row.updated_at),
    sync_status: row.sync_status == null ? 'synced' : String(row.sync_status),
    extra_data: row.extra_data ?? null,
  };
}

const WISH_SELECT = `SELECT id, title, description, cost_points, note, icon_key, wish_type,
        status, redeemed_at, sort_order, created_at, updated_at, sync_status, extra_data
     FROM wish_board_items`;

/** 添加新心愿（id 可选；未传则服务端生成 UUID） */
export async function createWishBoardItem(
  input: CreateWishBoardItemInput,
  options?: SyncWriteOptions,
): Promise<WishBoardItemRecord> {
  const title = normalizeTitle(input.title);
  const costPoints = normalizeCostPoints(input.cost_points, 0);
  let description = normalizeOptionalText(input.description, 'description', 8000);
  let note = normalizeOptionalText(input.note, 'note', 8000);
  if (description == null && note != null) description = note;
  else if (note == null && description != null) note = description;

  const iconRaw = input.icon_key == null ? '' : String(input.icon_key).trim();
  const iconKey = iconRaw || 'card-giftcard';
  if (iconKey.length > 64) {
    throw new WishBoardError('icon_key 最多 64 字', 400, { ok: false, error: 'icon_key 最多 64 字' });
  }

  const wishTypeRaw = String(input.wish_type ?? 'once').trim() || 'once';
  if (wishTypeRaw !== 'once' && wishTypeRaw !== 'repeat') {
    throw new WishBoardError('心愿类型无效', 400, { ok: false, error: '心愿类型无效' });
  }

  let sortOrder = 1000;
  if (input.sort_order != null && input.sort_order !== ('' as unknown)) {
    const n = typeof input.sort_order === 'number' ? input.sort_order : Number(input.sort_order);
    if (!Number.isFinite(n) || !Number.isInteger(n)) {
      throw new WishBoardError('sort_order 必须为整数', 400, {
        ok: false,
        error: 'sort_order 必须为整数',
      });
    }
    sortOrder = n;
  }

  const id =
    input.id != null && String(input.id).trim() !== ''
      ? String(input.id).trim()
      : newWishId();
  if (id.length > 36) {
    throw new WishBoardError('id 最多 36 字', 400, { ok: false, error: 'id 最多 36 字' });
  }

  let extraPayload: unknown = Object.prototype.hasOwnProperty.call(input, 'extra_data')
    ? input.extra_data
    : null;
  if (Object.prototype.hasOwnProperty.call(input, 'redeem_conditions')) {
    extraPayload = mergeWishBoardRedeemConditions(extraPayload, input.redeem_conditions);
  }
  const extraData = serializeWishBoardExtraData(extraPayload);

  const now = nowUtcMysql();
  try {
    await withSyncTransaction(async (conn) => {
      await conn.query(
        `INSERT INTO wish_board_items
          (id, title, description, cost_points, note, icon_key, wish_type, status,
           redeemed_at, sort_order, created_at, updated_at, sync_status, extra_data)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'active', NULL, ?, ?, ?, 'synced', ?)`,
        [
          id,
          title,
          description,
          costPoints,
          note,
          iconKey,
          wishTypeRaw,
          sortOrder,
          now,
          now,
          extraData,
        ],
      );
      const stamp = await stampLiveUpsert(conn, 'wish_board_items', id, {
        mode: 'insert',
        mutationId: options?.mutationId,
      });
      await appendChangeLog(conn, [
        {
          tableName: 'wish_board_items',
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
      throw new WishBoardError('心愿已存在', 409, { ok: false, error: '心愿已存在' });
    }
    throw err;
  }

  const item = await getWishBoardItem(id);
  if (!item) {
    throw new WishBoardError('创建失败', 500, { ok: false, error: '创建失败' });
  }
  return item;
}

/**
 * 更新心愿元数据（标题/积分/图标等）。
 * 禁止经此接口改 status / redeemed_at（兑换须走 redeem）。
 * 已兑换的 once 心愿不可再改名称、积分、兑换条件。
 */
export async function updateWishBoardItem(
  wishId: string,
  input: UpdateWishBoardItemInput,
  options?: SyncWriteOptions,
): Promise<WishBoardItemRecord> {
  const id = String(wishId ?? '').trim();
  if (!id) {
    throw new WishBoardError('参数缺失', 400, { ok: false, error: '参数缺失' });
  }

  const existing = await getWishBoardItem(id);
  if (!existing) {
    throw await throwTombstoneConflict(db, 'wish_board_items', id);
  }

  const title =
    input.title !== undefined && input.title != null ? normalizeTitle(input.title) : existing.title;
  const costPoints =
    input.cost_points !== undefined && input.cost_points != null
      ? normalizeCostPoints(input.cost_points, existing.cost_points)
      : existing.cost_points;

  let description = existing.description;
  let note = existing.note;
  if (Object.prototype.hasOwnProperty.call(input, 'description')) {
    description = normalizeOptionalText(input.description, 'description', 8000);
  }
  if (Object.prototype.hasOwnProperty.call(input, 'note')) {
    note = normalizeOptionalText(input.note, 'note', 8000);
  }
  if (
    Object.prototype.hasOwnProperty.call(input, 'description') &&
    !Object.prototype.hasOwnProperty.call(input, 'note')
  ) {
    note = description;
  } else if (
    Object.prototype.hasOwnProperty.call(input, 'note') &&
    !Object.prototype.hasOwnProperty.call(input, 'description')
  ) {
    description = note;
  }

  let iconKey = existing.icon_key ?? 'card-giftcard';
  if (Object.prototype.hasOwnProperty.call(input, 'icon_key')) {
    const iconRaw = input.icon_key == null ? '' : String(input.icon_key).trim();
    iconKey = iconRaw || 'card-giftcard';
    if (iconKey.length > 64) {
      throw new WishBoardError('icon_key 最多 64 字', 400, { ok: false, error: 'icon_key 最多 64 字' });
    }
  }

  let wishType = existing.wish_type;
  if (input.wish_type != null && String(input.wish_type).trim() !== '') {
    const wishTypeRaw = String(input.wish_type).trim();
    if (wishTypeRaw !== 'once' && wishTypeRaw !== 'repeat') {
      throw new WishBoardError('心愿类型无效', 400, { ok: false, error: '心愿类型无效' });
    }
    wishType = wishTypeRaw;
  }

  let sortOrder = existing.sort_order;
  if (input.sort_order != null && input.sort_order !== ('' as unknown)) {
    const n = typeof input.sort_order === 'number' ? input.sort_order : Number(input.sort_order);
    if (!Number.isFinite(n) || !Number.isInteger(n)) {
      throw new WishBoardError('sort_order 必须为整数', 400, {
        ok: false,
        error: 'sort_order 必须为整数',
      });
    }
    sortOrder = n;
  }

  let extraPayload: unknown = existing.extra_data;
  if (Object.prototype.hasOwnProperty.call(input, 'extra_data')) {
    extraPayload = input.extra_data;
  }
  if (Object.prototype.hasOwnProperty.call(input, 'redeem_conditions')) {
    extraPayload = mergeWishBoardRedeemConditions(extraPayload, input.redeem_conditions);
  }
  const extraData =
    Object.prototype.hasOwnProperty.call(input, 'extra_data') ||
    Object.prototype.hasOwnProperty.call(input, 'redeem_conditions')
      ? serializeWishBoardExtraData(extraPayload)
      : existing.extra_data == null
        ? null
        : typeof existing.extra_data === 'string'
          ? existing.extra_data
          : JSON.stringify(existing.extra_data);

  if (existing.status === 'redeemed') {
    const existingExtra =
      existing.extra_data == null
        ? null
        : typeof existing.extra_data === 'string'
          ? existing.extra_data
          : JSON.stringify(existing.extra_data);
    const coreChanged =
      title !== existing.title ||
      costPoints !== existing.cost_points ||
      (extraData ?? null) !== (existingExtra ?? null);
    if (coreChanged) {
      throw new WishBoardError('已兑换的心愿不可再改名称、积分或兑换条件', 400, {
        ok: false,
        error: '已兑换的心愿不可再改名称、积分或兑换条件',
      });
    }
  }

  const now = nowUtcMysql();
  await withSyncTransaction(async (conn) => {
    await conn.query(
      `UPDATE wish_board_items SET
         title = ?, description = ?, cost_points = ?, note = ?, icon_key = ?, wish_type = ?,
         sort_order = ?, extra_data = ?, updated_at = ?, sync_status = 'synced'
       WHERE id = ?`,
      [title, description, costPoints, note, iconKey, wishType, sortOrder, extraData, now, id],
    );
    const stamp = await stampLiveUpsert(conn, 'wish_board_items', id, {
      mode: 'update',
      mutationId: options?.mutationId,
      expectedRev: options?.expectedRev,
    });
    await appendChangeLog(conn, [
      {
        tableName: 'wish_board_items',
        recordPk: id,
        op: 'upsert',
        updatedAt: now,
        deviceId: options?.deviceId,
        serverRev: stamp.serverRev,
        mutationId: stamp.mutationId,
      },
    ]);
  });

  const item = await getWishBoardItem(id);
  if (!item) {
    throw new WishBoardError('更新失败', 500, { ok: false, error: '更新失败' });
  }
  return item;
}

export async function getWishBoardItem(id: string): Promise<WishBoardItemRecord | null> {
  const [rows] = await db.query<RowDataPacket[]>(`${WISH_SELECT} WHERE id = ? LIMIT 1`, [
    id.trim(),
  ]);
  const row = rows[0];
  return row ? mapWishRow(row) : null;
}

/** 心愿列表：status=active（含可重复兑换的 repeat 心愿） */
export async function listActiveWishBoardItems(): Promise<WishBoardItemRecord[]> {
  const [rows] = await db.query<RowDataPacket[]>(
    `${WISH_SELECT}
     WHERE status = 'active'
     ORDER BY sort_order ASC, updated_at DESC, id ASC`,
  );
  return rows.map(mapWishRow);
}

/**
 * 已兑换列表：以 wish_redeem 流水为准（含 repeat 每次兑换）。
 * 左连心愿表以带回标题等信息；心愿已删时 title 等为 null。
 */
export async function listRedeemedWishBoardItems(): Promise<RedeemedWishRecord[]> {
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT
        l.id AS ledger_id,
        l.ref_id AS wish_id,
        l.delta,
        l.balance_after,
        l.created_at AS redeemed_at,
        w.title,
        w.description,
        w.cost_points,
        w.note,
        w.icon_key,
        w.wish_type,
        w.status
     FROM points_ledger l
     LEFT JOIN wish_board_items w ON w.id = l.ref_id
     WHERE l.reason = 'wish_redeem'
     ORDER BY l.created_at DESC, l.id DESC`,
  );

  return rows.map((row) => {
    const wishType =
      row.wish_type == null
        ? null
        : row.wish_type === 'repeat'
          ? ('repeat' as const)
          : ('once' as const);
    const status =
      row.status == null
        ? null
        : row.status === 'redeemed'
          ? ('redeemed' as const)
          : ('active' as const);
    return {
      ledger_id: String(row.ledger_id),
      wish_id: String(row.wish_id ?? ''),
      delta: Number(row.delta ?? 0),
      balance_after: Number(row.balance_after ?? 0),
      redeemed_at: formatDbDateTimeForApi(row.redeemed_at, 'utc') ?? String(row.redeemed_at),
      title: row.title == null ? null : String(row.title),
      description: row.description == null ? null : String(row.description),
      cost_points: row.cost_points == null ? null : Number(row.cost_points),
      note: row.note == null ? null : String(row.note),
      icon_key: row.icon_key == null ? null : String(row.icon_key),
      wish_type: wishType,
      status,
    };
  });
}

/** 删除心愿（按 id；不退回积分） */
export async function deleteWishBoardItem(
  wishId: string,
  options?: SyncWriteOptions,
): Promise<{ deleted: true; id: string }> {
  const id = wishId.trim();
  if (!id) {
    throw new WishBoardError('参数缺失', 400, { ok: false, error: '参数缺失' });
  }

  await withSyncTransaction(async (conn) => {
    const del = await deleteLiveWithRevision(conn, 'wish_board_items', id, {
      mutationId: options?.mutationId,
      expectedRev: options?.expectedRev,
    });
    if (del.kind === 'already_gone') {
      return;
    }
    await appendChangeLog(conn, [
      {
        tableName: 'wish_board_items',
        recordPk: id,
        op: 'delete',
        deviceId: options?.deviceId,
        serverRev: del.serverRev,
        mutationId: del.mutationId,
      },
    ]);
  });
  return { deleted: true, id };
}

/**
 * 删除已兑换心愿：
 * - 未传 id：清空所有 status=redeemed 的一次性已兑完心愿
 * - 传 id：仅删除该条（须为 redeemed）
 * 不删 wish_redeem 流水，避免破坏积分对账；已兑换列表仍可由流水查出。
 */
export async function deleteRedeemedWishBoardItems(
  wishId?: string | null,
  options?: SyncWriteOptions,
): Promise<{ deleted: number; ids: string[] }> {
  const id = wishId != null ? String(wishId).trim() : '';

  if (id) {
    const [rows] = await db.query<RowDataPacket[]>(
      `SELECT id, status FROM wish_board_items WHERE id = ? LIMIT 1`,
      [id],
    );
    const row = rows[0];
    if (!row) {
      return { deleted: 0, ids: [] };
    }
    if (row.status !== 'redeemed') {
      throw new WishBoardError('仅可删除已兑换心愿', 400, {
        ok: false,
        error: '仅可删除已兑换心愿',
      });
    }
    const removed = await withSyncTransaction(async (conn) => {
      const del = await deleteLiveWithRevision(conn, 'wish_board_items', id, {
        mutationId: options?.mutationId,
        expectedRev: options?.expectedRev,
      });
      if (del.kind === 'already_gone') {
        return false;
      }
      await appendChangeLog(conn, [
        {
          tableName: 'wish_board_items',
          recordPk: id,
          op: 'delete',
          deviceId: options?.deviceId,
          serverRev: del.serverRev,
          mutationId: del.mutationId,
        },
      ]);
      return true;
    });
    return { deleted: removed ? 1 : 0, ids: removed ? [id] : [] };
  }

  const [existing] = await db.query<RowDataPacket[]>(
    `SELECT id FROM wish_board_items WHERE status = 'redeemed'`,
  );
  const ids = existing.map((r) => String(r.id));
  if (ids.length === 0) {
    return { deleted: 0, ids: [] };
  }

  await withSyncTransaction(async (conn) => {
    const events: ChangeLogEvent[] = [];
    for (const pk of ids) {
      const del = await deleteLiveWithRevision(conn, 'wish_board_items', pk, {
        skipOcc: true,
        mutationId: options?.mutationId,
      });
      if (del.kind === 'deleted') {
        events.push({
          tableName: 'wish_board_items',
          recordPk: pk,
          op: 'delete',
          deviceId: options?.deviceId,
          serverRev: del.serverRev,
          mutationId: del.mutationId,
        });
      }
    }
    if (events.length > 0) await appendChangeLog(conn, events);
  });
  return { deleted: ids.length, ids };
}
