/**
 * 专用写接口自测（连库）— 阶段 5.1
 * 覆盖：禁写策略 + wish/health/finance/wardrobe 写路径 ChangeLog + wish 兑换 + 读回显
 * 运行：npm run test:dedicated-write
 */
import '../src/bootstrap/timezone.js';
import { randomUUID } from 'crypto';
import type { RowDataPacket } from 'mysql2';
import { db } from '../src/db/index.js';
import {
  createWishBoardItem,
  deleteRedeemedWishBoardItems,
  deleteWishBoardItem,
  getWishBoardItem,
  listActiveWishBoardItems,
  redeemWishBoardItem,
  updateWishBoardItem,
} from '../src/domains/wish/index.js';
import { createIntake, deleteIntake, getIntake, updateIntake } from '../src/domains/health/index.js';
import {
  createFinanceTransaction,
  deleteFinanceTransaction,
  updateFinanceTransaction,
  FinanceTxnError,
} from '../src/domains/finance/transactions.js';
import {
  createItem,
  deleteItem,
  getItemDetail,
  listItems,
} from '../src/domains/wardrobe/index.js';
import { grantPoints } from '../src/domains/points/index.js';
import {
  auditGenericWritePolicy,
  formatGenericWriteForbiddenMessage,
  isGenericWriteForbidden,
} from '../src/config/tables.js';
import { SyncOccConflictError } from '../src/platform/sync/sync-revision.js';
import { UNCATEGORIZED_CATEGORY_ID } from '../src/domains/wardrobe/types.js';

let passed = 0;
let failed = 0;

function check(name: string, cond: boolean, detail = ''): void {
  if (cond) {
    passed += 1;
    console.log(`✓ ${name}`);
  } else {
    failed += 1;
    console.log(`✗ ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

async function latestLogFor(table: string, pk: string): Promise<RowDataPacket | null> {
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT id, op, device_id, table_name, record_pk
     FROM sync_change_log
     WHERE table_name = ? AND record_pk = ?
     ORDER BY id DESC LIMIT 1`,
    [table, pk],
  );
  return rows[0] ?? null;
}

async function ensureTestAccount(): Promise<string> {
  const id = `ft_acct_selftest_${randomUUID().slice(0, 8)}`;
  const now = new Date().toISOString().slice(0, 19).replace('T', ' ');
  await db.query(
    `INSERT INTO finance_accounts
       (id, name, account_type, sign_rule, note, created_at, updated_at, sync_status)
     VALUES (?, '自测资产账户', 'asset', 1, NULL, ?, ?, 'synced')`,
    [id, now, now],
  );
  return id;
}

async function cleanupAccount(accountId: string): Promise<void> {
  await db.query(`DELETE FROM finance_transactions WHERE account_id = ?`, [accountId]);
  await db.query(`DELETE FROM finance_accounts WHERE id = ?`, [accountId]);
}

async function main() {
  const deviceId = `dw_${randomUUID().slice(0, 8)}`;

  console.log('=== 配置：高危表禁写提示 ===\n');
  check('points_ledger 禁写', isGenericWriteForbidden('points_ledger'));
  check('finance_transactions 禁写', isGenericWriteForbidden('finance_transactions'));
  check(
    '提示含专用端点',
    formatGenericWriteForbiddenMessage('health_records').includes('/health/intakes'),
  );
  const policy = auditGenericWritePolicy();
  check(
    '通用写策略覆盖（FORBIDDEN∪ALLOWED 无缺口/无重叠）',
    policy.ok,
    policy.ok ? '' : `missing=${policy.missing.join(',')} overlap=${policy.overlap.join(',')}`,
  );

  console.log('\n=== 心愿板 CRUD + ChangeLog + 兑换 ===\n');
  const wishId = `wb_selftest_${randomUUID().slice(0, 8)}`;
  const redeemWishId = `wb_redeem_${randomUUID().slice(0, 8)}`;
  try {
    const created = await createWishBoardItem(
      {
        id: wishId,
        title: '自测心愿',
        cost_points: 10,
        wish_type: 'once',
      },
      { deviceId },
    );
    check('创建心愿', created.id === wishId && created.title === '自测心愿');
    const wishLog = await latestLogFor('wish_board_items', wishId);
    check('心愿 create → ChangeLog upsert', wishLog?.op === 'upsert' && wishLog.device_id === deviceId);

    const updated = await updateWishBoardItem(
      wishId,
      { title: '自测心愿已改', cost_points: 12.5 },
      { deviceId },
    );
    check('更新标题与积分', updated.title === '自测心愿已改' && updated.cost_points === 12.5);
    const wishUpLog = await latestLogFor('wish_board_items', wishId);
    check('心愿 update → ChangeLog upsert', wishUpLog?.op === 'upsert');

    const listed = await listActiveWishBoardItems();
    check(
      '心愿读路径含新建项',
      listed.some((row) => String(row.id) === wishId),
    );
    const got = await getWishBoardItem(wishId);
    check('心愿 get 回显', got != null && got.title === '自测心愿已改');

    let missingConflict = false;
    try {
      await updateWishBoardItem(`missing_${wishId}`, { title: 'x' });
    } catch (e) {
      missingConflict = e instanceof SyncOccConflictError && e.status === 409;
    }
    check('更新不存在心愿 → OCC tombstone/冲突', missingConflict);

    await createWishBoardItem(
      {
        id: redeemWishId,
        title: '兑换自测',
        cost_points: 3,
        wish_type: 'once',
      },
      { deviceId },
    );
    await grantPoints(
      { delta: 20, reason: 'dedicated_write_selftest', ref_type: 'selftest', ref_id: redeemWishId },
      { deviceId },
    );
    const redeemed = await redeemWishBoardItem(redeemWishId, { deviceId });
    check('兑换成功', redeemed.ok === true && redeemed.item.status === 'redeemed');
    const redeemWishLog = await latestLogFor('wish_board_items', redeemWishId);
    check('兑换 → wish ChangeLog', redeemWishLog?.op === 'upsert');
    const walletLog = await latestLogFor('points_wallet', 'default');
    check('兑换 → wallet ChangeLog', walletLog != null && walletLog.op === 'upsert');
    if (redeemed.ledger_id) {
      const ledgerLog = await latestLogFor('points_ledger', redeemed.ledger_id);
      check('兑换 → ledger ChangeLog', ledgerLog?.op === 'upsert');
    } else {
      check('兑换 → ledger ChangeLog', false, '无 ledger_id');
    }
  } finally {
    try {
      await deleteWishBoardItem(wishId, { deviceId });
      check('删除心愿', true);
      const wishDelLog = await latestLogFor('wish_board_items', wishId);
      check('心愿 delete → ChangeLog delete', wishDelLog?.op === 'delete');
    } catch {
      check('删除心愿', false);
    }
    try {
      await deleteRedeemedWishBoardItems(redeemWishId, { deviceId });
    } catch {
      /* ignore */
    }
  }

  console.log('\n=== 健康摄入 update/delete + ChangeLog ===\n');
  const intakeId = `hi_selftest_${randomUUID().slice(0, 8)}`;
  try {
    const created = await createIntake(
      {
        id: intakeId,
        hydration: 200,
        protein: 10,
        calories: 100,
        record_date: '2026-09-26',
        intake_display_title: '自测餐',
      },
      { deviceId },
    );
    check('创建摄入', created.id === intakeId);
    const intakeLog = await latestLogFor('health_records', intakeId);
    check('摄入 create → ChangeLog upsert', intakeLog?.op === 'upsert' && intakeLog.device_id === deviceId);

    const updated = await updateIntake(
      intakeId,
      { hydration: 350, intake_display_title: '自测餐改' },
      { deviceId },
    );
    check(
      '更新摄入',
      Number(updated.hydration) === 350 && updated.intake_display_title === '自测餐改',
    );
    const got = await getIntake(intakeId);
    check('摄入读路径回显', got != null && Number(got.hydration) === 350);

    const del = await deleteIntake(intakeId, { deviceId });
    check('删除摄入', del.deleted === true);
    const intakeDelLog = await latestLogFor('health_records', intakeId);
    check('摄入 delete → ChangeLog delete', intakeDelLog?.op === 'delete');

    let missingConflict = false;
    try {
      await updateIntake(intakeId, { hydration: 1 });
    } catch (e) {
      missingConflict = e instanceof SyncOccConflictError && e.status === 409;
    }
    check('更新已删记录 → OCC tombstone/冲突', missingConflict);
  } catch (e) {
    check('健康摄入流程', false, e instanceof Error ? e.message : String(e));
    try {
      await deleteIntake(intakeId);
    } catch {
      /* ignore */
    }
  }

  console.log('\n=== 财务流水 create/update/delete + ChangeLog ===\n');
  let accountId = '';
  const txnId = `ftxn_selftest_${randomUUID().slice(0, 8)}`;
  try {
    accountId = await ensureTestAccount();

    const income = await createFinanceTransaction(
      {
        id: `${txnId}_in`,
        name: '自测收入',
        account_id: accountId,
        amount: 100,
        transaction_type: 'income',
        happened_at: '2026-09-26 10:00:00',
      },
      { deviceId },
    );
    check('创建收入流水', Number(income.amount) === 100);

    const expense = await createFinanceTransaction(
      {
        id: txnId,
        name: '自测支出',
        account_id: accountId,
        amount: 30,
        transaction_type: 'expense',
        happened_at: '2026-09-26 12:00:00',
      },
      { deviceId },
    );
    check('创建支出流水', Number(expense.amount) === 30);
    const txnLog = await latestLogFor('finance_transactions', txnId);
    check('流水 create → ChangeLog upsert', txnLog?.op === 'upsert' && txnLog.device_id === deviceId);

    const updated = await updateFinanceTransaction(
      txnId,
      { name: '自测支出改', amount: 25 },
      { deviceId },
    );
    check('更新支出', updated.name === '自测支出改' && Number(updated.amount) === 25);

    let overdrawBlocked = false;
    try {
      await createFinanceTransaction({
        id: `${txnId}_over`,
        name: '超额支出',
        account_id: accountId,
        amount: 99999,
        transaction_type: 'expense',
        happened_at: '2026-09-26 13:00:00',
      });
    } catch (e) {
      overdrawBlocked = e instanceof FinanceTxnError;
    }
    check('超额支出被拒', overdrawBlocked);

    const del = await deleteFinanceTransaction(txnId, { deviceId });
    check('删除支出', del.deleted === true);
    const txnDelLog = await latestLogFor('finance_transactions', txnId);
    check('流水 delete → ChangeLog delete', txnDelLog?.op === 'delete');

    await deleteFinanceTransaction(`${txnId}_in`, { deviceId });
    check('删除收入', true);
    check('finance 仍在通用写黑名单', isGenericWriteForbidden('finance_transactions'));
  } catch (e) {
    check('财务流水流程', false, e instanceof Error ? e.message : String(e));
  } finally {
    if (accountId) await cleanupAccount(accountId);
  }

  console.log('\n=== 衣橱单品写/读 + ChangeLog ===\n');
  const itemId = `witem_selftest_${randomUUID().slice(0, 8)}`;
  try {
    const created = await createItem(
      {
        id: itemId,
        name: '自测单品',
        category_id: UNCATEGORIZED_CATEGORY_ID,
      },
      { deviceId },
    );
    check('创建单品', String(created.id) === itemId);
    const itemLog = await latestLogFor('wardrobe_items', itemId);
    check('单品 create → ChangeLog upsert', itemLog?.op === 'upsert' && itemLog.device_id === deviceId);

    const detail = await getItemDetail(itemId, false);
    check('单品读路径详情', detail != null && String(detail.id) === itemId);
    const listed = await listItems({ closet_id: String(created.closet_id ?? '') });
    check(
      '单品列表含新建项',
      listed.items.some((row) => String(row.id) === itemId),
    );

    await deleteItem(itemId, { deviceId });
    check('删除单品', true);
    const itemDelLog = await latestLogFor('wardrobe_items', itemId);
    check('单品 delete → ChangeLog delete', itemDelLog?.op === 'delete');
  } catch (e) {
    check('衣橱单品流程', false, e instanceof Error ? e.message : String(e));
    try {
      await deleteItem(itemId);
    } catch {
      /* ignore */
    }
  }

  console.log(`\n=== 结果：${passed} passed / ${failed} failed ===`);
  try {
    await db.end();
  } catch {
    /* ignore */
  }
  process.exit(failed > 0 ? 1 : 0);
}

main().catch(async (err) => {
  console.error(err);
  try {
    await db.end();
  } catch {
    /* ignore */
  }
  process.exit(1);
});
