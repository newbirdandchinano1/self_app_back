import type { ResultSetHeader, RowDataPacket } from 'mysql2';
import { db } from '../../db/index.js';
import { ApiErrorCode } from '../../utils/api-error-codes.js';
import { formatDbDateTimeForApi, formatRecordDateTimesForApi } from '../../utils/logical-day.js';
import {
  POINTS_WALLET_ID,
  applyWalletDeltaOnConnection,
  asPoints,
  lockOrCreateWallet,
  nowUtcMysql,
} from './wallet.js';
import {
  appendChangeLog,
  discardPendingSyncPublish,
  flushPendingSyncPublish,
  withSyncTransaction,
  type SyncWriteOptions,
} from '../../platform/sync/sync-change-log.js';
import { stampLiveUpsert, deleteLiveWithRevision } from '../../platform/sync/sync-revision.js';
import { recordLiveUpserts } from '../../platform/sync/sync-write-helpers.js';

export { asPoints, lockOrCreateWallet, POINTS_WALLET_ID } from './wallet.js';

const WALLET_ID = POINTS_WALLET_ID;

const POINTS_LEDGER_REASON_LABELS: Record<string, string> = {
  habit_check_in: '习惯打卡',
  habit_check_in_undo: '撤销习惯打卡',
  habit_goal_complete: '完成习惯目标',
  habit_goal_complete_undo: '撤销习惯目标',
  task_complete: '完成任务',
  task_complete_undo: '撤销任务完成',
  project_complete: '完成项目',
  project_complete_undo: '撤销项目完成',
  wish_redeem: '兑换心愿',
  points_reset: '重置积分',
  manual_adjust: '手动调整',
  break_habit_penalty: '破戒扣分',
  break_habit_penalty_undo: '撤销破戒扣分',
  break_habit_clean: '未破戒加分',
  break_habit_clean_undo: '撤销未破戒加分',
  break_habit_goal: '戒除目标达成',
  break_habit_goal_undo: '撤销戒除目标',
  health_metric_complete: '健康指标达标',
  health_metric_complete_undo: '撤销健康指标达标',
  health_metric_over_penalty: '热量超额扣分',
  health_metric_over_penalty_undo: '撤销热量超额扣分',
  daily_review_complete: '完成日复盘',
  daily_review_complete_undo: '撤销日复盘完成',
  daily_review_streak7: '连续七天复盘奖励',
  daily_review_streak7_undo: '撤销连续七天复盘奖励',
};

const HEALTH_METRIC_NAME_ZH: Record<string, string> = {
  hydration: '水分',
  protein: '蛋白质',
  carbohydrate: '碳水',
  calories: '热量',
};

function defaultPointsApiCodeForStatus(status: number): number {
  switch (status) {
    case 400:
      return ApiErrorCode.VALIDATION;
    case 404:
      return ApiErrorCode.NOT_FOUND;
    case 409:
      return ApiErrorCode.CONFLICT_UNIQUE;
    case 503:
      return ApiErrorCode.SERVICE_UNAVAILABLE;
    default:
      return ApiErrorCode.UNCLASSIFIED;
  }
}

export class PointsError extends Error {
  readonly apiCode: number;

  /**
   * @param apiCode 省略时按 status 映射；余额不足须显式传 `INSUFFICIENT_BALANCE`
   */
  constructor(
    message: string,
    public status = 400,
    public body: Record<string, unknown> = {},
    apiCode?: number,
  ) {
    super(message);
    this.name = 'PointsError';
    this.apiCode = apiCode ?? defaultPointsApiCodeForStatus(status);
  }
}

export function pointsLedgerReasonLabel(reason: string): string {
  const key = String(reason ?? '').trim();
  if (!key) return '积分变动';
  if (POINTS_LEDGER_REASON_LABELS[key]) return POINTS_LEDGER_REASON_LABELS[key];
  if (key.endsWith('_undo')) {
    const base = key.slice(0, -'_undo'.length);
    const baseLabel = POINTS_LEDGER_REASON_LABELS[base];
    if (baseLabel) return `撤销${baseLabel}`;
  }
  return key;
}

/** 健康指标流水 ref_id：`YYYY-MM-DD:metric` → 可读标题 */
function healthMetricRefTitle(refType: unknown, refId: unknown): string | null {
  if (String(refType ?? '').trim() !== 'health_metric') return null;
  const raw = String(refId ?? '').trim();
  if (!raw) return null;
  const colon = raw.lastIndexOf(':');
  if (colon <= 0 || colon >= raw.length - 1) return raw;
  const ymd = raw.slice(0, colon).trim();
  const metric = raw.slice(colon + 1).trim();
  const metricZh = HEALTH_METRIC_NAME_ZH[metric] ?? metric;
  if (!ymd) return metricZh;
  return `${ymd} · ${metricZh}`;
}

/** 日复盘 / 七天坚持流水 ref_id：`YYYY-MM-DD` */
function dailyReviewRefTitle(refType: unknown, refId: unknown): string | null {
  const type = String(refType ?? '').trim();
  if (type !== 'daily_review' && type !== 'daily_review_streak7') return null;
  const ymd = String(refId ?? '').trim();
  return ymd || null;
}

export type PointsLedgerHistoryItem = {
  id: string;
  delta: number;
  balance_after: number;
  reason: string;
  reason_label: string;
  ref_type: string | null;
  ref_id: string | null;
  ref_title: string | null;
  note: string | null;
  created_at: string;
};

export type PointsLedgerHistoryResult = {
  items: PointsLedgerHistoryItem[];
  balance: number;
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
};

function clampLedgerPage(page?: number, limit?: number): { page: number; limit: number; offset: number } {
  const p = Number.isFinite(page) && (page as number) > 0 ? Math.floor(page as number) : 1;
  const rawLimit = Number.isFinite(limit) && (limit as number) > 0 ? Math.floor(limit as number) : 50;
  const l = Math.min(200, Math.max(1, rawLimit));
  return { page: p, limit: l, offset: (p - 1) * l };
}

/**
 * 积分流水（全部来源）：分页按时间倒序。
 * 左连习惯/任务/项目带回关联标题；reason_label 供前端直接展示。
 */
export async function listPointsLedgerHistory(params?: {
  page?: number;
  limit?: number;
}): Promise<PointsLedgerHistoryResult> {
  const { page, limit, offset } = clampLedgerPage(params?.page, params?.limit);

  const [[countRows], [rows], balanceResult] = await Promise.all([
    db.query<RowDataPacket[]>(`SELECT COUNT(*) AS total FROM points_ledger`),
    db.query<RowDataPacket[]>(
      `SELECT
          l.id,
          l.delta,
          l.balance_after,
          l.reason,
          l.ref_type,
          l.ref_id,
          l.created_at,
          l.extra_data,
          COALESCE(t.title, p.name, h.name) AS ref_title
       FROM points_ledger l
       LEFT JOIN tasks t
         ON l.ref_type COLLATE utf8mb4_unicode_ci = 'task'
        AND t.id COLLATE utf8mb4_unicode_ci = l.ref_id COLLATE utf8mb4_unicode_ci
       LEFT JOIN projects p
         ON l.ref_type COLLATE utf8mb4_unicode_ci = 'project'
        AND p.id COLLATE utf8mb4_unicode_ci = l.ref_id COLLATE utf8mb4_unicode_ci
       LEFT JOIN habits h
         ON l.ref_type COLLATE utf8mb4_unicode_ci = 'habit'
        AND h.id COLLATE utf8mb4_unicode_ci = l.ref_id COLLATE utf8mb4_unicode_ci
       ORDER BY l.created_at DESC, l.id DESC
       LIMIT ? OFFSET ?`,
      [limit, offset],
    ),
    getPointsBalance(),
  ]);

  const total = Math.max(0, Math.floor(Number(countRows[0]?.total) || 0));
  const items: PointsLedgerHistoryItem[] = rows.map((row) => {
    const reason = String(row.reason ?? '');
    let note: string | null = null;
    const extra = row.extra_data;
    if (extra != null) {
      try {
        const parsed =
          typeof extra === 'string'
            ? (JSON.parse(extra) as Record<string, unknown>)
            : (extra as Record<string, unknown>);
        if (parsed && typeof parsed.note === 'string' && parsed.note.trim()) {
          note = parsed.note.trim();
        }
      } catch {
        // ignore malformed extra_data
      }
    }
    return {
      id: String(row.id),
      delta: asPoints(row.delta),
      balance_after: asPoints(row.balance_after),
      reason,
      reason_label: pointsLedgerReasonLabel(reason),
      ref_type: row.ref_type == null ? null : String(row.ref_type),
      ref_id: row.ref_id == null ? null : String(row.ref_id),
      ref_title: (() => {
        const joined =
          row.ref_title == null || String(row.ref_title).trim() === ''
            ? null
            : String(row.ref_title).trim();
        if (joined) return joined;
        return (
          healthMetricRefTitle(row.ref_type, row.ref_id) ??
          dailyReviewRefTitle(row.ref_type, row.ref_id)
        );
      })(),
      note,
      created_at: formatDbDateTimeForApi(row.created_at, 'utc') ?? String(row.created_at),
    };
  });

  return {
    items,
    balance: balanceResult.balance,
    pagination: {
      page,
      limit,
      total,
      totalPages: total > 0 ? Math.ceil(total / limit) : 0,
    },
  };
}

export type DeletePointsLedgerResult = {
  deleted: true;
  id: string;
  delta: number;
  /** 回退到钱包的增量（= -原 delta，可能因余额封顶被截断） */
  rollback_delta: number;
  balance: number;
  reason: string;
  ref_type: string | null;
  ref_id: string | null;
};

/**
 * 删除一条积分流水并回退其对钱包的影响：
 * newBalance = max(0, balance - row.delta)
 *  */
export async function deletePointsLedgerEntry(
  ledgerId: string,
  options?: SyncWriteOptions,
): Promise<DeletePointsLedgerResult> {
  const id = String(ledgerId ?? '').trim();
  if (!id) {
    throw new PointsError('参数缺失', 400, { ok: false, error: '参数缺失' });
  }

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();

    const balance = await lockOrCreateWallet(conn);

    const [rows] = await conn.query<RowDataPacket[]>(
      `SELECT id, delta, reason, ref_type, ref_id
       FROM points_ledger
       WHERE id = ?
       LIMIT 1
       FOR UPDATE`,
      [id],
    );
    const row = rows[0];
    if (!row) {
      throw new PointsError('流水不存在', 404, { ok: false, error: '流水不存在' });
    }

    const delta = asPoints(row.delta);
    const reason = String(row.reason ?? '');
    const refType = row.ref_type == null ? null : String(row.ref_type);
    const refId = row.ref_id == null ? null : String(row.ref_id);

    const ledgerDel = await deleteLiveWithRevision(conn, 'points_ledger', id, {
      skipOcc: true,
      mutationId: options?.mutationId,
    });
    if (ledgerDel.kind === 'already_gone') {
      throw new PointsError('流水不存在', 404, { ok: false, error: '流水不存在' });
    }

    // 回退：去掉该笔 delta 的影响；余额允许为负（负奖励扣除场景）
    // 删流水不写新流水，故直接改钱包（不用 applyWalletDeltaOnConnection）
    const newBalance = asPoints(balance - delta);
    const rollbackDelta = newBalance - balance;
    const now = nowUtcMysql();

    await conn.query<ResultSetHeader>(
      `UPDATE points_wallet
       SET balance = ?, updated_at = ?, sync_status = 'synced'
       WHERE id = ?`,
      [newBalance, now, WALLET_ID],
    );

    // 删除 wish_redeem 流水时：一次性心愿恢复为可兑换
    let wishRestored = false;
    if (
      reason === 'wish_redeem' &&
      refType === 'wish_board_item' &&
      refId &&
      String(refId).trim()
    ) {
      const [wishResult] = await conn.query<ResultSetHeader>(
        `UPDATE wish_board_items
         SET status = 'active',
             redeemed_at = NULL,
             updated_at = ?,
             sync_status = 'synced'
         WHERE id = ?
           AND wish_type = 'once'
           AND status = 'redeemed'`,
        [now, String(refId).trim()],
      );
      wishRestored = Number(wishResult.affectedRows) > 0;
    }

    const walletStamp = await stampLiveUpsert(conn, 'points_wallet', WALLET_ID, {
      mode: 'update',
      skipOcc: true,
    });
    const events = [
      {
        tableName: 'points_ledger',
        recordPk: id,
        op: 'delete' as const,
        deviceId: options?.deviceId,
        serverRev: ledgerDel.serverRev,
        mutationId: ledgerDel.mutationId,
      },
      {
        tableName: 'points_wallet',
        recordPk: WALLET_ID,
        op: 'upsert' as const,
        updatedAt: now,
        deviceId: options?.deviceId,
        serverRev: walletStamp.serverRev,
        mutationId: walletStamp.mutationId,
      },
    ];
    if (wishRestored && refId) {
      const wishStamp = await stampLiveUpsert(conn, 'wish_board_items', String(refId).trim(), {
        mode: 'update',
        skipOcc: true,
      });
      events.push({
        tableName: 'wish_board_items',
        recordPk: String(refId).trim(),
        op: 'upsert',
        updatedAt: now,
        deviceId: options?.deviceId,
        serverRev: wishStamp.serverRev,
        mutationId: wishStamp.mutationId,
      });
    }
    await appendChangeLog(conn, events);

    await conn.commit();
    await flushPendingSyncPublish(conn);

    return {
      deleted: true,
      id,
      delta,
      rollback_delta: rollbackDelta,
      balance: newBalance,
      reason,
      ref_type: refType,
      ref_id: refId,
    };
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

export interface AdjustPointsInput {
  delta: number;
  /** 如 task_complete / project_complete / habit_check_in */
  reason: string;
  /** 如 task / project / habit / points_wallet */
  ref_type?: string | null;
  ref_id?: string | null;
  note?: string | null;
}

export interface AdjustPointsResult {
  ok: true;
  balance: number;
  ledger_id: string;
  delta: number;
}

/** 原子调账：锁钱包 → 改余额 → 写流水 */
export async function adjustPoints(
  input: AdjustPointsInput,
  options?: SyncWriteOptions,
): Promise<AdjustPointsResult> {
  let delta = asPoints(input.delta);
  if (!Number.isFinite(delta)) {
    throw new PointsError('delta 必须为数字', 400, {
      ok: false,
      error: 'delta 必须为数字',
    });
  }

  // delta=0：不写流水，直接返回当前余额
  if (delta === 0) {
    const { balance } = await getPointsBalance();
    return { ok: true, balance, ledger_id: '', delta: 0 };
  }

  const reason = String(input.reason ?? '').trim() || 'manual_adjust';
  if (reason.length > 64) {
    throw new PointsError('reason 最多 64 字', 400, { ok: false, error: 'reason 最多 64 字' });
  }

  const refType =
    input.ref_type != null && String(input.ref_type).trim() !== ''
      ? String(input.ref_type).trim()
      : null;
  const refId =
    input.ref_id != null && String(input.ref_id).trim() !== ''
      ? String(input.ref_id).trim()
      : null;

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();

    const balance = await lockOrCreateWallet(conn);

    // *_undo：按同一 ref 流水净额钳制，避免超额扣回 / 支持幂等
    if (delta < 0 && reason.endsWith('_undo') && refType && refId) {
      const [netRows] = await conn.query<RowDataPacket[]>(
        `SELECT COALESCE(SUM(delta), 0) AS net
         FROM points_ledger
         WHERE ref_type = ? AND ref_id = ?`,
        [refType, refId],
      );
      const netEarned = Math.max(0, asPoints(netRows[0]?.net ?? 0));
      const maxUndo = netEarned;
      if (maxUndo <= 0) {
        await conn.commit();
        return { ok: true, balance, ledger_id: '', delta: 0 };
      }
      if (Math.abs(delta) > maxUndo) {
        delta = asPoints(-maxUndo);
      }
    }

    const applied = await applyWalletDeltaOnConnection(conn, {
      balance,
      delta,
      reason,
      ref_type: refType,
      ref_id: refId,
      note: input.note,
    });

    // ledger_id 为空的 no-op 不记（保险）
    if (applied.ledger_id) {
      const now = nowUtcMysql();
      const walletStamp = await stampLiveUpsert(conn, 'points_wallet', WALLET_ID, {
        mode: 'update',
        skipOcc: true,
        mutationId: options?.mutationId,
      });
      const ledgerStamp = await stampLiveUpsert(conn, 'points_ledger', applied.ledger_id, {
        mode: 'insert',
        mutationId: options?.mutationId,
      });
      await appendChangeLog(conn, [
        {
          tableName: 'points_wallet',
          recordPk: WALLET_ID,
          op: 'upsert',
          updatedAt: now,
          deviceId: options?.deviceId,
          serverRev: walletStamp.serverRev,
          mutationId: walletStamp.mutationId,
        },
        {
          tableName: 'points_ledger',
          recordPk: applied.ledger_id,
          op: 'upsert',
          updatedAt: now,
          deviceId: options?.deviceId,
          serverRev: ledgerStamp.serverRev,
          mutationId: ledgerStamp.mutationId,
        },
      ]);
    }

    await conn.commit();
    await flushPendingSyncPublish(conn);

    return {
      ok: true,
      balance: applied.balance,
      ledger_id: applied.ledger_id,
      delta: applied.delta,
    };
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

/** 发分入口：与 adjust 同一套钱包写路径（语义别名） */
export async function grantPoints(
  input: AdjustPointsInput,
  options?: SyncWriteOptions,
): Promise<AdjustPointsResult> {
  return adjustPoints(input, options);
}

/**
 * 兑换入口：在已开事务内扣积分（须先 lockOrCreateWallet）。
 * wish-board 心愿状态更新由调用方完成；钱包写路径与 adjust/grant 共用。
 */
export { applyWalletDeltaOnConnection as redeemPointsOnConnection } from './wallet.js';

export interface ResetPointsResult {
  balance: 0;
  delta: number;
  ledger_id: string | null;
}

/**
 * 重置积分：事务内清零钱包并追加 points_reset 负向流水。
 * 余额已为 0 时 no-op（不写流水），返回 delta=0、ledger_id=null。
 */
export async function resetPoints(options?: SyncWriteOptions): Promise<ResetPointsResult> {
  return withSyncTransaction(async (conn) => {
    const balance = await lockOrCreateWallet(conn);
    if (balance === 0) {
      return { balance: 0, delta: 0, ledger_id: null };
    }

    const applied = await applyWalletDeltaOnConnection(conn, {
      balance,
      delta: asPoints(-balance),
      reason: 'points_reset',
      ref_type: 'points_wallet',
      ref_id: WALLET_ID,
    });

    if (applied.ledger_id) {
      const now = nowUtcMysql();
      await recordLiveUpserts(conn, [
        {
          table: 'points_wallet',
          pk: WALLET_ID,
          mode: 'update',
          skipOcc: true,
          mutationId: options?.mutationId,
          deviceId: options?.deviceId,
          updatedAt: now,
        },
        {
          table: 'points_ledger',
          pk: applied.ledger_id,
          mode: 'insert',
          mutationId: options?.mutationId,
          deviceId: options?.deviceId,
          updatedAt: now,
        },
      ]);
    }

    return { balance: 0, delta: applied.delta, ledger_id: applied.ledger_id };
  });
}

export async function getPointsBalance(): Promise<{ balance: number }> {
  const wallet = await getOrCreateDefaultWallet();
  return { balance: wallet.balance };
}

export interface PointsWalletRecord {
  id: string;
  balance: number;
  created_at: string;
  updated_at: string;
  sync_status?: string;
  extra_data: unknown;
}

/**
 * 积分流水全表（表行形态，供 profile 灌库 / 同步）。
 * 与 listPointsLedgerHistory 不同：不分页、不拼 reason_label / ref_title。
 */
export async function listPointsLedgerRows(): Promise<Record<string, unknown>[]> {
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT id, delta, balance_after, reason, ref_type, ref_id,
            created_at, updated_at, sync_status, extra_data
     FROM points_ledger
     WHERE sync_status IS NULL OR sync_status != 'pending_delete'
     ORDER BY created_at DESC, id DESC`,
  );
  return (rows as Record<string, unknown>[]).map((row) => {
    const formatted = formatRecordDateTimesForApi({ ...row }, 'points_ledger');
    formatted.delta = asPoints(row.delta);
    formatted.balance_after = asPoints(row.balance_after);
    if (formatted.extra_data != null && typeof formatted.extra_data === 'object') {
      try {
        formatted.extra_data = JSON.stringify(formatted.extra_data);
      } catch {
        formatted.extra_data = String(formatted.extra_data);
      }
    }
    return formatted;
  });
}

/** 确保 default 钱包存在并返回完整行（供 GET / CRUD / bootstrap） */
export async function getOrCreateDefaultWallet(): Promise<PointsWalletRecord> {
  const [existing] = await db.query<RowDataPacket[]>(
    `SELECT id, balance, created_at, updated_at, sync_status, extra_data
     FROM points_wallet WHERE id = ? LIMIT 1`,
    [WALLET_ID],
  );
  if (existing[0]) {
    const row = existing[0];
    return {
      id: String(row.id),
      balance: asPoints(row.balance ?? 0),
      created_at: formatDbDateTimeForApi(row.created_at, 'utc') ?? String(row.created_at),
      updated_at: formatDbDateTimeForApi(row.updated_at, 'utc') ?? String(row.updated_at),
      sync_status: row.sync_status == null ? undefined : String(row.sync_status),
      extra_data: row.extra_data ?? null,
    };
  }

  const now = nowUtcMysql();
  await db.query(
    `INSERT INTO points_wallet (id, balance, created_at, updated_at, sync_status)
     VALUES (?, 0, ?, ?, 'synced')
     ON DUPLICATE KEY UPDATE id = id`,
    [WALLET_ID, now, now],
  );

  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT id, balance, created_at, updated_at, sync_status, extra_data
     FROM points_wallet WHERE id = ? LIMIT 1`,
    [WALLET_ID],
  );
  const row = rows[0];
  return {
    id: WALLET_ID,
    balance: Number(row?.balance ?? 0),
    created_at: formatDbDateTimeForApi(row?.created_at ?? now, 'utc') ?? now,
    updated_at: formatDbDateTimeForApi(row?.updated_at ?? now, 'utc') ?? now,
    sync_status: row?.sync_status == null ? 'synced' : String(row.sync_status),
    extra_data: row?.extra_data ?? null,
  };
}

/**
 * 流水权威：用 SUM(points_ledger.delta) 校正 default 钱包余额。
 * 通用同步追加 task_complete_undo 等负流水后调用，避免旧钱包快照把余额写回去。
 */
export async function reconcilePointsWalletFromLedger(
  options?: SyncWriteOptions,
): Promise<{ balance: number }> {
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();

    const balance = await lockOrCreateWallet(conn);
    const [sumRows] = await conn.query<RowDataPacket[]>(
      `SELECT COALESCE(SUM(delta), 0) AS total FROM points_ledger`,
    );
    const total = asPoints(sumRows[0]?.total ?? 0);

    if (total !== balance) {
      const now = nowUtcMysql();
      await conn.query<ResultSetHeader>(
        `UPDATE points_wallet
         SET balance = ?, updated_at = ?, sync_status = 'synced'
         WHERE id = ?`,
        [total, now, WALLET_ID],
      );
      const walletStamp = await stampLiveUpsert(conn, 'points_wallet', WALLET_ID, {
        mode: 'update',
        skipOcc: true,
        mutationId: options?.mutationId,
      });
      await appendChangeLog(conn, [
        {
          tableName: 'points_wallet',
          recordPk: WALLET_ID,
          op: 'upsert',
          updatedAt: now,
          deviceId: options?.deviceId ?? null,
          serverRev: walletStamp.serverRev,
          mutationId: walletStamp.mutationId,
        },
      ]);
    }

    await conn.commit();
    await flushPendingSyncPublish(conn);
    return { balance: total };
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

