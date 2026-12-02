/**
 * 聚合 C：衣橱空间 + 词条/身材（阶段 2.A）。
 * 同文件同居 commands/queries；行数仍高时再拆 repo/commands。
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
  asOptionalDecimal,
  asOptionalString,
  asTrimmedString,
  formatBodyProfile,
  formatCloset,
  formatOption,
  nowUtcMysql,
  pushEvent,
} from './format.js';
import {
  findBodyProfile,
  getActiveCloset,
  getActiveOption,
} from './shared-reads.js';
import {
  ACTIVE_SQL,
  CLOSET_COLS,
  OPTION_COLS,
  OPTION_KINDS,
  type ClosetRow,
  type OptionRow,
  type UpsertBodyProfileInput,
} from './types.js';

// —— Closets ——

export async function listClosets() {
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT ${CLOSET_COLS} FROM wardrobe_closets
     WHERE ${ACTIVE_SQL}
     ORDER BY sort_order ASC, created_at ASC, id ASC`,
  );
  return (rows as ClosetRow[]).map(formatCloset);
}

export async function createCloset(
  input: { id?: unknown; name: unknown; sort_order?: unknown; is_default?: unknown; note?: unknown },
  options?: SyncWriteOptions,
) {
  const name = asTrimmedString(input.name);
  if (!name) throw new WardrobeError('name 不能为空');
  const id = asTrimmedString(input.id) || randomUUID();
  const sortOrder = asInt(input.sort_order, 1000);
  const isDefault = input.is_default ? 1 : 0;
  const note = asOptionalString(input.note);
  const now = nowUtcMysql();

  try {
    await withSyncTransaction(async (conn) => {
      if (isDefault) {
        await conn.query(
          `UPDATE wardrobe_closets SET is_default = 0, updated_at = ?
           WHERE is_default = 1 AND ${ACTIVE_SQL}`,
          [now],
        );
      }
      await conn.query(
        `INSERT INTO wardrobe_closets
           (id, name, sort_order, is_default, note, created_at, updated_at, sync_status)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'synced')`,
        [id, name, sortOrder, isDefault, note, now, now],
      );
      const stamp = await stampLiveUpsert(conn, 'wardrobe_closets', id, {
        mode: 'insert',
        mutationId: options?.mutationId,
      });
      await appendChangeLog(conn, [
        {
          tableName: 'wardrobe_closets',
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
      throw new WardrobeError('衣橱已存在', 409);
    }
    throw err;
  }

  const created = await getActiveCloset(id);
  if (!created) throw new WardrobeError('创建衣橱失败', 500);
  return formatCloset(created);
}

export async function updateCloset(
  closetId: string,
  input: { name?: unknown; sort_order?: unknown; is_default?: unknown; note?: unknown },
  options?: SyncWriteOptions,
) {
  const id = closetId.trim();
  if (!id) throw new WardrobeError('id 不能为空');
  const existing = await getActiveCloset(id);
  if (!existing) throw await throwTombstoneConflict(db, 'wardrobe_closets', id);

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
  if (input.note !== undefined) {
    updates.push('note = ?');
    values.push(asOptionalString(input.note));
  }
  const setDefault = input.is_default !== undefined ? (input.is_default ? 1 : 0) : null;
  if (setDefault !== null) {
    updates.push('is_default = ?');
    values.push(setDefault);
  }
  if (updates.length === 0) throw new WardrobeError('没有可更新的字段');

  const now = nowUtcMysql();
  updates.push(`updated_at = ?`, `sync_status = 'synced'`);
  values.push(now, id);

  await withSyncTransaction(async (conn) => {
    if (setDefault === 1) {
      await conn.query(
        `UPDATE wardrobe_closets SET is_default = 0, updated_at = ?
         WHERE id != ? AND is_default = 1 AND ${ACTIVE_SQL}`,
        [now, id],
      );
    }
    const [result] = await conn.query<ResultSetHeader>(
      `UPDATE wardrobe_closets SET ${updates.join(', ')} WHERE id = ? AND ${ACTIVE_SQL}`,
      values,
    );
    if (result.affectedRows === 0) throw new WardrobeError('衣橱不存在', 404);
    const stamp = await stampLiveUpsert(conn, 'wardrobe_closets', id, {
      mode: 'update',
      mutationId: options?.mutationId,
      expectedRev: options?.expectedRev,
    });
    await appendChangeLog(conn, [
      {
        tableName: 'wardrobe_closets',
        recordPk: id,
        op: 'upsert',
        updatedAt: now,
        deviceId: options?.deviceId,
        serverRev: stamp.serverRev,
        mutationId: stamp.mutationId,
      },
    ]);
  });

  const updated = await getActiveCloset(id);
  if (!updated) throw new WardrobeError('衣橱不存在', 404);
  return formatCloset(updated);
}

export async function deleteCloset(closetId: string, options?: SyncWriteOptions) {
  const id = closetId.trim();
  if (!id) throw new WardrobeError('id 不能为空');
  const existing = await getActiveCloset(id);
  if (!existing) {
    return { id, deleted_at: formatDbDateTimeForApi(nowUtcMysql(), 'utc') ?? nowUtcMysql() };
  }

  const [countRows] = await db.query<RowDataPacket[]>(
    `SELECT COUNT(*) AS c FROM wardrobe_closets WHERE ${ACTIVE_SQL}`,
  );
  if (Number(countRows[0]?.c ?? 0) <= 1) {
    throw new WardrobeError('不能删除最后一个衣橱');
  }

  const now = nowUtcMysql();
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const events: ChangeLogEvent[] = [];

    const softDeleteIds = async (table: string, ids: string[]) => {
      for (const pk of ids) {
        const del = await deleteLiveWithRevision(conn, table, pk, { skipOcc: true });
        if (del.kind === 'deleted') {
          pushEvent(events, table, pk, 'delete', now, options, del);
        }
      }
    };

    const [outfitRows] = await conn.query<RowDataPacket[]>(
      `SELECT id FROM wardrobe_outfits WHERE closet_id = ? AND ${ACTIVE_SQL}`,
      [id],
    );
    const outfitIds = outfitRows.map((r) => String(r.id));
    if (outfitIds.length) {
      const placeholders = outfitIds.map(() => '?').join(',');
      const [linkRows] = await conn.query<RowDataPacket[]>(
        `SELECT id FROM wardrobe_outfit_items
         WHERE outfit_id IN (${placeholders}) AND ${ACTIVE_SQL}`,
        outfitIds,
      );
      await softDeleteIds(
        'wardrobe_outfit_items',
        linkRows.map((r) => String(r.id)),
      );
      await softDeleteIds('wardrobe_outfits', outfitIds);
    }

    const [itemRows] = await conn.query<RowDataPacket[]>(
      `SELECT id FROM wardrobe_items WHERE closet_id = ? AND ${ACTIVE_SQL}`,
      [id],
    );
    await softDeleteIds(
      'wardrobe_items',
      itemRows.map((r) => String(r.id)),
    );

    const [catRows] = await conn.query<RowDataPacket[]>(
      `SELECT id FROM wardrobe_categories WHERE closet_id = ? AND ${ACTIVE_SQL}`,
      [id],
    );
    await softDeleteIds(
      'wardrobe_categories',
      catRows.map((r) => String(r.id)),
    );

    const [wearRows] = await conn.query<RowDataPacket[]>(
      `SELECT id FROM wardrobe_wear_logs WHERE closet_id = ? AND ${ACTIVE_SQL}`,
      [id],
    );
    await softDeleteIds(
      'wardrobe_wear_logs',
      wearRows.map((r) => String(r.id)),
    );

    const closetDel = await deleteLiveWithRevision(conn, 'wardrobe_closets', id, {
      mutationId: options?.mutationId,
      expectedRev: options?.expectedRev,
    });
    if (closetDel.kind === 'deleted') {
      events.unshift({
        tableName: 'wardrobe_closets',
        recordPk: id,
        op: 'delete',
        updatedAt: now,
        deviceId: options?.deviceId,
        serverRev: closetDel.serverRev,
        mutationId: closetDel.mutationId,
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

// —— Options ——

export async function listOptions(query: { closet_id?: unknown; kind?: unknown } = {}) {
  const where = [ACTIVE_SQL];
  const values: unknown[] = [];
  const closetId = asTrimmedString(query.closet_id);
  if (closetId) {
    where.push('(closet_id IS NULL OR closet_id = ?)');
    values.push(closetId);
  }
  const kind = asTrimmedString(query.kind);
  if (kind) {
    if (!OPTION_KINDS.has(kind)) throw new WardrobeError('kind 无效');
    where.push('kind = ?');
    values.push(kind);
  }
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT ${OPTION_COLS} FROM wardrobe_option_values
     WHERE ${where.join(' AND ')}
     ORDER BY kind ASC, sort_order ASC, created_at ASC, id ASC`,
    values,
  );
  return (rows as OptionRow[]).map(formatOption);
}

export async function createOption(
  input: {
    id?: unknown;
    closet_id?: unknown;
    kind: unknown;
    value: unknown;
    sort_order?: unknown;
  },
  options?: SyncWriteOptions,
) {
  const kind = asTrimmedString(input.kind);
  if (!OPTION_KINDS.has(kind)) throw new WardrobeError('kind 须为 color/brand/season/fit');
  const value = asTrimmedString(input.value);
  if (!value) throw new WardrobeError('value 不能为空');

  let closetId: string | null = asOptionalString(input.closet_id);
  if (closetId) {
    const closet = await getActiveCloset(closetId);
    if (!closet) throw new WardrobeError('衣橱不存在', 404);
  }

  const id = asTrimmedString(input.id) || randomUUID();
  const now = nowUtcMysql();

  try {
    await withSyncTransaction(async (conn) => {
      await conn.query(
        `INSERT INTO wardrobe_option_values
           (id, closet_id, kind, value, sort_order, is_builtin, created_at, updated_at, sync_status)
         VALUES (?, ?, ?, ?, ?, 0, ?, ?, 'synced')`,
        [id, closetId, kind, value, asInt(input.sort_order, 1000), now, now],
      );
      const stamp = await stampLiveUpsert(conn, 'wardrobe_option_values', id, {
        mode: 'insert',
        mutationId: options?.mutationId,
      });
      await appendChangeLog(conn, [
        {
          tableName: 'wardrobe_option_values',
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
      throw new WardrobeError('选项已存在', 409);
    }
    throw err;
  }

  const created = await getActiveOption(id);
  if (!created) throw new WardrobeError('创建选项失败', 500);
  return formatOption(created);
}

export async function updateOption(
  optionId: string,
  input: { value?: unknown; sort_order?: unknown; kind?: unknown; closet_id?: unknown },
  options?: SyncWriteOptions,
) {
  const id = optionId.trim();
  if (!id) throw new WardrobeError('id 不能为空');
  const existing = await getActiveOption(id);
  if (!existing) throw await throwTombstoneConflict(db, 'wardrobe_option_values', id);

  const updates: string[] = [];
  const values: unknown[] = [];
  if (input.value !== undefined) {
    const value = asTrimmedString(input.value);
    if (!value) throw new WardrobeError('value 不能为空');
    updates.push('value = ?');
    values.push(value);
  }
  if (input.sort_order !== undefined) {
    updates.push('sort_order = ?');
    values.push(asInt(input.sort_order, existing.sort_order));
  }
  if (input.kind !== undefined) {
    const kind = asTrimmedString(input.kind);
    if (!OPTION_KINDS.has(kind)) throw new WardrobeError('kind 无效');
    updates.push('kind = ?');
    values.push(kind);
  }
  if (input.closet_id !== undefined) {
    const closetId = asOptionalString(input.closet_id);
    if (closetId) {
      const closet = await getActiveCloset(closetId);
      if (!closet) throw new WardrobeError('衣橱不存在', 404);
    }
    updates.push('closet_id = ?');
    values.push(closetId);
  }
  if (updates.length === 0) throw new WardrobeError('没有可更新的字段');

  const now = nowUtcMysql();
  updates.push(`updated_at = ?`, `sync_status = 'synced'`);
  values.push(now, id);

  await withSyncTransaction(async (conn) => {
    const [result] = await conn.query<ResultSetHeader>(
      `UPDATE wardrobe_option_values SET ${updates.join(', ')} WHERE id = ? AND ${ACTIVE_SQL}`,
      values,
    );
    if (result.affectedRows === 0) throw new WardrobeError('选项不存在', 404);
    const stamp = await stampLiveUpsert(conn, 'wardrobe_option_values', id, {
      mode: 'update',
      mutationId: options?.mutationId,
      expectedRev: options?.expectedRev,
    });
    await appendChangeLog(conn, [
      {
        tableName: 'wardrobe_option_values',
        recordPk: id,
        op: 'upsert',
        updatedAt: now,
        deviceId: options?.deviceId,
        serverRev: stamp.serverRev,
        mutationId: stamp.mutationId,
      },
    ]);
  });

  const updated = await getActiveOption(id);
  if (!updated) throw new WardrobeError('选项不存在', 404);
  return formatOption(updated);
}

export async function deleteOption(optionId: string, options?: SyncWriteOptions) {
  const id = optionId.trim();
  if (!id) throw new WardrobeError('id 不能为空');
  const existing = await getActiveOption(id);
  if (!existing) {
    return { id, deleted_at: formatDbDateTimeForApi(nowUtcMysql(), 'utc') ?? nowUtcMysql() };
  }
  if (Number(existing.is_builtin)) {
    throw new WardrobeError('不能删除内置选项');
  }

  const now = nowUtcMysql();
  await withSyncTransaction(async (conn) => {
    const del = await deleteLiveWithRevision(conn, 'wardrobe_option_values', id, {
      mutationId: options?.mutationId,
      expectedRev: options?.expectedRev,
    });
    if (del.kind === 'already_gone') return;
    await appendChangeLog(conn, [
      {
        tableName: 'wardrobe_option_values',
        recordPk: id,
        op: 'delete',
        updatedAt: now,
        deviceId: options?.deviceId,
        serverRev: del.serverRev,
        mutationId: del.mutationId,
      },
    ]);
  });

  return { id, deleted_at: formatDbDateTimeForApi(now, 'utc') ?? now };
}

// —— Body profile ——

export async function getBodyProfile(closetIdRaw?: unknown) {
  const closetId = asTrimmedString(closetIdRaw) || null;
  if (closetId) {
    const closet = await getActiveCloset(closetId);
    if (!closet) throw new WardrobeError('衣橱不存在', 404);
  }
  const row = await findBodyProfile(closetId);
  return row ? formatBodyProfile(row) : null;
}

/** PUT：无记录则创建，有则全量覆盖可写字段 */
export async function upsertBodyProfile(
  input: UpsertBodyProfileInput,
  options?: SyncWriteOptions,
) {
  let closetId: string | null = asOptionalString(input.closet_id);
  if (closetId) {
    const closet = await getActiveCloset(closetId);
    if (!closet) throw new WardrobeError('衣橱不存在', 404);
  }

  const existing = await findBodyProfile(closetId);
  const now = nowUtcMysql();
  const fields = {
    height_cm: input.height_cm !== undefined ? asOptionalDecimal(input.height_cm) : existing?.height_cm ?? null,
    weight_kg: input.weight_kg !== undefined ? asOptionalDecimal(input.weight_kg) : existing?.weight_kg ?? null,
    shoulder_cm:
      input.shoulder_cm !== undefined ? asOptionalDecimal(input.shoulder_cm) : existing?.shoulder_cm ?? null,
    bust_cm: input.bust_cm !== undefined ? asOptionalDecimal(input.bust_cm) : existing?.bust_cm ?? null,
    waist_cm: input.waist_cm !== undefined ? asOptionalDecimal(input.waist_cm) : existing?.waist_cm ?? null,
    hip_cm: input.hip_cm !== undefined ? asOptionalDecimal(input.hip_cm) : existing?.hip_cm ?? null,
    inseam_cm:
      input.inseam_cm !== undefined ? asOptionalDecimal(input.inseam_cm) : existing?.inseam_cm ?? null,
    foot_mm: input.foot_mm !== undefined ? asOptionalDecimal(input.foot_mm) : existing?.foot_mm ?? null,
    size_top: input.size_top !== undefined ? asOptionalString(input.size_top) : existing?.size_top ?? null,
    size_bottom:
      input.size_bottom !== undefined ? asOptionalString(input.size_bottom) : existing?.size_bottom ?? null,
    size_shoe:
      input.size_shoe !== undefined ? asOptionalString(input.size_shoe) : existing?.size_shoe ?? null,
    note: input.note !== undefined ? asOptionalString(input.note) : existing?.note ?? null,
    extra_data:
      input.extra_data !== undefined
        ? input.extra_data == null
          ? null
          : typeof input.extra_data === 'string'
            ? asOptionalString(input.extra_data)
            : JSON.stringify(input.extra_data)
        : existing?.extra_data == null
          ? null
          : typeof existing.extra_data === 'string'
            ? existing.extra_data
            : JSON.stringify(existing.extra_data),
  };

  if (!existing) {
    const id = asTrimmedString(input.id) || randomUUID();
    await withSyncTransaction(async (conn) => {
      await conn.query(
        `INSERT INTO wardrobe_body_profile
           (id, closet_id, height_cm, weight_kg, shoulder_cm, bust_cm, waist_cm, hip_cm,
            inseam_cm, foot_mm, size_top, size_bottom, size_shoe, note, extra_data,
            created_at, updated_at, sync_status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'synced')`,
        [
          id,
          closetId,
          fields.height_cm,
          fields.weight_kg,
          fields.shoulder_cm,
          fields.bust_cm,
          fields.waist_cm,
          fields.hip_cm,
          fields.inseam_cm,
          fields.foot_mm,
          fields.size_top,
          fields.size_bottom,
          fields.size_shoe,
          fields.note,
          fields.extra_data,
          now,
          now,
        ],
      );
      const stamp = await stampLiveUpsert(conn, 'wardrobe_body_profile', id, {
        mode: 'insert',
        mutationId: options?.mutationId,
      });
      await appendChangeLog(conn, [
        {
          tableName: 'wardrobe_body_profile',
          recordPk: id,
          op: 'upsert',
          updatedAt: now,
          deviceId: options?.deviceId,
          serverRev: stamp.serverRev,
          mutationId: stamp.mutationId,
        },
      ]);
    });
    const created = await findBodyProfile(closetId);
    if (!created) throw new WardrobeError('保存身材档案失败', 500);
    return formatBodyProfile(created);
  }

  const id = existing.id;
  await withSyncTransaction(async (conn) => {
    await conn.query(
      `UPDATE wardrobe_body_profile
       SET closet_id = ?, height_cm = ?, weight_kg = ?, shoulder_cm = ?, bust_cm = ?,
           waist_cm = ?, hip_cm = ?, inseam_cm = ?, foot_mm = ?,
           size_top = ?, size_bottom = ?, size_shoe = ?, note = ?, extra_data = ?,
           updated_at = ?, sync_status = 'synced'
       WHERE id = ? AND ${ACTIVE_SQL}`,
      [
        closetId ?? existing.closet_id,
        fields.height_cm,
        fields.weight_kg,
        fields.shoulder_cm,
        fields.bust_cm,
        fields.waist_cm,
        fields.hip_cm,
        fields.inseam_cm,
        fields.foot_mm,
        fields.size_top,
        fields.size_bottom,
        fields.size_shoe,
        fields.note,
        fields.extra_data,
        now,
        id,
      ],
    );
    const stamp = await stampLiveUpsert(conn, 'wardrobe_body_profile', id, {
      mode: 'update',
      mutationId: options?.mutationId,
      expectedRev: options?.expectedRev,
    });
    await appendChangeLog(conn, [
      {
        tableName: 'wardrobe_body_profile',
        recordPk: id,
        op: 'upsert',
        updatedAt: now,
        deviceId: options?.deviceId,
        serverRev: stamp.serverRev,
        mutationId: stamp.mutationId,
      },
    ]);
  });

  const updated = await findBodyProfile(closetId ?? existing.closet_id);
  if (!updated) throw new WardrobeError('身材档案不存在', 404);
  return formatBodyProfile(updated);
}
