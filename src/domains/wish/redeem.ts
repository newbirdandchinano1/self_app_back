import type { ResultSetHeader, RowDataPacket } from 'mysql2';
import { db } from '../../db/index.js';
import { ApiErrorCode } from '../../utils/api-error-codes.js';
import { formatDbDateTimeForApi } from '../../utils/logical-day.js';
import {
  POINTS_WALLET_ID,
  asPoints,
  lockOrCreateWallet,
  redeemPointsOnConnection,
} from '../points/points.js';
import { nowUtcMysql } from '../points/wallet.js';
import {
  appendChangeLog,
  discardPendingSyncPublish,
  flushPendingSyncPublish,
  type SyncWriteOptions,
} from '../../platform/sync/sync-change-log.js';
import { stampLiveUpsert } from '../../platform/sync/sync-revision.js';
import { WishBoardError } from './errors.js';
import { assertWishBoardRedeemConditionsMet } from './redeem-conditions.js';

export interface RedeemResultItem {
  id: string;
  status: 'active' | 'redeemed';
  redeemed_at: string;
  wish_type: 'once' | 'repeat';
  cost_points: number;
}

export interface RedeemResult {
  ok: true;
  balance: number;
  ledger_id: string;
  /** 合并本地心愿行；「已兑换」列表以 wish_redeem 流水为准（含 repeat 每次兑换） */
  item: RedeemResultItem;
}

/** 原子兑换：锁心愿 + 锁钱包 → 扣积分 → once 标兑换 / repeat 保持 active → 写流水 */
export async function redeemWishBoardItem(
  wishBoardItemId: string,
  options?: SyncWriteOptions,
): Promise<RedeemResult> {
  const id = wishBoardItemId.trim();
  if (!id) {
    throw new WishBoardError('参数缺失', 400, { ok: false, error: '参数缺失' });
  }

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();

    const [wishRows] = await conn.query<RowDataPacket[]>(
      `SELECT id, cost_points, status, wish_type, extra_data FROM wish_board_items WHERE id = ? FOR UPDATE`,
      [id],
    );
    const wish = wishRows[0];
    if (!wish) {
      throw new WishBoardError('心愿不存在', 404, { ok: false, error: '心愿不存在' });
    }

    const wishType: 'once' | 'repeat' =
      wish.wish_type === 'repeat' ? 'repeat' : 'once';

    if (wishType === 'once' && wish.status === 'redeemed') {
      throw new WishBoardError('该心愿已兑换', 409, { ok: false, error: '该心愿已兑换' });
    }

    // 绑定项目 / 任务 / 待办完成情况（与 APP 本地规则一致）
    await assertWishBoardRedeemConditionsMet(conn, wish.extra_data);

    const costPoints = asPoints(wish.cost_points);
    const balance = await lockOrCreateWallet(conn);
    if (costPoints > 0 && balance < costPoints) {
      throw new WishBoardError(
        `积分不足（需要 ${costPoints}，当前 ${balance}）`,
        400,
        {
          ok: false,
          error: '积分不足',
          balance,
          cost_points: costPoints,
        },
        ApiErrorCode.INSUFFICIENT_BALANCE,
      );
    }

    const now = nowUtcMysql();
    const nextStatus: 'active' | 'redeemed' = wishType === 'repeat' ? 'active' : 'redeemed';
    const redeemedAtApi = formatDbDateTimeForApi(now, 'utc') ?? now;

    // 钱包扣减走 points-wallet 单入口（与 adjust/grant 同一写路径）
    const wallet = await redeemPointsOnConnection(conn, {
      balance,
      delta: asPoints(-costPoints),
      reason: 'wish_redeem',
      ref_type: 'wish_board_item',
      ref_id: id,
    });

    await conn.query<ResultSetHeader>(
      `UPDATE wish_board_items
       SET status = ?, redeemed_at = ?, updated_at = ?, sync_status = 'synced'
       WHERE id = ?`,
      [nextStatus, now, now, id],
    );

    const wishStamp = await stampLiveUpsert(conn, 'wish_board_items', id, {
      mode: 'update',
      skipOcc: true,
      mutationId: options?.mutationId,
    });
    const walletStamp = await stampLiveUpsert(conn, 'points_wallet', POINTS_WALLET_ID, {
      mode: 'update',
      skipOcc: true,
    });
    const ledgerStamp = wallet.ledger_id
      ? await stampLiveUpsert(conn, 'points_ledger', wallet.ledger_id, {
          mode: 'insert',
          skipOcc: true,
        })
      : null;

    await appendChangeLog(conn, [
      {
        tableName: 'wish_board_items',
        recordPk: id,
        op: 'upsert',
        updatedAt: now,
        deviceId: options?.deviceId,
        serverRev: wishStamp.serverRev,
        mutationId: wishStamp.mutationId,
      },
      {
        tableName: 'points_wallet',
        recordPk: POINTS_WALLET_ID,
        op: 'upsert',
        updatedAt: now,
        deviceId: options?.deviceId,
        serverRev: walletStamp.serverRev,
        mutationId: walletStamp.mutationId,
      },
      ...(ledgerStamp && wallet.ledger_id
        ? [
            {
              tableName: 'points_ledger',
              recordPk: wallet.ledger_id,
              op: 'upsert' as const,
              updatedAt: now,
              deviceId: options?.deviceId,
              serverRev: ledgerStamp.serverRev,
              mutationId: ledgerStamp.mutationId,
            },
          ]
        : []),
    ]);

    await conn.commit();
    await flushPendingSyncPublish(conn);

    return {
      ok: true,
      balance: wallet.balance,
      ledger_id: wallet.ledger_id,
      item: {
        id,
        status: nextStatus,
        redeemed_at: redeemedAtApi,
        wish_type: wishType,
        cost_points: costPoints,
      },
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
